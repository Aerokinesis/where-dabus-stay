import { useRef } from "react";
import styles from "./NearbyStopsSheet.module.css";
import { busDueMs } from "../hooks/useNearestArrivals";

// Average walking pace, 3 mph = 20 min per mile. Distances are straight-line,
// so this is a lower bound ("~").
const WALK_MIN_PER_MILE = 20;
// A drag on the header this far (px) up or down expands or collapses the sheet.
const DRAG_THRESHOLD = 30;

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

// One stop: name and walk time on the left, the next bus due there on the
// right. Tapping opens the stop's arrivals.
function StopRow({ stop, result, onSelectStop }) {
  const walk = Math.max(1, Math.round(stop.distance * WALK_MIN_PER_MILE));
  const bus = result?.bus;
  const live = bus?.estimated === "1";
  return (
    <li>
      <button type="button" className={styles.row} onClick={() => onSelectStop(stop.stop_id)}>
        <span className={styles.stop}>
          <span className={styles.name}>{titleCase(stop.stop_name)}</span>
          <span className={styles.muted}>
            ~{walk} min walk · #{stop.stop_id}
          </span>
        </span>
        {!result || result.status === "loading" ? (
          <span className={styles.muted}>Checking…</span>
        ) : result.status === "error" ? (
          <span className={styles.muted}>Unavailable</span>
        ) : !bus ? (
          <span className={styles.muted}>No buses</span>
        ) : (
          <span className={styles.bus}>
            <span className={styles.busTop}>
              <span className={styles.route}>{bus.route}</span>
              <span
                className={`${styles.time} ${live ? styles.timeLive : ""}`}
                title={live ? "Live GPS estimate" : "Scheduled time"}
              >
                {minutesLabel(bus)}
              </span>
            </span>
            <span className={styles.headsign}>to {titleCase(bus.headsign)}</span>
          </span>
        )}
      </button>
    </li>
  );
}

// Bottom sheet on the Nearby map. Collapsed it lists the closest
// `collapsedCount` stops; expanded (tap or drag the header up) it lists up to
// `expandedCount` stops within walking distance, scrolling if needed.
function NearbyStopsSheet({
  stops,
  arrivals,
  expanded,
  onExpandedChange,
  onSelectStop,
  collapsedCount,
  expandedCount,
}) {
  const drag = useRef(null);
  const shown = stops.slice(0, expanded ? expandedCount : collapsedCount);
  const total = Math.min(stops.length, expandedCount);
  const canExpand = total > collapsedCount;

  const onPointerDown = (e) => {
    drag.current = { y: e.clientY, handled: false };
    // Keep getting moves once the finger leaves the header mid-drag.
    e.currentTarget.setPointerCapture?.(e.pointerId);
  };
  const onPointerMove = (e) => {
    const d = drag.current;
    if (!d || d.handled) return;
    const dy = e.clientY - d.y;
    if (dy < -DRAG_THRESHOLD && !expanded && canExpand) {
      d.handled = true;
      onExpandedChange(true);
    } else if (dy > DRAG_THRESHOLD && expanded) {
      d.handled = true;
      onExpandedChange(false);
    }
  };
  // A drag that already toggled the sheet shouldn't also count as a tap.
  const onClick = () => {
    const handled = drag.current?.handled;
    drag.current = null;
    if (!handled && canExpand) onExpandedChange(!expanded);
  };

  return (
    <section
      className={`${styles.sheet} ${expanded ? styles.sheetExpanded : ""}`}
      aria-label="Nearby stops"
    >
      <button
        type="button"
        className={styles.header}
        aria-expanded={canExpand ? expanded : undefined}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerCancel={() => (drag.current = null)}
        onClick={onClick}
      >
        <span className={styles.handle} aria-hidden="true" />
        <span className={styles.headerText}>
          <span className={styles.title}>Closest stops</span>
          {canExpand && (
            <span className={styles.toggle}>
              {expanded ? "Show less" : `See all ${total}`}
            </span>
          )}
        </span>
      </button>
      <ul className={styles.list}>
        {shown.map((stop) => (
          <StopRow
            key={stop.stop_id}
            stop={stop}
            result={arrivals[stop.stop_id]}
            onSelectStop={onSelectStop}
          />
        ))}
      </ul>
    </section>
  );
}

export default NearbyStopsSheet;
