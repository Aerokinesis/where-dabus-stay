import express from "express"
import cors from "cors"
import helmet from "helmet"
import rateLimit from "express-rate-limit"
import fetch from "node-fetch"
import dotenv from "dotenv"
import fs from "fs"
import { parse } from "csv-parse/sync"
import * as cheerio from "cheerio"
import http from "http"
import https from "https"
import { parseListingAlerts, parseDisruptionAlerts, mergeAlerts } from "./alerts.js"
import { getPosts, postsToAlerts, isConfigured as announcementsConfigured } from "./announcements.js"

dotenv.config()

const app = express()

// Railway puts one proxy (its edge) in front of the app, so the socket address
// is the proxy's, and it changes from request to request. Trusting that one
// hop makes req.ip the visitor's address from the X-Forwarded-For header the
// edge adds, so the rate limits below count per visitor. Without it every
// request looked new and the limits never applied. Only the hop nearest the
// app is trusted: a visitor can put any address in their own X-Forwarded-For,
// but the edge appends the real one after it, and that's the one used.
app.set("trust proxy", 1)

// Security headers
app.use(helmet())

// Rate limit: 60 requests per minute per IP across all /api routes, except
// the stop-name search. The app searches while the user types (a few requests
// per street name), so it gets its own, larger bucket: typing can't use up
// the budget for arrivals, and it is only an in-memory filter.
const isStopSearch = (req) => req.path === "/search-stops"
app.use("/api", rateLimit({
    windowMs: 60 * 1000,
    max: 60,
    standardHeaders: true,
    legacyHeaders: false,
    message: { error: "Too many requests, slow down." },
    skip: isStopSearch,
}))
app.use("/api/search-stops", rateLimit({
    windowMs: 60 * 1000,
    max: 180,
    standardHeaders: true,
    legacyHeaders: false,
    message: { error: "Too many requests, slow down." },
}))

// CORS: allow only origins listed in ALLOWED_ORIGINS (comma-separated),
// plus any Vercel preview URL, so a new preview deployment works without
// having to update ALLOWED_ORIGINS by hand every time.
// Defaults to common local dev origins if the env var is unset.
const allowedOrigins = (process.env.ALLOWED_ORIGINS || "https://localhost:5173,https://192.168.4.27:5173")
    .split(",")
    .map(o => o.trim())
    .filter(Boolean)

// Matches any *.vercel.app origin — covers both the per-commit preview URL
// and the stable per-branch preview URL Vercel generates.
const vercelPreviewPattern = /^https:\/\/[a-z0-9-]+\.vercel\.app$/i

app.use(cors({
    origin: (origin, cb) => {
        // Allow non-browser tools (curl, server-to-server), explicitly listed
        // origins, and any Vercel preview deployment
        if (!origin || allowedOrigins.includes(origin) || vercelPreviewPattern.test(origin)) {
            return cb(null, true)
        }
        return cb(new Error("Not allowed by CORS"))
    },
}))

// Load stops from GTFS stops.txt (small — needed for search/nearby/stop-info endpoints)
const stopsData = fs.readFileSync("./data/stops.txt", "utf8")
const stops = parse(stopsData, { columns: true, skip_empty_lines: true })

// Load pre-processed route/shape data (replaces the heavy shapes.txt, trips.txt,
// stop_times.txt, and routes.txt that would blow the 512MB Railway memory limit).
// Re-generate with: node preprocess.js
const { routeDirections, shapes, shapeStops, stopBearings, feedInfo } = JSON.parse(
    fs.readFileSync("./data/processed.json", "utf8")
)

// Scheduled time of every trip at every stop (built by preprocess.js), used to
// say how far off schedule a live bus is at the stop being asked about. Held as
// typed arrays (~9 MB for 1.4M stop times) rather than plain objects, which
// would cost several times that against Railway's 512 MB limit. If the file is
// missing, arrivals just go out without the adherence field.
const stopSchedules = new Map() // display stop id -> { trips: Int32Array (sorted), minutes: Int16Array }
try {
    const { stops: flatSchedules } = JSON.parse(fs.readFileSync("./data/schedule.json", "utf8"))
    for (const [stopId, flat] of Object.entries(flatSchedules)) {
        const n = flat.length / 2
        const trips = new Int32Array(n)
        const minutes = new Int16Array(n)
        let trip = 0
        for (let i = 0; i < n; i++) {
            trip += flat[2 * i] // stored as the difference from the previous trip ID
            trips[i] = trip
            minutes[i] = flat[2 * i + 1]
        }
        stopSchedules.set(stopId, { trips, minutes })
    }
} catch (err) {
    console.warn(`Schedule adherence disabled: couldn't load data/schedule.json (${err.message}). Run node preprocess.js.`)
}

