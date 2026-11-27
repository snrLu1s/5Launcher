import { useEffect } from "react";

/** Where the last press happened: dialogs grow out of it like a droplet. */
export const lastPress = { x: window.innerWidth / 2, y: window.innerHeight / 2 };

/**
 * Feeds the cursor position to CSS (`--px`, `--py`). Glass surfaces paint their highlight with a
 * fixed-attachment gradient at that point, so the light glides across every pane under the cursor
 * without any per-element work. One write per frame at most.
 */
export function usePointerLight() {
  useEffect(() => {
    const root = document.documentElement.style;
    let frame = 0;
    let x = -999;
    let y = -999;
    const flush = () => {
      frame = 0;
      root.setProperty("--px", `${x}px`);
      root.setProperty("--py", `${y}px`);
    };
    const move = (event: PointerEvent) => {
      x = event.clientX;
      y = event.clientY;
      if (!frame) frame = requestAnimationFrame(flush);
    };
    const press = (event: PointerEvent) => {
      lastPress.x = event.clientX;
      lastPress.y = event.clientY;
    };
    const leave = () => {
      x = -999;
      y = -999;
      if (!frame) frame = requestAnimationFrame(flush);
    };
    window.addEventListener("pointermove", move, { passive: true });
    window.addEventListener("pointerdown", press, { capture: true, passive: true });
    document.addEventListener("pointerleave", leave);
    return () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerdown", press, { capture: true });
      document.removeEventListener("pointerleave", leave);
      cancelAnimationFrame(frame);
    };
  }, []);
}
