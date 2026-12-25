/**
 * The colour of a stay.
 *
 * A stay does not wear the colour of its room any more. The table is warm
 * monochrome with one scarce accent, and the only thing worth colouring
 * is the STATE of the stay:
 *
 *   - black  — the stay is still to come: booked, firm, in the future.
 *   - grey   — the stay is over: it happened, it is history.
 *   - accent — somebody is in the room right now.
 *   - rose   — a manual block: dates closed by the desk, not a guest stay.
 *
 * In the dark theme "black" becomes the paper-white of the same idea: a
 * black chip on a dark table would be a hole in it, not a statement.
 *
 * The pending request keeps its dashed outline — it is not a stay yet, it
 * is a question about one — so it has no tone of its own.
 *
 * Blocked is checked before current: a manual block keeps its own tone
 * even if today falls inside it, so blocks never read as "someone is here."
 */
export function stayTone({ pending = false, current = false, past = false, blocked = false, darkMode = false } = {}) {
  if (pending) return null;

  if (blocked) {
    return darkMode
      ? { bg: 'rgba(255,255,255,0.04)', bd: 'rgba(231,201,189,0.3)', tx: '#e7c9bd' }
      : { bg: '#fdf2ee', bd: '#e7c9bd', tx: '#8a5a42' };
  }

  if (current) {
    return {
      bg: 'rgb(var(--accent-rgb))',
      bd: 'rgb(var(--accent-rgb))',
      tx: '#ffffff',
    };
  }

  if (past) {
    return darkMode
      ? { bg: 'rgba(255,255,255,0.055)', bd: 'rgba(255,255,255,0.13)', tx: '#8f8a85' }
      : { bg: '#e7e5e4', bd: '#d6d3d1', tx: '#57534e' };
  }

  return darkMode
    ? { bg: '#e7e5e4', bd: '#e7e5e4', tx: '#1c1917' }
    : { bg: '#1c1917', bd: '#1c1917', tx: '#ffffff' };
}
