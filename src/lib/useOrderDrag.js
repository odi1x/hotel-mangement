import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';

/**
 * Reordering for a list that the desk can arrange by hand.
 *
 * The interaction is deliberately plain: press a grip, drag, and the list
 * rearranges itself under the pointer — the item you are closest to is the
 * one you take the place of. Nothing is floating, nothing is a preview
 * outline, and the result is visible before you let go.
 *
 * The same list can also be rearranged without a pointer at all: with the
 * grip focused, the arrow keys move the item one place at a time and the
 * move is announced. A front desk that arranges the table on a desktop
 * and checks it on a phone gets the same result either way.
 *
 * The motion is a FLIP: the items that change place glide there instead of
 * teleporting. It is the only motion on the page and it happens only
 * because the operator asked for it.
 *
 * Four details make the press-and-hold feel solid:
 *
 *   - the drag is followed on the WINDOW, not on the grip. The pointer is
 *     free to leave the grip — and often does, because the grip is a
 *     small target — without the drag dying halfway.
 *   - the list the drag reads is the list as it is NOW. A drag that has
 *     already swapped two items keeps swapping against the new order
 *     instead of the one it started with.
 *   - the held item counts when we ask "what is the pointer closest to?".
 *     Leave it out and the list ping-pongs: the held item swaps with its
 *     neighbour, the neighbour takes the held item's old place, and the
 *     two trade back and forth for as long as the pointer stays still.
 *   - the drag reads where the rows BELONG, not where they are painted.
 *     A row that is gliding to its new place is painted in the wrong
 *     spot, and a drag that reads the wrong spot fights itself.
 */

const DRAG_THRESHOLD = 4;

/** Put a row back on its mark without moving it on screen. */
const clearOffset = (part) => {
  part.style.transition = 'none';
  if (part.style.translate) part.style.translate = 'none';
};

/** Let the row go from its mark to where it belongs. */
const releaseOffset = (part) => {
  part.style.transition = '';
  if (part.style.translate) part.style.translate = '0px 0px';
};

