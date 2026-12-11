import L from "leaflet";
import styles from "./NearbyStopsMap.module.css";
import { useCallback, useEffect, useRef, useState } from "react";
import {
  MapContainer,
  TileLayer,
  Marker,
  Popup,
  Circle,
  useMap,
  useMapEvents,
  AttributionControl,
} from "react-leaflet";
import MapFab from "./MapFab";
import NearbyStopsSheet from "./NearbyStopsSheet";
import { NEAREST_COUNT, EXPANDED_COUNT } from "../hooks/useNearestArrivals";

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
// The map centre that puts `target` in the middle of the part of the map not
// covered by the stops sheet (`inset` px tall along the bottom edge).
function centerAbove(map, target, zoom, inset) {
  if (!inset) return target;
  const point = map.project(target, zoom).add([0, inset / 2]);
  return map.unproject(point, zoom);
}

function FollowLocation({ location, getInset, followingRef, minZoom }) {
  const map = useMap();
  const lastLocation = useRef(location);

  useEffect(() => {
    if (location?.recenter && location !== lastLocation.current) {
      const zoom = Math.max(map.getZoom(), minZoom);
      // Only one of the mobile/desktop maps is visible; flyTo on the hidden,
      // zero-size one throws (NaN LatLng), so just jump it there.
      const { x, y } = map.getSize();
      if (x > 0 && y > 0) {
        const target = centerAbove(map, L.latLng(location.lat, location.lon), zoom, getInset());
        map.flyTo(target, zoom, { duration: 0.6 });
      } else map.setView([location.lat, location.lon], zoom, { animate: false });
      followingRef.current = true;
    }
    lastLocation.current = location;
  }, [location, map, getInset, followingRef, minZoom]);

  return null;
}

// The recenter button: flies back to the user, clear of the stops sheet.
function RecenterOnTrigger({ trigger, location, getInset, followingRef, minZoom }) {
  const map = useMap();

  useEffect(() => {
    if (trigger === 0 || !location) return;
    const zoom = Math.max(map.getZoom(), minZoom);
    const target = centerAbove(map, L.latLng(location.lat, location.lon), zoom, getInset());
    map.flyTo(target, zoom, { duration: 0.6 });
    followingRef.current = true;
    // Only the button press should move the map, not a new location fix.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [trigger]);

  return null;
}

// The first location fix usually lands before the stops sheet exists, so the
// map centres on the user before there's anything to make room for. When the
// sheet first appears, re-aim above it, unless the user has dragged the map
// since it last centred on them.
function ClearSheetOnAppear({ inset, location, followingRef }) {
  const map = useMap();

  useMapEvents({
    dragstart: () => {
      followingRef.current = false;
    },
  });

  useEffect(() => {
    if (!inset || !location || !followingRef.current) return;
    const { x, y } = map.getSize();
    if (!x || !y) return;
    const zoom = map.getZoom();
    const target = centerAbove(map, L.latLng(location.lat, location.lon), zoom, inset);
    map.flyTo(target, zoom, { duration: 0.4 });
    // Only when the sheet first appears, not on every new fix.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [inset]);

  return null;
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
  message,
  sheetExpanded = false,
  onSheetExpandedChange,
  // Opening zoom, and the closest the map zooms out to when it recenters.
  zoom = 15,
}) {
  const [recenterTrigger, setRecenterTrigger] = useState(0);
  // Height of the stops sheet over the bottom of the map, read when the map
  // recenters so the user lands in the middle of what's still visible.
  const showSheet = !!(nearestArrivals && userLocation && nearbyStopsMap?.length > 0);
  const overlayRef = useRef(null);
  const getSheetInset = useCallback(
    () => overlayRef.current?.querySelector("section")?.offsetHeight ?? 0,
    [],
  );
  // Whether the map is still centred on the user (no drag since it last
  // flew to them).
  const followingRef = useRef(false);
  // The sheet's height when it first appears (0 while there's none).
  const [firstSheetHeight, setFirstSheetHeight] = useState(0);
  useEffect(() => {
    if (!showSheet) return;
    const frame = requestAnimationFrame(() => setFirstSheetHeight(getSheetInset()));
    return () => {
      cancelAnimationFrame(frame);
      // Sheet gone: the next one to appear is "first" again.
      setFirstSheetHeight(0);
    };
  }, [showSheet, getSheetInset]);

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
        zoom={zoom}
        style={{ height: "100%", width: "100%" }}
        attributionControl={false}
      >
        {/* Top right, since the stops sheet covers the bottom edge */}
        <AttributionControl position="topright" />
        <MapMoveTracker onMapMove={onMapMove} />
        <FollowLocation location={userLocation} getInset={getSheetInset} followingRef={followingRef} minZoom={zoom} />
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
        <ClearSheetOnAppear inset={firstSheetHeight} location={userLocation} followingRef={followingRef} />
        <RecenterOnTrigger
          trigger={recenterTrigger}
          location={userLocation}
          getInset={getSheetInset}
          followingRef={followingRef}
          minZoom={zoom}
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

      <div className={styles.bottomOverlay} ref={overlayRef}>
      {message && (
        <p className={styles.message} role="alert">
          {message}
        </p>
      )}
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

      {showSheet && (
        <NearbyStopsSheet
          stops={nearbyStopsMap}
          arrivals={nearestArrivals}
          expanded={sheetExpanded}
          onExpandedChange={onSheetExpandedChange}
          onSelectStop={onSelectStop}
          collapsedCount={NEAREST_COUNT}
          expandedCount={EXPANDED_COUNT}
        />
      )}
      </div>
    </div>
  );
}

export default NearbyStopsMap;
