// Intent pre-warm (openspec: copilot-wake-latency 3.1).
//
// A cold cell takes 12–50s to accept its first prompt. The dock/chat must be
// able to say "start waking this user's workspace NOW" while the human is
// still reading, so the wake overlaps their reading time instead of burning
// their first message.
//
// Contract:
//   * anonymous request → 204 (nothing to warm, nothing leaked);
//   * signed-in request → 202 immediately; the ensure() runs in the background;
//   * the same email within `dedupeMs` → 202 "deduped" and NO second ensure
//     (every page load / focus fire must not stampede the spawner);
//   * an ensure failure is logged and swallowed — warming is best-effort by
//     definition and must never surface as an error to the page.
//
// Extracted from gateway/index.js so the semantics are unit-testable without
// booting the whole gateway.

export function createWarmHandler({
  resolveUser,
  ensure,
  now = () => Date.now(),
  dedupeMs = 30_000,
  maxEntries = 10_000,
  log = (line) => console.log(line),
}) {
  const last = new Map();

  const prune = (t) => {
    if (last.size <= maxEntries) return;
    for (const [email, at] of last) {
      if (t - at > dedupeMs) last.delete(email);
    }
    // Still too big (all fresh): drop oldest insertions — Map keeps order.
    while (last.size > maxEntries) {
      const first = last.keys().next();
      if (first.done) break;
      last.delete(first.value);
    }
  };

  return function warm(req, res) {
    const user = resolveUser?.(req);
    if (!user?.email) {
      res.status(204).end();
      return;
    }
    const t = now();
    const prev = last.get(user.email);
    if (prev !== undefined && t - prev < dedupeMs) {
      res.status(202).json({ warm: "deduped" });
      return;
    }
    last.set(user.email, t);
    prune(t);
    Promise.resolve()
      .then(() => ensure(user))
      .catch((err) => log(`[warm] ${user.email}: ${err?.message || err}`));
    res.status(202).json({ warm: "started" });
  };
}
