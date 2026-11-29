import { useEffect, useState } from "react";
import { API_BASE } from "../constants";

// How many of the closest stops get a next-bus lookup: the mobile sheet
// collapsed, and expanded (also the desktop Home list). The cap keeps the 30 s
// refresh to a handful of requests to TheBus.
export const NEAREST_COUNT = 2;
export const EXPANDED_COUNT = 10;
const REFRESH_MS = 30 * 1000;

// When the bus is due, in ms since epoch (null if the feed's time won't parse).
export function busDueMs(bus) {
  const t = new Date(`${bus.date} ${bus.stopTime}`).getTime();
  return Number.isNaN(t) ? null : t;
}

// The soonest bus that is really coming: canceled trips without live GPS are
// skipped (same rule as the arrivals list), as are rows already well past due.
function nextBus(arrivals, now) {
  for (const bus of arrivals || []) {
    const live = bus.estimated === "1";
    if (bus.canceled === "1" && !live) continue;
    const due = busDueMs(bus);
    if (due === null || due < now - 60 * 1000) continue;
    return bus;
  }
  return null;
}

// Which way the stop's upcoming buses travel, e.g. ["Eastbound"] or
// ["Eastbound", "Westbound"]. TheBus only labels direction per bus, and some
// stops are served both ways (a route's two ends, or two routes heading
// apart), so the stop gets every direction its buses show. Empty when no bus
// is due. Uses the same buses nextBus would consider.
function stopDirections(arrivals, now) {
  const directions = new Set();
  for (const bus of arrivals || []) {
    if (bus.canceled === "1" && bus.estimated !== "1") continue;
    const due = busDueMs(bus);
    if (due === null || due < now - 60 * 1000) continue;
    if (bus.direction) directions.add(bus.direction);
  }
  return [...directions].sort();
}

// Next bus at each of the closest `count` stops in `stops` (already sorted
// nearest first), refreshed every 30 s while `enabled`. Keyed by stop id:
// { status: "ok" | "error", bus, directions }; a stop not fetched yet has no
// entry.
export function useNearestArrivals(stops, enabled, count = NEAREST_COUNT) {
  const ids = (stops || []).slice(0, count).map((s) => s.stop_id);
  const key = ids.join(",");
  const [results, setResults] = useState({});

  useEffect(() => {
    if (!enabled || !key) return;
    const stopIds = key.split(",");
    let cancelled = false;

    // One request for every stop (the server caps a batch at EXPANDED_COUNT),
    // so a refresh costs one request against the API's rate limit, not ten.
    const load = async () => {
      let byStop = {};
      try {
        const res = await fetch(`${API_BASE}/api/arrivals/batch?stops=${stopIds.join(",")}`);
        if (res.ok) byStop = (await res.json()).stops || {};
      } catch {
        // Offline or refused: every stop below counts as an error.
      }
      const now = Date.now();
      const entries = stopIds.map((id) => {
        const stop = byStop[id];
        return [
          id,
          stop && !stop.error
            ? {
                status: "ok",
                bus: nextBus(stop.arrivals, now),
                directions: stopDirections(stop.arrivals, now),
              }
            : { status: "error" },
        ];
      });
      if (cancelled) return;
      setResults((prev) => {
        // Keep stops dropped from the list (sheet collapsed) so reopening it
        // shows their last times while the refresh runs.
        const next = { ...prev };
        for (const [id, value] of entries) {
          // A failed refresh keeps the last good time rather than flashing an error.
          next[id] = value.status === "error" && prev[id]?.status === "ok" ? prev[id] : value;
        }
        return next;
      });
    };

    load();
    const interval = setInterval(() => {
      if (document.visibilityState === "visible") load();
    }, REFRESH_MS);
    return () => {
      cancelled = true;
      clearInterval(interval);
    };
  }, [key, enabled]);

  return results;
}
