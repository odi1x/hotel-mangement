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
 * Two details make the press-and-hold feel solid:
 *
 *   - the drag is followed on the WINDOW, not on the grip. The pointer is
 *     free to leave the grip — and often does, because the grip is a
 *     small target — without the drag dying halfway.
 *   - the list the drag reads is the list as it is NOW. A drag that has
 *     already swapped two items keeps swapping against the new order
 *     instead of the one it started with.
 */

const DRAG_THRESHOLD = 4;

export default function useOrderDrag({ ids, onReorder, disabled = false, animate = true, nameOf = (id) => id }) {
  // `dragId` is the item under the pointer (pressed, maybe not moving yet);
  // `isMoving` says whether the drag has actually started.
  const [dragId, setDragId] = useState(null);
  const [isMoving, setIsMoving] = useState(false);
  const [liveMessage, setLiveMessage] = useState('');

  const nodes = useRef(new Map());
  const refCache = useRef(new Map());
  const dragRef = useRef(null);
  const flipRef = useRef(null);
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

  const captureRects = useCallback(() => {
    const map = new Map();
    nodes.current.forEach((node, id) => {
      if (node && node.isConnected) map.set(id, node.getBoundingClientRect());
    });
    return map;
  }, []);

  const nearestId = useCallback((x, y, excludeId) => {
    let best = null;
    let bestDistance = Infinity;
    nodes.current.forEach((node, id) => {
      if (id === excludeId || !node || !node.isConnected) return;
      const rect = node.getBoundingClientRect();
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
    flipRef.current = doAnimate ? captureRects() : null;
    reorder(from, to);
    if (doAnimate) setFlipTick((t) => t + 1);
  }, [captureRects]);

  // FLIP: the items that moved are put back where they were and released
  // towards their new place.
  useLayoutEffect(() => {
    const before = flipRef.current;
    if (!before) return;
    flipRef.current = null;

    const reduce = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
    if (reduce) return;

    before.forEach((prev, id) => {
      const node = nodes.current.get(id);
      if (!node || id === dragRef.current?.id) return;
      const now = node.getBoundingClientRect();
      const dx = prev.left - now.left;
      const dy = prev.top - now.top;
      if (!dx && !dy) return;
      node.style.transition = 'none';
      node.style.setProperty('--flip-x', `${dx}px`);
      node.style.setProperty('--flip-y', `${dy}px`);
      node.getBoundingClientRect();
      node.style.transition = '';
      node.style.setProperty('--flip-x', '0px');
      node.style.setProperty('--flip-y', '0px');
    });
  }, [flipTick]);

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
      const over = nearestId(event.clientX, event.clientY, drag.id);
      if (!over) return;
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
  }, [applyMove, nearestId]);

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
