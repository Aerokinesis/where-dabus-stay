import L from "leaflet";
import styles from "./NearbyStopsMap.module.css";
import { useEffect, useRef, useState } from "react";
import {
  MapContainer,
  TileLayer,
  Marker,
  Popup,
  Circle,
  useMap,
  useMapEvents,
} from "react-leaflet";
import MapRecenterControl from "./MapRecenterControl";
import MapFab from "./MapFab";
import { NEAREST_COUNT, busDueMs } from "../hooks/useNearestArrivals";

// Stop dot size: 18px across, outline included, for both marker kinds.
const DOT = 18;
const DOT_BORDER = 2;
// Direction-arrow marker: the arrow keeps its original size above the dot.
// Drawn 1:1 in px; the anchor and rotation origin are the dot's centre so the
// dot sits exactly on the stop and the arrow swings around it.
const ARROW_W = 20;
const ARROW_CX = ARROW_W / 2;
const ARROW_CY = 21;
const ARROW_H = ARROW_CY + DOT / 2 + 1;
const DOT_R = (DOT - DOT_BORDER) / 2; // circle radius; the stroke straddles it

function MapMoveTracker({ onMapMove }) {
  const lastCenter = useRef(null);
  useMapEvents({
    moveend: (e) => {
      const c = e.target.getCenter();
      if (
        !lastCenter.current ||
        Math.abs(c.lat - lastCenter.current.lat) > 0.00001 ||
        Math.abs(c.lng - lastCenter.current.lng) > 0.00001
      ) {
        lastCenter.current = c;
        onMapMove(c);
      }
    },
  });
  return null;
}

// Flies to each new location fix flagged `recenter` that arrives while the map
// is mounted (app open, refresh button, resume). The fix the map mounted with
// is skipped, as are background re-fixes, so the user's panning is kept.
function FollowLocation({ location }) {
  const map = useMap();
  const lastLocation = useRef(location);

  useEffect(() => {
    if (location?.recenter && location !== lastLocation.current) {
      const target = [location.lat, location.lon];
      const zoom = Math.max(map.getZoom(), 15);
      // Only one of the mobile/desktop maps is visible; flyTo on the hidden,
      // zero-size one throws (NaN LatLng), so just jump it there.
      const { x, y } = map.getSize();
      if (x > 0 && y > 0) map.flyTo(target, zoom, { duration: 0.6 });
      else map.setView(target, zoom, { animate: false });
    }
    lastLocation.current = location;
  }, [location, map]);

  return null;
}

// Average walking pace, 3 mph = 20 min per mile. Distances are straight-line,
// so this is a lower bound ("~").
const WALK_MIN_PER_MILE = 20;

function titleCase(name) {
  return name.toLowerCase().replace(/\b\w/g, (c) => c.toUpperCase());
}

function minutesLabel(bus) {
  const diff = Math.round((busDueMs(bus) - Date.now()) / 60000);
  if (diff <= 0) return "Now";
  if (diff < 60) return `${diff} min`;
  const mins = diff % 60;
  return `${Math.floor(diff / 60)} hr${mins ? ` ${mins} min` : ""}`;
}

// One card per nearest stop, along the bottom of the map: the stop, how far a
// walk it is, and the next bus due there. Tapping opens the stop's arrivals.
function NearestStopCard({ stop, result, onSelectStop }) {
  const walk = Math.max(1, Math.round(stop.distance * WALK_MIN_PER_MILE));
  const bus = result?.bus;
  return (
    <button
      type="button"
      className={styles.nearestCard}
      onClick={() => onSelectStop(stop.stop_id)}
    >
      <span className={styles.nearestTop}>
        <span className={styles.nearestName}>{titleCase(stop.stop_name)}</span>
        <span className={styles.nearestWalk}>~{walk} min walk</span>
      </span>
      {!result || result.status === "loading" ? (
        <span className={styles.nearestMuted}>Checking buses…</span>
      ) : result.status === "error" ? (
        <span className={styles.nearestMuted}>Times unavailable</span>
      ) : !bus ? (
        <span className={styles.nearestMuted}>No upcoming buses</span>
      ) : (
        <span className={styles.nearestBusInfo}>
          <span className={styles.nearestBus}>
            <span className={styles.nearestRoute}>{bus.route}</span>
            <span
              className={`${styles.nearestTime} ${bus.estimated === "1" ? styles.nearestTimeLive : ""}`}
              title={bus.estimated === "1" ? "Live GPS estimate" : "Scheduled time"}
            >
              {minutesLabel(bus)}
            </span>
          </span>
          <span className={styles.nearestHeadsign}>to {titleCase(bus.headsign)}</span>
        </span>
      )}
    </button>
  );
}