// "3:45 PM" -> minutes since midnight, or null.
function clockMinutes(text) {
    const m = /^(\d{1,2}):(\d{2})\s*(AM|PM)$/i.exec(String(text || "").trim())
    if (!m) return null
    return (Number(m[1]) % 12 + (m[3].toUpperCase() === "PM" ? 12 : 0)) * 60 + Number(m[2])
}

// A larger gap than this means the trip matched the wrong schedule (say, a
// stale GTFS feed reusing a trip ID), not a bus that's really that far off.
const MAX_ADHERENCE_MIN = 90

// Minutes since midnight (may pass 1440 for after-midnight trips) -> "3:58 PM".
function formatClock(minutes) {
    const m = ((minutes % 1440) + 1440) % 1440
    const h = Math.floor(m / 60)
    return `${h % 12 || 12}:${String(m % 60).padStart(2, "0")} ${h < 12 ? "AM" : "PM"}`
}

// How far off schedule a live arrival is at this stop: { adherence, scheduled }
// with adherence in minutes, positive = early and negative = late (the same
// sign as TheBus's vehicle adherence), and scheduled the trip's scheduled time
// here ("3:58 PM"). Null when it isn't live, TheBus has marked the trip
// canceled, or its trip isn't in our schedule (e.g. the GTFS feed is out of
// date). Compares TheBus's estimated stopTime with the trip's scheduled time
// at this stop in the GTFS feed.
function scheduleAdherence(stop, arrival) {
    if (arrival.estimated !== "1") return null
    // TheBus sometimes keeps a live bus attached to a trip it has canceled;
    // the bus is really still on an earlier trip, so the trip's "delay" (seen
    // at 70 min) describes a run that isn't happening.
    if (arrival.canceled === "1") return null
    const schedule = stopSchedules.get(stop)
    const trip = Number(arrival.trip)
    const estimate = clockMinutes(arrival.stopTime)
    if (!schedule || !Number.isInteger(trip) || estimate == null) return null

    const { trips, minutes } = schedule
    let lo = 0, hi = trips.length
    while (lo < hi) {
        const mid = (lo + hi) >> 1
        if (trips[mid] < trip) lo = mid + 1
        else hi = mid
    }
    // A loop trip can pass the same stop twice; take the visit nearest the estimate.
    let best = null
    for (let i = lo; i < trips.length && trips[i] === trip; i++) {
        // Wrapped into -720..719 so a 25:10 schedule time lines up with "1:12 AM".
        const early = (((minutes[i] - estimate) % 1440) + 2160) % 1440 - 720
        if (best == null || Math.abs(early) < Math.abs(best.adherence)) {
            best = { adherence: early, scheduled: formatClock(minutes[i]) }
        }
    }
    return best != null && Math.abs(best.adherence) <= MAX_ADHERENCE_MIN ? best : null
}

// Big at-stop delays are checked against TheBus's own adherence for the bus
// (its vehicle API) before they're shown, since some come from shaky inputs:
// predictions for a bus's next trip made while it's still on the one before,
// or buses whose reports contradict the arrivals feed (seen: 34 min late at
// the stop, 0 per the bus). Smaller figures go out unchecked, which keeps the
// extra TheBus calls to the few buses that are well off schedule.
const CROSS_CHECK_MIN = 10 // check figures at least this far off schedule
const CROSS_CHECK_AGREE_MIN = 5 // ...and keep them only if the bus is within this of ours
const CROSS_CHECK_MAX_AGE_S = 120 // ...and reported in this recently
const CROSS_CHECK_TIMEOUT_MS = 3000

async function confirmedByVehicle(arrival, adherence) {
    if (Math.abs(adherence) < CROSS_CHECK_MIN) return true
    if (!/^\d+$/.test(arrival.vehicle || "")) return false
    try {
        const v = await getVehicle(arrival.vehicle, CROSS_CHECK_TIMEOUT_MS)
        return (
            v != null &&
            v.adherence != null &&
            v.last_message_age_s != null &&
            v.last_message_age_s <= CROSS_CHECK_MAX_AGE_S &&
            Math.abs(v.adherence - adherence) <= CROSS_CHECK_AGREE_MIN
        )
    } catch {
        return false
    }
}

// Adds adherence and scheduled_time to each live arrival whose figure holds up.
async function addScheduleAdherence(stop, arrivals) {
    await Promise.all(
        arrivals.map(async (arrival) => {
            const result = scheduleAdherence(stop, arrival)
            if (!result || !(await confirmedByVehicle(arrival, result.adherence))) return
            arrival.adherence = result.adherence
            arrival.scheduled_time = result.scheduled
        }),
    )
}

// Index stops by stop_id
const stopsById = stops.reduce((acc, stop) => {
    acc[stop.stop_id] = stop
    return acc
}, {})

