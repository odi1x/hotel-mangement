import { useCallback, useLayoutEffect, useRef, useState } from 'react';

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
 */

const DRAG_THRESHOLD = 4;

export default function useOrderDrag({ ids, onReorder, disabled = false, animate = true, nameOf = (id) => id }) {
  const [dragId, setDragId] = useState(null);
  const [liveMessage, setLiveMessage] = useState('');

  const nodes = useRef(new Map());
  const refCache = useRef(new Map());
  const dragRef = useRef(null);
  const flipRef = useRef(null);
  const [flipTick, setFlipTick] = useState(0);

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
    if (from === to || from < 0 || to < 0) return;
    flipRef.current = animate ? captureRects() : null;
    onReorder(from, to);
    if (animate) setFlipTick((t) => t + 1);
  }, [animate, captureRects, onReorder]);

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
      requestAnimationFrame(() => {
        node.style.transition = '';
        node.style.setProperty('--flip-x', '0px');
        node.style.setProperty('--flip-y', '0px');
      });
    });
  }, [flipTick]);

  const endDrag = useCallback(() => {
    dragRef.current = null;
    setDragId(null);
    document.body.style.userSelect = '';
  }, []);

  const handlePointerDown = useCallback((id) => (event) => {
    if (disabled) return;
    if (event.button !== undefined && event.button !== 0) return;
    const node = nodes.current.get(id);
    if (!node) return;
    event.preventDefault();
    event.stopPropagation();
    try { event.currentTarget.setPointerCapture(event.pointerId); } catch { /* not capturable */ }
    dragRef.current = {
      id,
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      moved: false,
    };
  }, [disabled]);

  const handlePointerMove = useCallback((id) => (event) => {
    const drag = dragRef.current;
    if (!drag || drag.id !== id || drag.pointerId !== event.pointerId) return;

    if (!drag.moved) {
      const distance = Math.hypot(event.clientX - drag.startX, event.clientY - drag.startY);
      if (distance < DRAG_THRESHOLD) return;
      drag.moved = true;
      document.body.style.userSelect = 'none';
      setDragId(id);
    }

    const over = nearestId(event.clientX, event.clientY, id);
    if (!over) return;
    const from = ids.indexOf(id);
    const to = ids.indexOf(over);
    if (from === -1 || to === -1 || from === to) return;
    applyMove(from, to);
  }, [applyMove, ids, nearestId]);

  const handlePointerUp = useCallback((id) => (event) => {
    const drag = dragRef.current;
    if (!drag || drag.id !== id) return;
    try { event.currentTarget.releasePointerCapture(event.pointerId); } catch { /* already gone */ }
    endDrag();
  }, [endDrag]);

  const handleKeyDown = useCallback((id) => (event) => {
    if (disabled) return;
    const from = ids.indexOf(id);
    if (from === -1) return;

    let to = null;
    if (event.key === 'ArrowUp' || event.key === 'ArrowLeft') to = from - 1;
    else if (event.key === 'ArrowDown' || event.key === 'ArrowRight') to = from + 1;
    else if (event.key === 'Home') to = 0;
    else if (event.key === 'End') to = ids.length - 1;
    if (to === null) return;
    event.preventDefault();
    if (to < 0 || to >= ids.length) return;

    applyMove(from, to);
    setLiveMessage(`تم نقل ${nameOf(id)} إلى الموضع ${to + 1} من ${ids.length}`);
  }, [applyMove, disabled, ids, nameOf]);

  const gripProps = useCallback((id) => ({
    onPointerDown: handlePointerDown(id),
    onPointerMove: handlePointerMove(id),
    onPointerUp: handlePointerUp(id),
    onPointerCancel: handlePointerUp(id),
    onKeyDown: handleKeyDown(id),
  }), [handleKeyDown, handlePointerDown, handlePointerMove, handlePointerUp]);

  return { dragId, liveMessage, register, gripProps };
}
