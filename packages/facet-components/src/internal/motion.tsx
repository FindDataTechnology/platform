/**
 * Animation without a stylesheet.
 *
 * `styles.css` may only declare custom properties (package spec: "no component
 * styles"), so the handful of keyframes the components need are injected once
 * from JavaScript. Only `@keyframes` rules live here — no selectors, no look.
 * Every animation degrades to "instant" when the host sets
 * `--fc-motion-duration: 0ms` or the user asks for reduced motion.
 */

import { useIsoLayoutEffect } from "./dom";

const KEYFRAMES = `
@keyframes fc-shimmer {
  from { background-position: 200% 0; }
  to { background-position: -200% 0; }
}
@keyframes fc-fade-in {
  from { opacity: 0; }
  to { opacity: 1; }
}
@keyframes fc-slide-up {
  from { opacity: 0.4; transform: translateY(100%); }
  to { opacity: 1; transform: translateY(0); }
}
@keyframes fc-spin {
  to { transform: rotate(360deg); }
}
@keyframes fc-scale-in {
  from { opacity: 0; transform: scale(0.97); }
  to { opacity: 1; transform: scale(1); }
}
@keyframes fc-dialog-in {
  from { opacity: 0; transform: translate(-50%, -50%) scale(0.97); }
  to { opacity: 1; transform: translate(-50%, -50%) scale(1); }
}
`;

const STYLE_ID = "fc-keyframes";
let injected = false;

function inject(): void {
  if (injected || typeof document === "undefined") return;
  injected = true;
  if (document.getElementById(STYLE_ID)) return;
  const style = document.createElement("style");
  style.id = STYLE_ID;
  style.textContent = KEYFRAMES;
  document.head.appendChild(style);
}

/** Mount once per app (components that animate already render it). */
export function MotionStyles(): null {
  useIsoLayoutEffect(() => {
    inject();
  }, []);
  return null;
}

/** `animation` shorthand honouring the host's motion duration variable. */
export function keyframe(name: string, extra?: string): string {
  return `fc-${name} var(--fc-motion-duration, 150ms) var(--fc-motion-ease, ease)${extra ? ` ${extra}` : ""}`;
}

/**
 * Centred dialog/sheet entrance. `fc-scale-in` animates `transform` only, so
 * pairing it with a static `translate(-50%, -50%)` would drop the centring for
 * the duration of the run (the animation's value wins). `fc-dialog-in` carries
 * the translate inside its own keyframes, so the panel stays centred while it
 * scales. Use `keyframe("dialog-in")` for any popup whose centring lives in
 * `transform`.
 */