// Strip GTFS internal "_merge" suffix so the frontend always sees the user-visible
// stop code (e.g. "4511_merge" -> "4511"). The bus signage and OTS API use the bare
// code; only GTFS internals carry the suffix.
const displayStopId = (id) => (typeof id === "string" ? id.replace(/_merge$/, "") : id)

// Look up a stop by either its displayed ID or its raw GTFS stop_id, so frontend
// callers can use the user-visible code without knowing about the "_merge" quirk.
const getStopByDisplayId = (id) => {
    if (Object.prototype.hasOwnProperty.call(stopsById, id)) return stopsById[id]
    const mergeKey = `${id}_merge`
    if (Object.prototype.hasOwnProperty.call(stopsById, mergeKey)) return stopsById[mergeKey]
    return null
}

// Set of route_short_name values present in our GTFS bundle. Used by the alerts
// parser to decide which mentioned routes the frontend can deep-link to.
const knownRouteShortNames = new Set(
    routeDirections.map(r => r.route_short_name).filter(Boolean)
)

// Calculate distance between two lat/lon points in miles
function getDistance(lat1, lon1, lat2, lon2) {
    const R = 3958.8
    const dLat = (lat2 - lat1) * Math.PI / 180
    const dLon = (lon2 - lon1) * Math.PI / 180
    const a =
        Math.sin(dLat / 2) * Math.sin(dLat / 2) +
        Math.cos(lat1 * Math.PI / 180) * Math.cos(lat2 * Math.PI / 180) *
        Math.sin(dLon / 2) * Math.sin(dLon / 2)
    const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a))
    return R * c
}

const abbreviations = {
    "street": "st", "road": "rd", "avenue": "ave", "highway": "hwy",
    "drive": "dr", "place": "pl", "boulevard": "bl", "parkway": "pkwy",
    "loop": "lp", "lane": "ln",
}

const escapeRegex = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")

// Allow only safe id chars (digits, letters, underscore, hyphen, dot).
// Rejects URL escapes, special regex chars, and __proto__/constructor lookups.
const isSafeId = (s) => typeof s === "string" && /^[\w.-]+$/.test(s) && s !== "__proto__" && s !== "constructor" && s !== "prototype"

const normalizeQuery = (query) => {
    let q = query.toLowerCase()
    Object.entries(abbreviations).forEach(([full, abbr]) => {
        q = q.replace(new RegExp(`\\b${full}\\b`, "g"), abbr)
    })
    return q
}

// TheBus arrivals for one stop, cached briefly and shared by everyone asking
// about that stop (the open stop, the Nearby list, other riders nearby), so
// the app's 30 s refreshes don't each become a TheBus request. Lookups already
// in flight are joined rather than repeated. Failures aren't cached.
const ARRIVALS_CACHE_MS = 15 * 1000
const arrivalsCache = new Map() // stop number -> { at, promise }

class TheBusRefused extends Error {}

function getArrivals(stop) {
    const now = Date.now()
    const cached = arrivalsCache.get(stop)
    if (cached && now - cached.at < ARRIVALS_CACHE_MS) return cached.promise

    const url = new URL("http://api.thebus.org/arrivalsJSON/")
    url.searchParams.set("key", process.env.THEBUS_API_KEY)
    url.searchParams.set("stop", stop)
    const promise = (async () => {
        const response = await fetch(url.toString(), { signal: AbortSignal.timeout(5000) })
        const data = await response.json()
        // TheBus refuses a request (e.g. "Invalid or unspecified API key") with
        // an errorMessage and no arrivals list. Passed through, that reads as
        // an empty list: "No upcoming buses" at every stop. Log the real reason
        // for us and tell the app it's an error. (An unknown stop number is
        // not an error here: TheBus just returns an empty list for it.)
        if (data.errorMessage) {
            console.error(`TheBus arrivals error for stop ${stop}: ${data.errorMessage}`)
            throw new TheBusRefused(data.errorMessage)
        }
        await addScheduleAdherence(stop, data.arrivals || [])
        return data
    })()
    promise.catch(() => {
        if (arrivalsCache.get(stop)?.promise === promise) arrivalsCache.delete(stop)
    })

    // Drop expired entries now and then so the map can't grow without bound.
    if (arrivalsCache.size > 2000) {
        for (const [key, entry] of arrivalsCache) {
            if (now - entry.at >= ARRIVALS_CACHE_MS) arrivalsCache.delete(key)
        }
    }
    arrivalsCache.set(stop, { at: now, promise })
    return promise
}