function NearbyStopsMap({
  userLocation,
  nearbyStopsMap,
  onSelectStop,
  onMount,
  mapCenter,
  onMapMove,
  fullHeight,
  searchRadius = 0.25,
  onRefreshLocation,
  locating = false,
  findingLocation = false,
  needsLocationTap = false,
  onLocateTap,
  nearestArrivals,
}) {
  const [recenterTrigger, setRecenterTrigger] = useState(0);

  useEffect(() => {
    if (onMount) onMount();
  }, []);

  // index.html preloads the centre tile for this view; keep its centre, zoom
  // and tile URL in step if these change.
  const defaultCenter = [21.3069, -157.8583];
  const initialCenter = mapCenter
    ? [mapCenter.lat, mapCenter.lng]
    : userLocation
      ? [userLocation.lat, userLocation.lon]
      : defaultCenter;


  return (
    <div className={fullHeight ? styles.mapWrapperFull : styles.mapWrapper}>
      <MapContainer
        center={initialCenter}
        zoom={15}
        style={{ height: "100%", width: "100%" }}
      >
        <MapMoveTracker onMapMove={onMapMove} />
        <FollowLocation location={userLocation} />
        <TileLayer
          url="https://tile.openstreetmap.org/{z}/{x}/{y}.png"
          attribution='&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>'
        />
        {userLocation && (
          <>
            <Marker position={[userLocation.lat, userLocation.lon]} zIndexOffset={-1000}>
              <Popup>You are here</Popup>
            </Marker>

            <Circle
              center={[userLocation.lat, userLocation.lon]}
              radius={searchRadius * 1609.34}
              pathOptions={{
                color: "#1a6faf",
                fillColor: "#1a6faf",
                fillOpacity: 0.1,
              }}
            />
          </>
        )}
        {nearbyStopsMap &&
          nearbyStopsMap.map((stop) => (
            <Marker
              key={stop.stop_id}
              position={[parseFloat(stop.stop_lat), parseFloat(stop.stop_lon)]}
              icon={L.divIcon({
                className: "",
                html: stop.bearing != null
                  ? `<div style="width:${ARROW_W}px;height:${ARROW_H}px;transform:rotate(${stop.bearing}deg);transform-origin:${ARROW_CX}px ${ARROW_CY}px;">
                       <svg width="${ARROW_W}" height="${ARROW_H}" viewBox="0 0 ${ARROW_W} ${ARROW_H}" xmlns="http://www.w3.org/2000/svg">
                         <polygon points="10,2 15,11 5,11" fill="#e8b84b" stroke="#1a1a1a" stroke-width="1.5" stroke-linejoin="round"/>
                         <circle cx="${ARROW_CX}" cy="${ARROW_CY}" r="${DOT_R}" fill="#e8b84b" stroke="#1a1a1a" stroke-width="${DOT_BORDER}"/>
                       </svg>
                     </div>`
                  : `<div style="width:${DOT}px;height:${DOT}px;background:#e8b84b;border:${DOT_BORDER}px solid #1a1a1a;border-radius:50%;box-sizing:border-box;cursor:pointer;"></div>`,
                iconSize: stop.bearing != null ? [ARROW_W, ARROW_H] : [DOT, DOT],
                iconAnchor: stop.bearing != null ? [ARROW_CX, ARROW_CY] : [DOT / 2, DOT / 2],
              })}
            >
              <Popup>
                <strong>
                  {stop.stop_name
                    .toLowerCase()
                    .replace(/\b\w/g, (c) => c.toUpperCase())}
                </strong>
                <br />
                Stop #{stop.stop_id} — {stop.distance.toFixed(2)} mi away
                <br />
                <button
                  className={styles.popupBtn}
                  onClick={() => onSelectStop(stop.stop_id)}
                >
                  Get Arrivals
                </button>
              </Popup>
            </Marker>
          ))}
        <MapRecenterControl
          trigger={recenterTrigger}
          center={userLocation ? [userLocation.lat, userLocation.lon] : null}
        />
      </MapContainer>

      {/* Always rendered so it can fade out once the fix arrives */}
      <div
        className={`${styles.locatingShade} ${findingLocation ? styles.locatingShadeOn : ""}`}
        aria-hidden="true"
      />

      {needsLocationTap && onLocateTap && (
        <button type="button" className={styles.locateTapBtn} onClick={onLocateTap}>
          <svg
            width="18"
            height="18"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
            strokeLinecap="round"
            strokeLinejoin="round"
            aria-hidden="true"
          >
            <path d="M12 21s-7-6.2-7-11.5A7 7 0 0 1 19 9.5C19 14.8 12 21 12 21z" />
            <circle cx="12" cy="9.5" r="2.5" />
          </svg>
          Show stops near me
        </button>
      )}

      {findingLocation && (
        <div className={styles.locatingPill} role="status">
          <span className={styles.locatingDot} aria-hidden="true" />
          Finding your location…
        </div>
      )}

      {userLocation && Array.isArray(nearbyStopsMap) && nearbyStopsMap.length === 0 && (
        <div className={styles.noStopsBanner}>
          No stops found nearby — TheBus only serves Oahu, Hawaiʻi
        </div>
      )}

      <div className={styles.bottomOverlay}>
      <div className={styles.fabStack}>
        {onRefreshLocation && (
          <MapFab
            onClick={onRefreshLocation}
            ariaLabel="Refresh my location"
            disabled={locating}
          >
            <svg
              width="20"
              height="20"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2.5"
              strokeLinecap="round"
              strokeLinejoin="round"
              aria-hidden="true"
              style={locating ? { animation: "spin 1s linear infinite" } : undefined}
            >
              <path d="M23 4v6h-6" />
              <path d="M1 20v-6h6" />
              <path d="M3.51 9a9 9 0 0 1 14.85-3.36L23 10M1 14l4.64 4.36A9 9 0 0 0 20.49 15" />
            </svg>
          </MapFab>
        )}
        {userLocation && (
          <MapFab
            onClick={() => setRecenterTrigger((t) => t + 1)}
            ariaLabel="Recenter map on your location"
          >
            <svg
              width="22"
              height="22"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
              strokeLinecap="round"
              strokeLinejoin="round"
              aria-hidden="true"
            >
              <circle cx="12" cy="12" r="3" />
              <line x1="12" y1="2" x2="12" y2="5" />
              <line x1="12" y1="19" x2="12" y2="22" />
              <line x1="2" y1="12" x2="5" y2="12" />
              <line x1="19" y1="12" x2="22" y2="12" />
            </svg>
          </MapFab>
        )}
      </div>

      {nearestArrivals && userLocation && nearbyStopsMap?.length > 0 && (
        <div className={styles.nearestRow} aria-label="Closest stops">
          {nearbyStopsMap.slice(0, NEAREST_COUNT).map((stop) => (
            <NearestStopCard
              key={stop.stop_id}
              stop={stop}
              result={nearestArrivals[stop.stop_id]}
              onSelectStop={onSelectStop}
            />
          ))}
        </div>
      )}
      </div>
    </div>
  );
}

export default NearbyStopsMap;
