import styles from "./AdherenceBadge.module.css";

// Within this many minutes either way reads as "On time", so the badge
// doesn't flicker between "1 min late" and "1 min early".
const ON_TIME_MIN = 1;
// Older than this and TheBus's adherence describes where the bus was, not
// where it is; show nothing rather than a stale claim.
const MAX_REPORT_AGE_S = 120;

// "5 min late" / "2 min early" / "On time". Adherence is minutes off schedule
// with positive = early, negative = late: TheBus's vehicle adherence for a
// tracked bus, or the server's at-this-stop figure on an arrival card.
// scheduledTime ("3:58 PM"), when given, adds a "Due 3:58 PM" line under a
// late or early label, so "4 mins" beside "31 min late" reads as a bus that
// was due half an hour ago rather than a contradiction. The two lines are
// siblings, so the parent lays them out (the arrival card stacks them).
function AdherenceBadge({
  adherence,
  ageS,
  scheduledTime,
  title = "Compared with the schedule, from TheBus's live vehicle data",
}) {
  if (adherence == null) return null;
  if (ageS != null && ageS > MAX_REPORT_AGE_S) return null;

  let label, tone;
  const onTime = Math.abs(adherence) <= ON_TIME_MIN;
  if (onTime) {
    label = "On time";
    tone = styles.onTime;
  } else if (adherence < 0) {
    label = `${-adherence} min late`;
    tone = styles.late;
  } else {
    label = `${adherence} min early`;
    tone = styles.early;
  }

  return (
    <>
      <span className={`${styles.badge} ${tone}`} title={title}>
        {label}
      </span>
      {scheduledTime && !onTime && <span className={styles.due}>Due {scheduledTime}</span>}
    </>
  );
}

export default AdherenceBadge;