// Arrivals endpoint
app.get("/api/arrivals", async (req, res) => {
    const stop = req.query.stop
    if (!/^\d+$/.test(stop || "")) {
        return res.status(400).json({ error: "Invalid stop number" })
    }
    try {
        res.json(await getArrivals(stop))
    } catch (err) {
        if (err instanceof TheBusRefused) {
            return res.status(502).json({ error: "Arrival times are unavailable right now" })
        }
        res.status(500).json({ error: "Failed to fetch arrivals" })
    }
})

// Arrivals for several stops in one request, for the Nearby stops list: one
// request against the rate limit per refresh instead of one per stop.
// ?stops=844,767,... (up to 10). Answers { stops: { "844": { arrivals } } },
// with { error } in place of arrivals for a stop whose lookup failed.
const BATCH_MAX_STOPS = 10

app.get("/api/arrivals/batch", async (req, res) => {
    const stops = [...new Set(String(req.query.stops || "").split(",").filter(Boolean))]
    if (stops.length === 0 || stops.length > BATCH_MAX_STOPS || !stops.every((s) => /^\d+$/.test(s))) {
        return res.status(400).json({ error: `Give 1 to ${BATCH_MAX_STOPS} stop numbers` })
    }
    const entries = await Promise.all(
        stops.map(async (stop) => {
            try {
                const data = await getArrivals(stop)
                return [stop, { arrivals: data.arrivals || [] }]
            } catch {
                return [stop, { error: "Arrival times are unavailable right now" }]
            }
        }),
    )
    res.json({ stops: Object.fromEntries(entries) })
})

// Live status for one bus from TheBus's vehicle API, for the tracking view's
// "5 min late" badge and the arrivals cross-check above. (TheBus documents a
// vehicleJSON variant too, but it 404s on the live server; the XML one at
// /vehicle/ works.) Only the fields the app uses are passed on; the feed's
// `driver` (an operator's employee number) deliberately is not.
// Cached briefly per bus so several riders tracking the same bus, quick
// re-opens, or a bus listed at several stops don't each hit TheBus; lookups
// already in flight are joined. Failures aren't cached.
const VEHICLE_CACHE_MS = 15 * 1000
const vehicleCache = new Map() // vehicle number -> { at, promise }

// TheBus timestamps look like "12/27/2022 2:25:11 PM" (local time, no zone).
// Both values compared below come from the same response, so treating them as
// UTC only matters for the difference, which is all we use.
function parseTheBusTime(text) {
    const m = /^(\d{1,2})\/(\d{1,2})\/(\d{4}) (\d{1,2}):(\d{2}):(\d{2}) (AM|PM)$/.exec(String(text || "").trim())
    if (!m) return null
    const [, mo, d, y, h, mi, s, ap] = m
    const hour = (Number(h) % 12) + (ap === "PM" ? 12 : 0)
    return Date.UTC(Number(y), Number(mo) - 1, Number(d), hour, Number(mi), Number(s))
}

// One bus's status (see the body below), or null if TheBus doesn't know it.
// Throws if TheBus can't be reached. Bus numbers are checked by callers.
function getVehicle(num, timeoutMs = 5000) {
    const now = Date.now()
    const hit = vehicleCache.get(num)
    if (hit && now - hit.at < VEHICLE_CACHE_MS) return hit.promise
    const promise = fetchVehicle(num, timeoutMs)
    promise.catch(() => {
        if (vehicleCache.get(num)?.promise === promise) vehicleCache.delete(num)
    })
    if (vehicleCache.size > 2000) {
        for (const [key, entry] of vehicleCache) {
            if (now - entry.at >= VEHICLE_CACHE_MS) vehicleCache.delete(key)
        }
    }
    vehicleCache.set(num, { at: now, promise })
    return promise
}

app.get("/api/vehicle/:num", async (req, res) => {
    const num = req.params.num
    if (!/^\d+$/.test(num)) {
        return res.status(400).json({ error: "Invalid vehicle number" })
    }
    try {
        const body = await getVehicle(num)
        if (!body) return res.status(404).json({ error: "Vehicle not found" })
        res.json(body)
    } catch {
        res.status(500).json({ error: "Failed to fetch vehicle" })
    }
})

