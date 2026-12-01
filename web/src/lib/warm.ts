// Intent pre-warm (openspec: copilot-wake-latency 3.2).
//
// "I am about to talk" is a cheap, reliable signal: the page mounted, the dock
// opened, or the composer got focus. Warming there overlaps the 12–50s cell
// start with the human's reading time instead of spending their first message
// on it. Fire-and-forget by contract — never awaited, never surfaced as an
// error, deduped client-side (the gateway also dedupes per email).
const DEDUPE_MS = 30_000;
let lastAt = 0;

export function warmWorkspace(): void {
  const now = Date.now();
  if (now - lastAt < DEDUPE_MS) return;
  lastAt = now;
  try {
    void fetch("/api/warm", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: "{}",
      keepalive: true,
    }).catch(() => {});
  } catch {
    /* a warm that cannot be requested is not an error the user should see */
  }
}

/** Test seam: forget the client-side dedupe window. */
export function resetWarmDedupe(): void {
  lastAt = 0;
}