export default function useOrderDrag({ ids, onReorder, disabled = false, animate = true, nameOf = (id) => id }) {
  // `dragId` is the item under the pointer (pressed, maybe not moving yet);
  // `isMoving` says whether the drag has actually started.
  const [dragId, setDragId] = useState(null);
  const [isMoving, setIsMoving] = useState(false);
  const [liveMessage, setLiveMessage] = useState('');

  const nodes = useRef(new Map());
  const refCache = useRef(new Map());
  const dragRef = useRef(null);
  const beforeRef = useRef(null);
  const marksRef = useRef(new Map());
  const marksFreshRef = useRef(false);
  const [flipTick, setFlipTick] = useState(0);

  // The values a drag needs, copied after every render. A drag that is
  // already running reads them through this ref, so it always works with
  // the newest list and the newest callback.
  const live = useRef({ ids, onReorder, nameOf, animate });
  useLayoutEffect(() => {
    live.current = { ids, onReorder, nameOf, animate };
  });

  /** A stable ref callback per id, so React never detaches the node. */
  const register = useCallback((id) => {
    if (!refCache.current.has(id)) {
      refCache.current.set(id, (node) => {
        if (node) nodes.current.set(id, node);
        else nodes.current.delete(id);
      });
    }
    return refCache.current.get(id);
  }, []);

  /**
   * Every element that belongs to the same line as the item: the name
   * plate of a row, the cells of that row, the stays sitting on it. They
   * travel as one — a row whose name glides away from its cells is not a
   * row moving, it is a glitch.
   */
  const rowParts = useCallback((node) => {
    if (!node) return [];
    const key = node.getAttribute('data-ord-part');
    if (!key) return [node];
    const parts = [node];
    let sib = node.nextElementSibling;
    while (sib && sib.getAttribute('data-ord-part') === key) {
      parts.push(sib);
      sib = sib.nextElementSibling;
    }
    return parts;
  }, []);

  const allParts = useCallback(() => {
    const out = [];
    nodes.current.forEach((node) => { rowParts(node).forEach((part) => out.push(part)); });
    return out;
  }, [rowParts]);

  /** One measure of the list. The browser lays the page out once. */
  const measure = useCallback(() => {
    const rects = new Map();
    nodes.current.forEach((node, id) => {
      if (node && node.isConnected) rects.set(id, node.getBoundingClientRect());
    });
    return rects;
  }, []);

  /**
   * Where the rows belong — not where they are painted. The marks are
   * kept until something moves them, so a drag never forces the page to
   * lay itself out again for every pointer event.
   */
  const marks = useCallback(() => {
    if (marksFreshRef.current) return marksRef.current;
    const parts = allParts();
    parts.forEach(clearOffset);
    const rects = measure();
    parts.forEach(releaseOffset);
    marksRef.current = rects;
    marksFreshRef.current = true;
    return rects;
  }, [allParts, measure]);

  /**
   * The item the pointer is closest to — the held one included. Leaving
   * the held one out is what makes a drag ping-pong between two rows for
   * as long as the pointer stays where it is.
   */
  const closest = useCallback((rects, x, y) => {
    let best = null;
    let bestDistance = Infinity;
    rects.forEach((rect, id) => {
      if (!rect.width || !rect.height) return;
      const cx = rect.left + rect.width / 2;
      const cy = rect.top + rect.height / 2;
      const distance = (cx - x) ** 2 + (cy - y) ** 2;
      if (distance < bestDistance) {
        bestDistance = distance;
        best = id;
      }
    });
    return best;
  }, []);

  const applyMove = useCallback((from, to) => {
    const { animate: doAnimate, onReorder: reorder } = live.current;
    beforeRef.current = doAnimate ? measure() : null;
    reorder(from, to);
    setFlipTick((t) => t + 1);
  }, [measure]);

  // FLIP: the rows that moved are put back where they were and released
  // towards their new place.
  useLayoutEffect(() => {
    const before = beforeRef.current;
    beforeRef.current = null;
    if (!before && !dragRef.current) return;

    // Put every row back on its mark. The browser has not painted yet, so
    // this is invisible — but it lets us measure where the rows BELONG.
    const parts = allParts();
    parts.forEach(clearOffset);
    const after = measure();
    marksRef.current = after;
    marksFreshRef.current = true;

    if (!before) {
      parts.forEach(releaseOffset);
      return;
    }
    const reduce = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
    if (reduce) {
      parts.forEach(releaseOffset);
      return;
    }

    const held = dragRef.current?.id;
    const moved = [];
    before.forEach((prev, id) => {
      if (id === held) return;
      const now = after.get(id);
      if (!now) return;
      const dx = prev.left - now.left;
      const dy = prev.top - now.top;
      if (!dx && !dy) return;
      moved.push({ id, dx, dy });
    });
    if (!moved.length) {
      parts.forEach(releaseOffset);
      return;
    }

    moved.forEach(({ id, dx, dy }) => {
      const node = nodes.current.get(id);
      if (!node) return;
      rowParts(node).forEach((part) => { part.style.translate = `${dx}px ${dy}px`; });
    });
    const first = nodes.current.get(moved[0].id);
    if (first) first.getBoundingClientRect();
    parts.forEach(releaseOffset);
  }, [flipTick, allParts, measure, rowParts]);

  // The pointer is followed on the window, so the drag survives the
  // pointer leaving the (very small) grip it started on.
  useEffect(() => {
    const onMove = (event) => {
      const drag = dragRef.current;
      if (!drag || event.pointerId !== drag.pointerId) return;
      if (!drag.moved) {
        const distance = Math.hypot(event.clientX - drag.startX, event.clientY - drag.startY);
        if (distance < DRAG_THRESHOLD) return;
        drag.moved = true;
        setIsMoving(true);
      }
      // The move happens right here, not in a later frame: the browser
      // already hands over one pointermove per frame, and a drag that
      // waits for a frame it may never get feels broken.
      const over = closest(marks(), event.clientX, event.clientY);
      if (!over || over === drag.id) return;
      const list = live.current.ids;
      const from = list.indexOf(drag.id);
      const to = list.indexOf(over);
      if (from === -1 || to === -1 || from === to) return;
      applyMove(from, to);
    };

    const onUp = () => {
      if (!dragRef.current) return;
      document.body.style.userSelect = '';
      dragRef.current = null;
      setDragId(null);
      setIsMoving(false);
    };

    window.addEventListener('pointermove', onMove, { passive: false });
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onUp);
    window.addEventListener('blur', onUp);
    return () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onUp);
      window.removeEventListener('blur', onUp);
    };
  }, [applyMove, closest, marks]);

  // A scroll or a resize moves the rows under the pointer: the marks
  // have to be taken again before the next move is read.
  useEffect(() => {
    const stale = () => { marksFreshRef.current = false; };
    window.addEventListener('scroll', stale, { capture: true, passive: true });
    window.addEventListener('resize', stale);
    return () => {
      window.removeEventListener('scroll', stale, { capture: true });
      window.removeEventListener('resize', stale);
    };
  }, []);

  const handlePointerDown = useCallback((id) => (event) => {
    if (disabled) return;
    if (event.button !== undefined && event.button !== 0) return;
    const node = nodes.current.get(id);
    if (!node) return;
    event.preventDefault();
    event.stopPropagation();
    try { event.currentTarget.focus({ preventScroll: true }); } catch { /* not focusable */ }
    dragRef.current = {
      id,
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      moved: false,
    };
    document.body.style.userSelect = 'none';
    marksFreshRef.current = false;
    setDragId(id);
  }, [disabled]);

  const handleKeyDown = useCallback((id) => (event) => {
    if (disabled) return;
    const list = live.current.ids;
    const from = list.indexOf(id);
    if (from === -1) return;

    let to = null;
    if (event.key === 'ArrowUp' || event.key === 'ArrowLeft') to = from - 1;
    else if (event.key === 'ArrowDown' || event.key === 'ArrowRight') to = from + 1;
    else if (event.key === 'Home') to = 0;
    else if (event.key === 'End') to = list.length - 1;
    if (to === null) return;
    event.preventDefault();
    if (to < 0 || to >= list.length) return;

    applyMove(from, to);
    setLiveMessage(`تم نقل ${live.current.nameOf(id)} إلى الموضع ${to + 1} من ${list.length}`);
  }, [applyMove, disabled]);

  const gripProps = useCallback((id) => ({
    onPointerDown: handlePointerDown(id),
    onKeyDown: handleKeyDown(id),
  }), [handleKeyDown, handlePointerDown]);

  return { dragId, isMoving, liveMessage, register, gripProps };
}