async function fetchVehicle(num, timeoutMs) {
    const url = new URL("http://api.thebus.org/vehicle/")
    url.searchParams.set("key", process.env.THEBUS_API_KEY)
    url.searchParams.set("num", num)
    const response = await fetch(url.toString(), { signal: AbortSignal.timeout(timeoutMs) })
    const $ = cheerio.load(await response.text(), { xml: true })
    const field = (name) => $("vehicles > vehicle").first().children(name).text().trim()
    const errorMessage = $("vehicles > errorMessage").text().trim()
    if (!response.ok || errorMessage || $("vehicles > vehicle").length === 0) {
        return null
    }
    const v = {
        number: field("number"),
        trip: field("trip"),
        route_short_name: field("route_short_name"),
        headsign: field("headsign"),
        latitude: field("latitude"),
        longitude: field("longitude"),
        adherence: field("adherence"),
        last_message: field("last_message"),
    }
    const data = { timestamp: $("vehicles > timestamp").text().trim() }
    // adherence: minutes off schedule, positive = early, negative = late.
    const adherence = Number.parseInt(v.adherence, 10)
    const reported = parseTheBusTime(v.last_message)
    const now = parseTheBusTime(data.timestamp)
    return {
        number: v.number,
        trip: v.trip,
        route_short_name: v.route_short_name,
        headsign: v.headsign,
        latitude: v.latitude,
        longitude: v.longitude,
        adherence: Number.isFinite(adherence) ? adherence : null,
        // Seconds since the bus last reported in; null if unparseable.
        last_message_age_s: reported != null && now != null ? Math.max(0, Math.round((now - reported) / 1000)) : null,
    }
}

// Shape endpoint
app.get("/api/shape/:shapeId", (req, res) => {
    const shapeId = req.params.shapeId
    if (!isSafeId(shapeId)) return res.status(400).json({ error: "Invalid shape id" })
    const shape = Object.prototype.hasOwnProperty.call(shapes, shapeId) ? shapes[shapeId] : null
    if (!shape) return res.status(404).json({ error: "Shape not found" })
    res.json({ shape })
})

// Trip stops endpoint — used for bus tracking route display.
// Live trip IDs from the OTS API won't be in GTFS, so we always fall back
// to the pre-processed shapeStops index keyed by shape_id.
app.get("/api/trip/:tripId/stops", (req, res) => {
    const tripId = req.params.tripId
    if (!isSafeId(tripId)) return res.status(400).json({ error: "Invalid trip id" })

    const shapeId = req.query.shape
    if (shapeId && isSafeId(shapeId) && Object.prototype.hasOwnProperty.call(shapeStops, shapeId)) {
        return res.json({ stops: shapeStops[shapeId] })
    }

    res.status(404).json({ error: "Trip not found" })
})

// All routes endpoint — one entry per direction
app.get("/api/routes", (req, res) => {
    res.json({
        routes: routeDirections.map(({ id, route_short_name, route_long_name, headsign, express }) => ({
            route_id: id,
            route_short_name: route_short_name || route_long_name || "–",
            route_long_name: headsign
                ? headsign.toLowerCase().replace(/\b\w/g, c => c.toUpperCase())
                : route_long_name,
            route_description: route_long_name,
            express: express === true,
        }))
    })
})

// Stops for a specific route direction
app.get("/api/route/:routeId/stops", (req, res) => {
    const routeId = req.params.routeId
    if (!isSafeId(routeId)) return res.status(400).json({ error: "Invalid route id" })
    const entry = routeDirections.find(r => r.id === routeId)
    if (!entry) return res.status(404).json({ error: "Route not found" })
    const shape = entry.shape_id && Object.prototype.hasOwnProperty.call(shapes, entry.shape_id)
        ? shapes[entry.shape_id]
        : []
    res.json({ stops: entry.stops, shape })
})

// Stop name search endpoint. Each typed term only has to be the START of a
// word in the stop name ("kapio" finds Kapiolani), so the app can search
// while the user is still typing. Text that is only digits is the start of a
// stop NUMBER instead ("13" finds #13, #130, #131, ...), lowest number first
// so an exact match leads.
app.get("/api/search-stops", (req, res) => {
    const query = normalizeQuery(String(req.query.q ?? "")).trim()
    if (!query) return res.status(400).json({ error: "No search query provided" })

    let matches
    if (/^\d+$/.test(query)) {
        const seen = new Set()
        matches = stops
            .filter(stop => {
                const id = displayStopId(stop.stop_id)
                if (!id.startsWith(query) || seen.has(id)) return false
                seen.add(id)
                return true
            })
            .sort((a, b) => byRouteNumber(displayStopId(a.stop_id), displayStopId(b.stop_id)))
    } else {
        const terms = query.split(/\s+/).filter(Boolean)
            .map(term => new RegExp(`\\b${escapeRegex(term)}`, "i"))
        matches = stops.filter(stop => terms.every(term => term.test(stop.stop_name)))
    }

    const results = matches
        .map(stop => ({
            stop_id: displayStopId(stop.stop_id),
            stop_name: stop.stop_name,
            stop_lat: stop.stop_lat,
            stop_lon: stop.stop_lon,
            bearing: stopBearings?.[displayStopId(stop.stop_id)] ?? null,
        }))
        .slice(0, 20)

    res.json({ stops: results })
})

