import { useReducedMotion, useSpring, type MotionStyle, type SpringOptions } from "motion/react";
import { useRef, type PointerEvent as ReactPointerEvent, type MouseEvent as ReactMouseEvent } from "react";

/** Quick and a little bouncy: presses, toggles, indicators. */
export const SPRING: SpringOptions = { stiffness: 520, damping: 26, mass: 0.7 };
/** Softer, for panels that open: menus and dialogs. */
export const SPRING_PANEL = { type: "spring", stiffness: 380, damping: 30, mass: 0.9 } as const;
/** For an indicator flowing between tabs: it overshoots a touch, like liquid settling. */
export const SPRING_FLOW = { type: "spring", stiffness: 420, damping: 32, mass: 0.8 } as const;

/** Dragging further than this off the element and letting go does not count as a click. */
const CANCEL_DISTANCE = 24;

/**
 * Press-and-hold like iOS 26 glass: the element swells a little, stretches toward the pointer and
 * follows it, then springs back on release. Pointer capture keeps it following outside the bounds.
 */
export function useDroplet(strength = 1) {
  const reduce = useReducedMotion();
  const x = useSpring(0, SPRING);
  const y = useSpring(0, SPRING);
  const scaleX = useSpring(1, SPRING);
  const scaleY = useSpring(1, SPRING);
  const held = useRef<DOMRect | null>(null);
  const cancelled = useRef(false);

  const release = () => {
    held.current = null;
    x.set(0);
    y.set(0);
    scaleX.set(1);
    scaleY.set(1);
  };

  const follow = (event: ReactPointerEvent<HTMLElement>) => {
    const rect = held.current;
    if (!rect) return;
    const dx = event.clientX - (rect.left + rect.width / 2);
    const dy = event.clientY - (rect.top + rect.height / 2);
    const nx = Math.max(-1.6, Math.min(1.6, dx / (rect.width / 2)));
    const ny = Math.max(-1.6, Math.min(1.6, dy / (rect.height / 2)));
    // Stretch along the pull, thin out across it: volume roughly stays the same, like a drop.
    x.set(nx * 5 * strength);
    y.set(ny * 3 * strength);
    scaleX.set(1 + (0.06 + Math.abs(nx) * 0.05 - Math.abs(ny) * 0.02) * strength);
    scaleY.set(1 + (0.06 + Math.abs(ny) * 0.06 - Math.abs(nx) * 0.025) * strength);
    const outside =
      event.clientX < rect.left - CANCEL_DISTANCE ||
      event.clientX > rect.right + CANCEL_DISTANCE ||
      event.clientY < rect.top - CANCEL_DISTANCE ||
      event.clientY > rect.bottom + CANCEL_DISTANCE;
    cancelled.current = outside;
  };

  const handlers = {
    onPointerDown: (event: ReactPointerEvent<HTMLElement>) => {
      if (reduce || event.button !== 0 || event.currentTarget.hasAttribute("disabled")) return;
      held.current = event.currentTarget.getBoundingClientRect();
      cancelled.current = false;
      event.currentTarget.setPointerCapture(event.pointerId);
      follow(event);
    },
    onPointerMove: follow,
    onPointerUp: release,
    onPointerCancel: release,
    onLostPointerCapture: release,
    onClickCapture: (event: ReactMouseEvent<HTMLElement>) => {
      if (!cancelled.current) return;
      cancelled.current = false;
      event.preventDefault();
      event.stopPropagation();
    },
  };
  const style: MotionStyle = { x, y, scaleX, scaleY };
  return { style, handlers };
}
