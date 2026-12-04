import { useState } from "react";
import styles from "./ArrivalsList.module.css";
import RouteAlerts from "./RouteAlerts";
import AdherenceBadge from "./AdherenceBadge";

function ArrivalsList({
  arrivals,
  selectedBus,
  trackingLoading,
  onShowMap,
  currentStop,
  isFavorited,
  onSaveStop,
  lastUpdated,
  onRefresh,
  alerts,
  hiddenAlerts,
  onDismissAlert,
  onRestoreAlerts,
  view = "list",
  onChangeView,
}) {
  const [refreshing, setRefreshing] = useState(false);
  // Grouped view: keys of the cards opened up to show every arrival.
  const [expanded, setExpanded] = useState(() => new Set());
  const toggleExpanded = (key) =>
    setExpanded((prev) => {
      const next = new Set(prev);
      if (!next.delete(key)) next.add(key);
      return next;
    });
  const getMinutesUntil = (stopTime, date) => {
    const now = new Date();
    const arrival = new Date(`${date} ${stopTime}`);
    const diff = Math.round((arrival - now) / 60000);
    if (diff <= 0) return "Now";
    if (diff === 1) return "1 min";
    if (diff < 60) return `${diff} mins`;
    const hours = Math.floor(diff / 60);
    const mins = diff % 60;
    if (mins === 0) return `${hours} hr`;
    return `${hours} hr ${mins} min`;
  };

  // Compact form of getMinutesUntil for the grouped tiles: a big value and
  // a small unit under it.
  const getTileTime = (stopTime, date) => {
    const diff = Math.round((new Date(`${date} ${stopTime}`) - new Date()) / 60000);
    if (diff <= 0) return { value: "Now", unit: "" };
    if (diff < 60) return { value: diff, unit: diff === 1 ? "minute" : "minutes" };
    const mins = diff % 60;
    return { value: `${Math.floor(diff / 60)}h${mins ? ` ${mins}m` : ""}`, unit: "" };
  };

  // The list card's big countdown: a number with a small unit beside it
  // ("4 min"), or a single value ("Now", "1h 5m").
  const getCardEta = (stopTime, date) => {
    const diff = Math.round((new Date(`${date} ${stopTime}`) - new Date()) / 60000);
    if (diff <= 0) return { value: "Now", unit: "" };
    if (diff < 60) return { value: diff, unit: "min" };
    const mins = diff % 60;
    return { value: `${Math.floor(diff / 60)}h${mins ? ` ${mins}m` : ""}`, unit: "" };
  };

  const getStatus = (bus) => {
    const isArrived = bus.arrived === true;
    const isLive = bus.estimated === "1";
    // TheBus sometimes leaves the canceled flag set on a block that a
    // vehicle is still running. Live GPS means a bus really is coming,
    // so it overrides the flag; canceled + no GPS is exactly what a
    // real cancellation looks like (a canceled trip has no vehicle
    // transmitting), so that's when we trust it.
    const isCanceled = bus.canceled === "1" && !isLive;
    return { isArrived, isLive, isCanceled };
  };

  const safeArrivals = arrivals || [];
  const isGrouped = view === "grouped";

  // One group per route + headsign, in order of each group's soonest bus
  // (the feed is already chronological, so first appearance wins).
  const groups = [];
  if (isGrouped) {
    const byKey = new Map();
    for (const bus of safeArrivals) {
      const key = `${bus.route}|${bus.headsign}`;
      let group = byKey.get(key);
      if (!group) {
        group = { key, route: bus.route, headsign: bus.headsign, buses: [] };
        byKey.set(key, group);
        groups.push(group);
      }
      group.buses.push(bus);
    }
  }

  const routesByDirection = safeArrivals.reduce((acc, bus) => {
    if (bus.arrived || !bus.direction) return acc;
    if (!acc[bus.direction]) acc[bus.direction] = new Set();
    acc[bus.direction].add(bus.route);
    return acc;
  }, {});

  return (
    
    <div className={styles.container}>
      {currentStop && (
        <div className={styles.stopHeader}>
          <div className={styles.stopInfo}>
            <span className={styles.stopName}>{currentStop.name}</span>
            <span className={styles.stopId}>Stop #{currentStop.id}</span>
          </div>
          <button
            className={`${styles.saveBtn} ${isFavorited ? styles.saved : ""}`}
            onClick={() => onSaveStop(isFavorited)}
          >
            <svg
              width="14"
              height="14"
              viewBox="0 0 24 24"
              fill={isFavorited ? "currentColor" : "none"}
              stroke="currentColor"
              strokeWidth="2"
              strokeLinecap="round"
              strokeLinejoin="round"
              style={{
                color: isFavorited ? "var(--danger)" : "currentColor",
                flexShrink: 0,
              }}
            >
              <path d="M20.84 4.61a5.5 5.5 0 0 0-7.78 0L12 5.67l-1.06-1.06a5.5 5.5 0 0 0-7.78 7.78l1.06 1.06L12 21.23l7.78-7.78 1.06-1.06a5.5 5.5 0 0 0 0-7.78z" />
            </svg>
            {isFavorited ? "Added to Favorites" : "Add to Favorites"}
          </button>
        </div>
      )}

      {(lastUpdated || onChangeView) && (
        <div className={styles.lastUpdatedRow}>
          {lastUpdated && (
            <span className={styles.lastUpdated}>
              Updated {lastUpdated.toLocaleTimeString()}
            </span>
          )}
          {lastUpdated && onRefresh && (
            <button
              className={styles.refreshBtn}
              aria-label="Refresh arrivals"
              disabled={refreshing}
              onClick={async () => {
                setRefreshing(true);
                await onRefresh();
                setRefreshing(false);
              }}
            >
              <svg
                width="13"
                height="13"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="2.2"
                strokeLinecap="round"
                strokeLinejoin="round"
                className={refreshing ? styles.spinning : ""}
                aria-hidden="true"
              >
                <polyline points="23 4 23 10 17 10" />
                <polyline points="1 20 1 14 7 14" />
                <path d="M3.51 9a9 9 0 0 1 14.85-3.36L23 10M1 14l4.64 4.36A9 9 0 0 0 20.49 15" />
              </svg>
            </button>
          )}
          {onChangeView && (
            <div className={styles.viewSeg} role="group" aria-label="Arrivals view">
              {[
                ["list", "List"],
                ["grouped", "Grouped"],
              ].map(([value, label]) => (
                <button
                  key={value}
                  className={`${styles.viewSegBtn} ${view === value ? styles.viewSegActive : ""}`}
                  onClick={() => onChangeView(value)}
                  aria-pressed={view === value}
                >
                  {label}
                </button>
              ))}
            </div>
          )}
        </div>
      )}

      <RouteAlerts
        alerts={alerts}
        hiddenAlerts={hiddenAlerts}
        onDismiss={onDismissAlert}
        onRestore={onRestoreAlerts}
      />

      {safeArrivals.length > 0 && (
        <div className={styles.summary}>
          {Object.entries(routesByDirection).map(([direction, routes]) => (
            <div key={direction} className={styles.summaryRow}>
              <span className={styles.summaryDirection}>{direction}</span>
              <span className={styles.summaryRoutes}>
                {[...routes]
                  .sort((a, b) =>
                    a.localeCompare(b, undefined, { numeric: true }),
                  )
                  .join(" · ")}
              </span>
            </div>
          ))}
        </div>
      )}

      {safeArrivals.length === 0 && (
        <div className={styles.empty}>
          <p className={styles.emptyTitle}>No upcoming buses</p>
          <p className={styles.emptyHint}>
            There are no scheduled arrivals at this stop right now. Service may
            be on a break or finished for the day.
          </p>
        </div>
      )}

      {isGrouped && (
        <div className={styles.list}>
          {groups.map((group) => {
            const isOpen = expanded.has(group.key);
            const shown = isOpen ? group.buses : group.buses.slice(0, 3);
            const extra = group.buses.length - 3;
            const last = group.buses[group.buses.length - 1];
            return (
              <div key={group.key} className={styles.card}>
                <div className={styles.cardTop}>
                  <div className={styles.routeBadge}>{group.route}</div>
                  <span className={styles.groupArrow} aria-hidden="true">→</span>
                  <div className={styles.headsign}>{group.headsign}</div>
                </div>
                <div className={styles.groupBody}>
                  <div className={styles.tiles}>
                    {shown.map((bus) => {
                      const { isArrived, isLive, isCanceled } = getStatus(bus);
                      const isTracking = selectedBus?.id === bus.id;
                      // Same wording as the list ("5 mins"); hours use the
                      // compact form so they fit a tile.
                      const { value, unit } = getTileTime(bus.stopTime, bus.date);
                      const chipText = isArrived
                        ? "Arrived"
                        : isCanceled
                          ? "—"
                          : unit
                            ? getMinutesUntil(bus.stopTime, bus.date)
                            : value;
                      const canTrack = isLive && !isArrived;
                      const Tile = canTrack ? "button" : "div";
                      return (
                        <Tile
                          key={bus.id}
                          className={`${styles.tile} ${isCanceled ? styles.tileCanceled : ""} ${isTracking ? styles.tileTracking : ""}`}
                          {...(canTrack && {
                            type: "button",
                            onClick: () => onShowMap(bus),
                            disabled: trackingLoading || isTracking,
                            "aria-label": `Track route ${group.route} bus #${bus.vehicle}, live, ${chipText}, ${bus.stopTime}`,
                          })}
                        >
                          <span className={isArrived ? styles.arrivedTime : styles.time}>
                            {chipText}
                          </span>
                          <span className={styles.tileClock}>{bus.stopTime}</span>
                          {!isArrived && (
                            <span
                              className={`${styles.liveTag} ${isLive ? styles.live : isCanceled ? styles.canceledPill : styles.scheduled}`}
                            >
                              {isTracking
                                ? trackingLoading
                                  ? "Loading..."
                                  : "● Tracking"
                                : isLive
                                  ? "● Live"
                                  : isCanceled
                                    ? "○ Canceled"
                                    : "○ Scheduled"}
                            </span>
                          )}
                        </Tile>
                      );
                    })}
                  </div>
                  <div className={styles.groupSide}>
                    <span className={styles.groupLastLabel}>Last</span>
                    <span className={styles.groupLastTime}>{last.stopTime}</span>
                    {extra > 0 && (
                      <button
                        type="button"
                        className={styles.groupMore}
                        onClick={() => toggleExpanded(group.key)}
                        aria-expanded={isOpen}
                        aria-label={
                          isOpen
                            ? `Show fewer route ${group.route} arrivals`
                            : `Show ${extra} more route ${group.route} arrivals`
                        }
                      >
                        <svg
                          width="14"
                          height="14"
                          height="18"
                          viewBox="0 0 24 24"
                          fill="none"
                          stroke="currentColor"
                          strokeWidth="2"
                          strokeLinecap="round"
                          strokeLinejoin="round"
                          aria-hidden="true"
                          className={isOpen ? styles.groupMoreOpen : ""}
                        >
                          <polyline points="9 18 15 12 9 6" />
                        </svg>
                      </button>
                    )}
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      )}

      {!isGrouped && (
      <div className={styles.list}>
        {safeArrivals.map((bus) => {
          const { isArrived, isLive, isCanceled } = getStatus(bus);

          const eta = getCardEta(bus.stopTime, bus.date);
          const meta = [
            isArrived ? `Due ${bus.stopTime}` : bus.stopTime,
            (isLive || isArrived) && bus.vehicle ? `Bus ${bus.vehicle}` : null,
          ].filter(Boolean);

          return (
          <div
            key={bus.id}
            className={`${styles.card} ${isArrived ? styles.arrivedCard : ""} ${isCanceled ? styles.canceled : ""}`}
          >
            <div className={styles.cardTop}>
              <div className={styles.routeBadge}>{bus.route}</div>
              <div className={styles.headsign}>{bus.headsign}</div>
              <div className={styles.eta}>
                {isArrived ? (
                  <span className={styles.etaArrived}>Arrived</span>
                ) : isCanceled ? (
                  <span className={styles.etaValue}>—</span>
                ) : (
                  <span className={styles.etaValue}>
                    {eta.value}
                    {eta.unit && <span className={styles.etaUnit}> {eta.unit}</span>}
                  </span>
                )}
                {/* Server-computed: estimated time here vs. this trip's scheduled time here. */}
                {isLive && !isArrived && (
                  <AdherenceBadge
                    variant="text"
                    adherence={bus.adherence}
                    title="This bus's estimated time at this stop compared with its scheduled time"
                  />
                )}
              </div>
            </div>

            <div className={styles.cardBottom}>
              <span
                className={`${styles.statusText} ${isArrived ? styles.statusArrived : isLive ? styles.statusLive : isCanceled ? styles.statusCanceled : styles.statusScheduled}`}
              >
                {isArrived ? "✓ Arrived" : isLive ? "● Live" : isCanceled ? "○ Canceled" : "○ Scheduled"}
              </span>
              <span className={styles.cardMeta}>
                <span className={styles.scheduledTime}>{meta[0]}</span>
                {meta[1] && <> · {meta[1]}</>}
              </span>
              {!isArrived && (
                <>
                  {isLive &&
                    (selectedBus?.id === bus.id ? (
                      <span className={styles.trackingPill}>
                        {trackingLoading ? (
                          "Loading..."
                        ) : (
                          <>
                            <span aria-hidden="true">●</span> Tracking
                          </>
                        )}
                      </span>
                    ) : (
                      <button
                        className={styles.mapBtn}
                        onClick={() => onShowMap(bus)}
                        disabled={trackingLoading}
                        // Every card's button reads "Track"; say which bus, as
                        // the grouped view's tiles do.
                        aria-label={`Track route ${bus.route} to ${bus.headsign}, bus #${bus.vehicle}, ${getMinutesUntil(bus.stopTime, bus.date)}, ${bus.stopTime}`}
                      >
                        Track
                      </button>
                    ))}
                </>
              )}
            </div>
          </div>
          );
        })}
      </div>
      )}
    </div>
  );
}

export default ArrivalsList;