// ── Stop suggestions (admin editor) ─────────────────────────────────────────
// Typeahead for the /admin "Stops" field. Different from /api/search-stops on
// purpose: that one matches the typed text literally, so it finds nothing for
// "S Beretania St + Punchbowl St" because of the "+". Here punctuation is
// ignored ("S." and "S" match the same stop); as there, every typed term only
// has to be the START of a word in the stop name.
//
// Stops served by the routes the editor already entered (?routes=2,13) rank
// first — at Beretania + Punchbowl there are two stops (#45 and #4860) and the
// route is what tells them apart.

// display stop id -> Set of route_short_names serving it.
const routesByStop = new Map()
for (const r of routeDirections) {
    for (const s of r.stops || []) {
        const id = displayStopId(String(s.stop_id))
        if (!routesByStop.has(id)) routesByStop.set(id, new Set())
        if (r.route_short_name) routesByStop.get(id).add(r.route_short_name)
    }
}
const byRouteNumber = (a, b) => a.localeCompare(b, undefined, { numeric: true })
const routesForStop = (id) => [...(routesByStop.get(id) || [])].sort(byRouteNumber)

const normalizeStopText = (str) =>
    normalizeQuery(
        String(str)
            .toLowerCase()
            .replace(/[.,'’`]/g, "")
            .replace(/[+&@/()-]/g, " ")
    )
        .replace(/\b(and|at)\b/g, " ")
        .split(/\s+/)
        .filter(Boolean)

// Built once: one entry per displayed stop id.
const stopSearchIndex = []
{
    const seen = new Set()
    for (const stop of stops) {
        const id = displayStopId(stop.stop_id)
        if (seen.has(id)) continue
        seen.add(id)
        stopSearchIndex.push({ id, name: stop.stop_name, words: normalizeStopText(stop.stop_name) })
    }
}

const stopSummary = (id, name) => ({ stop_id: id, stop_name: name, routes: routesForStop(id) })

const parseRouteParam = (raw) =>
    String(raw || "")
        .split(",")
        .map((r) => r.trim().toUpperCase())
        .filter((r) => /^[A-Z0-9 ]{1,12}$/.test(r))
        .slice(0, 20)

app.get("/api/stops/suggest", (req, res) => {
    const raw = String(req.query.q ?? "").slice(0, 80)
    const terms = normalizeStopText(raw)
    if (terms.length === 0) return res.json({ stops: [] })
    const wanted = new Set(parseRouteParam(req.query.routes))
    const digitsOnly = /^\d+$/.test(raw.trim())

    const scored = []
    for (const s of stopSearchIndex) {
        const nameMatch = terms.every((t) => s.words.some((w) => w.startsWith(t)))
        const idMatch = digitsOnly && s.id.startsWith(raw.trim())
        if (!nameMatch && !idMatch) continue
        const served = routesByStop.get(s.id)
        const onRoute = wanted.size > 0 && served && [...wanted].some((r) => served.has(r))
        let score = 0
        if (digitsOnly && s.id === raw.trim()) score += 1000
        if (onRoute) score += 100
        if (terms.every((t) => s.words.includes(t))) score += 10
        if (idMatch) score += 5
        scored.push({ s, score, onRoute })
    }
    scored.sort((a, b) => b.score - a.score || a.s.name.length - b.s.name.length || byRouteNumber(a.s.id, b.s.id))

    res.json({
        stops: scored.slice(0, 12).map(({ s, onRoute }) => ({
            ...stopSummary(s.id, s.name),
            on_selected_routes: Boolean(onRoute),
        })),
    })
})

// Names + routes for stop ids already on a post (so the editor can show
// "#45 S Beretania St + Punchbowl St" instead of a bare number).
app.get("/api/stops/lookup", (req, res) => {
    const ids = String(req.query.ids ?? "")
        .split(",")
        .map((s) => s.trim())
        .filter((s) => /^\d{1,6}$/.test(s))
        .slice(0, 50)
    res.json({
        stops: ids.map((id) => {
            const stop = getStopByDisplayId(id)
            return stop ? stopSummary(id, stop.stop_name) : { stop_id: id, stop_name: null, routes: [] }
        }),
    })
})

// Nearby stops by coordinates endpoint
app.get("/api/nearby-stops-by-coords", (req, res) => {
    const lat = parseFloat(req.query.lat)
    const lon = parseFloat(req.query.lon)
    const radius = parseFloat(req.query.radius) || 0.25
    if (isNaN(lat) || isNaN(lon)) return res.status(400).json({ error: "Invalid coordinates" })

    const nearbyStops = stops
        .map(stop => ({
            stop_id: displayStopId(stop.stop_id),
            stop_name: stop.stop_name,
            stop_lat: stop.stop_lat,
            stop_lon: stop.stop_lon,
            bearing: stopBearings?.[displayStopId(stop.stop_id)] ?? null,
            distance: getDistance(lat, lon, parseFloat(stop.stop_lat), parseFloat(stop.stop_lon))
        }))
        .filter(stop => stop.distance <= radius)
        .sort((a, b) => a.distance - b.distance)
        .slice(0, 20)

    res.json({ stops: nearbyStops })
})

// App metadata endpoint — currently just exposes the GTFS feed's vintage so
// the frontend can show "Data updated: <date>" without a hardcoded string
// that goes stale every refresh.
app.get("/api/meta", (req, res) => {
    res.json({
        gtfs_feed_version: feedInfo?.feed_version ?? null,
        gtfs_feed_start_date: feedInfo?.feed_start_date ?? null,
    })
})

// Stop info endpoint
app.get("/api/stop/:stopId", (req, res) => {
    const stopId = req.params.stopId
    if (!isSafeId(stopId)) return res.status(400).json({ error: "Invalid stop id" })
    const stop = getStopByDisplayId(stopId)
    if (!stop) return res.status(404).json({ error: "Stop not found" })
    res.json({ stop_id: displayStopId(stop.stop_id), stop_name: stop.stop_name })
})

// Service alerts endpoint — scrapes two public OTS pages since OTS doesn't
// publish the GTFS-Realtime feed URL. As of mid-2026 RiderAlerts.asp is just a
// landing page; the actual content lives on these two (see alerts.js header
// comment for details). 5-minute in-memory cache; on upstream failure we serve
// stale cache rather than erroring out, and a failure on one source still lets
// the other's alerts through.
const ALERTS_LISTING_URL = "https://www.thebus.org/RiderAlerts_Listing.asp"
const ALERTS_DISRUPTION_URL = "https://www.thebus.org/Updates/ServiceDisruption.asp"
const ALERTS_CACHE_MS = 5 * 60 * 1000
let alertsCache = { alerts: null, fetchedAt: 0 }

const fetchAlertSource = async (url, parse) => {
    const r = await fetch(url, { signal: AbortSignal.timeout(10000) })
    if (!r.ok) throw new Error(`Upstream ${r.status} for ${url}`)
    const html = await r.text()
    return parse(html, knownRouteShortNames)
}

// Appends community (Supabase) alerts to a scraped-alerts list. Never throws:
// if Supabase is unreachable and nothing is cached, the OTS list goes out alone.
const withCommunityAlerts = async (scraped) => {
    if (!announcementsConfigured()) return scraped
    try {
        const { posts } = await getPosts()
        return [...postsToAlerts(posts, knownRouteShortNames), ...scraped]
    } catch {
        return scraped
    }
}

app.get("/api/alerts", async (req, res) => {
    const now = Date.now()
    if (alertsCache.alerts && now - alertsCache.fetchedAt < ALERTS_CACHE_MS) {
        return res.json({
            alerts: await withCommunityAlerts(alertsCache.alerts),
            cached: true,
            stale: false,
            fetched_at: alertsCache.fetchedAt,
        })
    }
    const results = await Promise.allSettled([
        fetchAlertSource(ALERTS_LISTING_URL, parseListingAlerts),
        fetchAlertSource(ALERTS_DISRUPTION_URL, parseDisruptionAlerts),
    ])
    const fulfilled = results.filter((r) => r.status === "fulfilled").map((r) => r.value)

    if (fulfilled.length > 0) {
        // At least one source came through — merge what we have. A single
        // source failing (OTS reshuffles pages again, one page times out) is
        // still better served as a partial list than as a stale/error response.
        const parsed = mergeAlerts(...fulfilled)
        alertsCache = { alerts: parsed, fetchedAt: now }
        res.json({ alerts: await withCommunityAlerts(parsed), cached: false, stale: false, fetched_at: now })
    } else if (alertsCache.alerts) {
        // Better to serve a stale list than a hard error — alerts are advisory.
        res.json({
            alerts: await withCommunityAlerts(alertsCache.alerts),
            cached: true,
            stale: true,
            fetched_at: alertsCache.fetchedAt,
        })
    } else {
        // OTS is down and we have nothing cached — still surface any
        // community-posted alerts rather than a hard error.
        const community = await withCommunityAlerts([])
        if (community.length > 0) {
            return res.json({ alerts: community, cached: false, stale: true, fetched_at: now })
        }
        res.status(502).json({ error: "Could not fetch alerts" })
    }
})

// ── Community announcements ──────────────────────────────────────────────────
// Editor-authored posts from Supabase (see announcements.js). Served as their
// own feed for the Announcements tab, and route/stop-targeted ones are also
// appended to /api/alerts above so they show on Routes and arrivals.
app.get("/api/announcements", async (req, res) => {
    try {
        const { posts, stale, fetchedAt, configured } = await getPosts()
        // Attach stop names so the News card can say where, not just "#45".
        const withStops = posts.map((p) => ({
            ...p,
            stops: p.stop_ids.map((id) => ({ id, name: getStopByDisplayId(id)?.stop_name || null })),
        }))
        res.json({ posts: withStops, stale, fetched_at: fetchedAt, configured })
    } catch {
        res.status(502).json({ error: "Could not fetch announcements" })
    }
})

// ── Contact form ─────────────────────────────────────────────────────────────
// Tighter bucket than the global /api limiter: contact spam is a thing.
const contactLimiter = rateLimit({
    windowMs: 60 * 60 * 1000,
    max: 5,
    standardHeaders: true,
    legacyHeaders: false,
    message: { error: "Too many messages — please try again later." },
})

const CONTACT_CATEGORIES = { bug: "Bug report", feature: "Feature idea", other: "Feedback" }

app.post("/api/contact", contactLimiter, express.json({ limit: "16kb" }), async (req, res) => {
    const { message, email, category, website, appVersion, platform } = req.body || {}

    // Honeypot: humans never see the field; bots fill every input.
    // Pretend success so the bot moves on, deliver nothing.
    if (typeof website === "string" && website.trim() !== "") {
        return res.json({ ok: true })
    }

    if (typeof message !== "string" || message.trim().length < 10 || message.trim().length > 1000) {
        return res.status(400).json({ error: "Message must be between 10 and 1000 characters." })
    }
    const cleanMessage = message.trim()

    let cleanEmail = ""
    if (email != null && String(email).trim() !== "") {
        cleanEmail = String(email).trim()
        if (cleanEmail.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail)) {
            return res.status(400).json({ error: "That email address doesn't look valid." })
        }
    }

    const cleanCategory = Object.prototype.hasOwnProperty.call(CONTACT_CATEGORIES, category) ? category : "other"
    const cleanVersion = typeof appVersion === "string" ? appVersion.slice(0, 32) : "unknown"
    const cleanPlatform = typeof platform === "string" ? platform.slice(0, 256) : "unknown"

    const subject = `[WhereDaBusStay] ${CONTACT_CATEGORIES[cleanCategory]}`
    const text = [
        cleanMessage,
        "",
        "———",
        `Category: ${cleanCategory}`,
        `From: ${cleanEmail || "(no email provided)"}`,
        `App version: ${cleanVersion}`,
        `Device: ${cleanPlatform}`,
        `Received: ${new Date().toISOString()}`,
    ].join("\n")

    const apiKey = process.env.RESEND_API_KEY
    const to = process.env.CONTACT_TO_EMAIL
    if (!apiKey || !to) {
        // Not configured (e.g. local dev) — log so the submission isn't lost.
        console.log(`[contact] RESEND_API_KEY/CONTACT_TO_EMAIL not set — logging only:\n${subject}\n${text}`)
        return res.json({ ok: true })
    }

    try {
        const payload = {
            // Resend's shared sender works without a verified domain, but can
            // only deliver to the account owner's own email — exactly this case.
            from: process.env.CONTACT_FROM_EMAIL || "WhereDaBusStay <onboarding@resend.dev>",
            to: [to],
            subject,
            text,
        }
        if (cleanEmail) payload.reply_to = cleanEmail

        const r = await fetch("https://api.resend.com/emails", {
            method: "POST",
            headers: {
                Authorization: `Bearer ${apiKey}`,
                "Content-Type": "application/json",
            },
            body: JSON.stringify(payload),
        })
        if (!r.ok) {
            const detail = await r.text().catch(() => "")
            console.error(`[contact] Resend error ${r.status}: ${detail}`)
            return res.status(502).json({ error: "Could not send your message. Please try again later." })
        }
        res.json({ ok: true })
    } catch (err) {
        console.error("[contact] send failed:", err)
        res.status(502).json({ error: "Could not send your message. Please try again later." })
    }
})

const PORT = process.env.PORT || 3001
const USE_HTTPS = process.env.USE_HTTPS !== "false"

if (USE_HTTPS) {
    // Local dev: TLS via mkcert certs. Set USE_HTTPS=false in production
    // where TLS is terminated upstream (Railway, Render, etc.).
    const httpsOptions = {
        key: fs.readFileSync(process.env.SSL_KEY_PATH || "./192.168.4.27+2-key.pem"),
        cert: fs.readFileSync(process.env.SSL_CERT_PATH || "./192.168.4.27+2.pem"),
    }
    https.createServer(httpsOptions, app).listen(PORT, () => {
        console.log(`Server running on https://localhost:${PORT}`)
    })
} else {
    http.createServer(app).listen(PORT, () => {
        console.log(`Server running on http://localhost:${PORT}`)
    })
}

