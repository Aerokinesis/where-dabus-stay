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

// One stop as a card: the name with the next bus on the right, and the stop
// number, which way its buses go and the walk underneath. Tapping opens the
// stop's arrivals.
function StopRow({ stop, result, onSelectStop }) {
  const walk = Math.max(1, Math.round(stop.distance * WALK_MIN_PER_MILE));
  const bus = result?.bus;
  const live = bus?.estimated === "1";
  const directions = result?.directions || [];
  const details = [
    `Stop #${stop.stop_id}`,
    // Buses both ways (e.g. a route's two ends) read "Both ways".
    directions.length > 1 ? "Both ways" : directions[0],
    `~${walk} min walk`,
  ].filter(Boolean);
  return (
    <li>
      <button type="button" className={styles.row} onClick={() => onSelectStop(stop.stop_id)}>
        <span className={styles.top}>
          <span className={styles.name}>{titleCase(stop.stop_name)}</span>
          {!result || result.status === "loading" ? (
            <span className={styles.muted}>Checking…</span>
          ) : result.status === "error" ? (
            <span className={styles.muted}>Unavailable</span>
          ) : !bus ? (
            <span className={styles.muted}>No buses</span>
          ) : (
            <span className={styles.bus}>
              <span className={styles.route}>{bus.route}</span>
              <span
                className={`${styles.time} ${live ? styles.timeLive : ""}`}
                title={live ? "Live GPS estimate" : "Scheduled time"}
              >
                {minutesLabel(bus)}
              </span>
            </span>
          )}
        </span>
        <span className={styles.details}>{details.join(" · ")}</span>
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
