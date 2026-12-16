import { GripVertical } from 'lucide-react';

/**
 * The grip that lets the desk put the table in its own order.
 *
 * It is a real button: it can be reached with a keyboard, and the arrow
 * keys move the item it belongs to. The label says what it does, because
 * an icon on its own does not.
 *
 * While the grip is held, the tooltip is taken away — a native tooltip
 * that pops up under a held pointer is the one thing that makes a
 * press-and-hold feel broken.
 */
export default function OrderGrip({ label, dragProps, active = false, className = '' }) {
  return (
    <button
      type="button"
      className={`ord-grip ${className}`}
      aria-label={label}
      title={active ? undefined : label}
      data-active={active ? 'true' : 'false'}
      {...dragProps}
    >
      <GripVertical size={14} aria-hidden="true" />
    </button>
  );
}
