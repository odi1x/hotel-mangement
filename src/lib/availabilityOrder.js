/**
 * The hand-made order of the availability table.
 *
 * The front desk knows which tower they answer the phone for and which
 * unit is closest to the lift. The table must be able to say so: units
 * and buildings can be dragged into a custom order, and that order has to
 * survive a reload and a switch between the timeline and the monthly
 * grid.
 *
 * What is stored:
 *   - `locations` — the buildings, in the order the desk wants them.
 *   - `units`     — for each building, its units in the order the desk
 *                   wants them. A unit belongs to one building, so its
 *                   place is described inside that building only.
 *
 * Both layouts read the same two lists, so dragging a unit in the timeline
 * moves it in the monthly grid's rail, and dragging a building moves its
 * whole shelf of units in both.
 *
 * Storage is localStorage, scoped to the tenant (the admin's id) so two
 * properties sharing a browser never inherit each other's arrangement.
 * This module is deliberately the only place that touches storage —
 * moving it to the API later is a change in one file.
 */

const KEY = 'rentflow:availability-order:v1';

export const NO_LOCATION = '__no_location__';

/** The building key an apartment belongs to. */
export function locationKey(apartment) {
  const raw = (apartment?.location || '').trim();
  return raw || NO_LOCATION;
}

/** The scope a stored order belongs to — one per tenant. */
export function orderScope(user) {
  if (!user) return 'default';
  return String(user.adminId || user.userId || user.id || 'default');
}

const emptyOrder = () => ({ locations: [], units: {} });

export function loadOrder(scope) {
  try {
    const raw = window.localStorage.getItem(`${KEY}:${scope}`);
    if (!raw) return emptyOrder();
    const parsed = JSON.parse(raw);
    const units = {};
    if (parsed.units && typeof parsed.units === 'object') {
      Object.keys(parsed.units).forEach((key) => {
        const list = parsed.units[key];
        if (Array.isArray(list)) units[key] = list.filter((x) => typeof x === 'string');
      });
    }
    return {
      locations: Array.isArray(parsed.locations) ? parsed.locations.filter((x) => typeof x === 'string') : [],
      units,
    };
  } catch {
    return emptyOrder();
  }
}

export function saveOrder(scope, order) {
  try {
    window.localStorage.setItem(`${KEY}:${scope}`, JSON.stringify({
      locations: order.locations || [],
      units: order.units || {},
    }));
  } catch {
    /* a full or blocked store must never break the table */
  }
}

/**
 * Sort a list by a stored order. Anything the order does not mention keeps
 * its natural position at the end — a unit added after the desk arranged
 * the table shows up last instead of jumping into the middle.
 */
export function applyOrder(items, order, keyOf) {
  if (!order || !order.length) return items;
  const rank = new Map();
  order.forEach((id, i) => rank.set(id, i));
  return items
    .map((item, i) => ({ item, i, r: rank.has(keyOf(item)) ? rank.get(keyOf(item)) : Infinity }))
    .sort((a, b) => {
      if (a.r === b.r) return a.i - b.i;
      if (a.r === Infinity) return 1;
      if (b.r === Infinity) return -1;
      return a.r - b.r;
    })
    .map((x) => x.item);
}

/**
 * Move one item of a subset inside a bigger list.
 *
 * The subset is what the operator sees (the units of one building that
 * pass the current filter, say); the bigger list is the order that gets
 * stored (every unit of that building). `from` and `to` are indices in the
 * subset, and the item lands where the item it was dropped on used to be.
 */
export function moveWithin(list, subset, from, to) {
  if (from === to || from < 0 || to < 0 || from >= subset.length || to >= subset.length) return list;
  const next = list.slice();
  const moving = subset[from];
  const over = subset[to];
  const movingAt = next.indexOf(moving);
  if (movingAt === -1 || over === undefined) return list;
  next.splice(movingAt, 1);
  let at = next.indexOf(over);
  if (at === -1) return list;
  if (from < to) at += 1;
  next.splice(at, 0, moving);
  return next;
}

/** Move one item to an index inside the same list. */
export function moveTo(list, from, to) {
  if (from === to || from < 0 || to < 0 || from >= list.length || to >= list.length) return list;
  const next = list.slice();
  const [item] = next.splice(from, 1);
  next.splice(to, 0, item);
  return next;
}
