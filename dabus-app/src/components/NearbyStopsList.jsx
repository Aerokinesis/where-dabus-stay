import styles from "./NearbyStopsList.module.css";
import { busDueMs } from "../hooks/useNearestArrivals";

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

// Stops nearest first, each with its walk time and next bus. Used by the
// mobile map's bottom sheet and the desktop Home panel.
function NearbyStopsList({ stops, arrivals, onSelectStop }) {
  return (
    <ul className={styles.list}>
      {stops.map((stop) => (
        <StopRow
          key={stop.stop_id}
          stop={stop}
          result={arrivals[stop.stop_id]}
          onSelectStop={onSelectStop}
        />
      ))}
    </ul>
  );
}

export default NearbyStopsList;
