/**
 * Noon geometry for جدول التوفر.
 *
 * A stay is not a set of occupied nights — it is a handover with two
 * moments. The guest arrives in the afternoon of the first day and leaves
 * in the morning of the last. So a day is two halves:
 *
 *      ┌──────────────┬──────────────┐
 *      │   morning    │  afternoon   │
 *      │ half 0       │ half 1       │
 *      │ check-out    │ check-in     │
 *      └──────────────┴──────────────┘
 *
 * The table is RTL, so time still runs right → left: the morning half is
 * the RIGHT half of the cell and the afternoon half is the LEFT one. A stay
 * therefore runs from the middle of its first day to the middle of its last
 * day, and two stays that meet on the same day touch at that line instead
 * of piling on top of each other.
 *
 *     │  20  │  21  │  22  │  23  │
 *     │      │░░▓▓▓▓▓▓▓▓│      │
 *        ▲        ▲
 *     checkout  check-in        ← both at noon
 *
 * Everything in this module works in *half-day* units: half 2D is the
 * morning of day D, half 2D+1 is its afternoon. The two views translate
 * those into their own grids:
 *
 *   - the timeline turns its day columns into two tracks each, so a bar
 *     can start in the middle of a day;
 *   - the monthly grid turns its seven day columns into fourteen tracks.
 *
 * Lanes are the second line of defence. Two stays can still genuinely
 * overlap (a double booking in the data); when that happens they are
 * stacked in separate lanes so neither is ever drawn on top of the other.
 */

export const dayMs = 86400000;

/** Whole days since the epoch for a date — the unit both views count in. */
export function floorDay(dt) {
  return Math.floor(new Date(dt.getFullYear(), dt.getMonth(), dt.getDate()).getTime() / dayMs);
}

export const HALF_MORNING = 0;
export const HALF_AFTERNOON = 1;

/**
 * The halves a stay occupies: the afternoon of the first day through the
 * morning of the last. `endDate` is the checkout day, so a one-night stay
 * (20 → 21) touches exactly two halves and lands between two middles.
 */
export function stayHalves(startDay, endDay) {
  const from = startDay * 2 + HALF_AFTERNOON;
  const to = Math.max(from, endDay * 2 + HALF_MORNING);
  return { from, to };
}

/**
 * Position every stay of one unit inside a visible range and give each one
 * a lane.
 *
 * Half indices are local to `rangeStart`, so 0 is the morning of the first
 * visible day. A stay that began before the range keeps its full first day
 * (it fills the whole cell); a stay that ends after the range keeps its
 * full last day.
 *
 * Returns `{ items, laneCount }` where each item is
 * `{ booking, from, to, lane, startDay, endDay }`.
 */
export function positionStays(bookings, rangeStart, rangeEnd) {
  const days = rangeEnd - rangeStart + 1;
  const lastHalf = days * 2 - 1;
  const items = [];

  (bookings || []).forEach((b) => {
    if (!b || b.status === 'cancelled' || b.status === 'checked_out_early') return;
    const start = floorDay(new Date(b.startDate));
    const end = floorDay(new Date(b.endDate));
    if (end < rangeStart || start > rangeEnd) return;

    let from = (start - rangeStart) * 2 + HALF_AFTERNOON;
    let to = (end - rangeStart) * 2 + HALF_MORNING;
    if (start < rangeStart) from = 0;
    if (end > rangeEnd) to = lastHalf;
    if (to < from) to = from;

    items.push({
      booking: b,
      from,
      to,
      startDay: start,
      endDay: end,
      // Whether the stay really begins / ends inside the visible range. A
      // stay that is only passing through has no edge to mark.
      enters: start >= rangeStart && start <= rangeEnd,
      leaves: end >= rangeStart && end <= rangeEnd,
    });
  });

  items.sort((a, b) => a.from - b.from || a.to - b.to);

  // Lane assignment: a lane is free once the stay before it has released
  // its last half. Two stays that only meet at noon (one checks out on the
  // day the other checks in) share a lane — that is the whole point.
  const laneEnds = [];
  items.forEach((it) => {
    let lane = -1;
    for (let i = 0; i < laneEnds.length; i++) {
      if (laneEnds[i] < it.from) { lane = i; break; }
    }
    if (lane === -1) {
      lane = laneEnds.length;
      laneEnds.push(it.to);
    } else {
      laneEnds[lane] = it.to;
    }
    it.lane = lane;
  });

  return { items, laneCount: laneEnds.length };
}

/**
 * The nights a unit cannot sell. Night D is the night between day D and
 * day D+1; a stay from S to E keeps nights S … E−1.
 *
 * A day whose night is free is still bookable even when a guest checks out
 * that morning — the room changes hands at noon.
 */
export function blockedNights(bookings, rangeStart, rangeEnd) {
  const blocked = new Set();
  (bookings || []).forEach((b) => {
    if (!b || b.status === 'cancelled' || b.status === 'checked_out_early') return;
    const start = floorDay(new Date(b.startDate));
    const end = floorDay(new Date(b.endDate));
    const from = Math.max(start, rangeStart);
    const to = Math.min(end - 1, rangeEnd);
    for (let d = from; d <= to; d++) blocked.add(d - rangeStart);
  });
  return blocked;
}

/**
 * The stretch of days a drag may cover around its anchor.
 *
 * Going backwards, every day added becomes a night that has to be free.
 * Going forwards, the last day is the checkout day — its night belongs to
 * the next stay — so the drag may reach the first blocked day and stop
 * there.
 */
export function freeBounds(anchor, blocked, lastIndex) {
  let lo = anchor;
  while (lo - 1 >= 0 && !blocked.has(lo - 1)) lo--;
  let hi = anchor;
  while (hi < lastIndex && !blocked.has(hi)) hi++;
  return { lo, hi };
}

/** Clip a drag target to the free stretch around its anchor. */
export function clampRange(anchor, target, bounds) {
  if (target >= anchor) return { lo: anchor, hi: Math.min(target, bounds.hi) };
  return { lo: Math.max(target, bounds.lo), hi: anchor };
}
