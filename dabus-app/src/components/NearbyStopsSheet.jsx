import { useRef } from "react";
import styles from "./NearbyStopsSheet.module.css";
import NearbyStopsList from "./NearbyStopsList";

// A drag on the header this far (px) up or down expands or collapses the sheet.
const DRAG_THRESHOLD = 30;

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
          <span className={styles.title}>Nearby bus stops</span>
          {canExpand && (
            <span className={styles.toggle}>
              {expanded ? "Show less" : `See all ${total}`}
            </span>
          )}
        </span>
      </button>
      <div className={styles.body}>
        <NearbyStopsList stops={shown} arrivals={arrivals} onSelectStop={onSelectStop} />
      </div>
    </section>
  );
}

export default NearbyStopsSheet;
