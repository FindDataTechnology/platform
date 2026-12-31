// 同一答案冷却：同一个答案刚讲完，不要立刻再讲一遍。
//
// 为什么需要（2026-12-31 真会议实测）：远端语音被 VAD 切成多段（同一句话 1.7 秒重复播 3 遍 → 4 段），
// 每段都独立走 answer() 命中同一个 id；没有冷却时 24 秒的回答被连讲 4 遍（约 100 秒），
// 会后聊天也被刷屏。冷却按 answer id 判：冷却期内同一个 id 只答应一次；没有 id 的 fallback
// 永远放行（没核实过的回答本来就是逐条记待补的，不该被吞）。
export function createAnswerGuard({ cooldownMs = 90_000, now = () => Date.now() } = {}) {
  let lastId = null;
  let lastAt = 0;
  let skipped = 0;
  return {
    /** r 是 intro-corpus answer() 的返回值。true = 这次可以回答。 */
    allow(r) {
      if (!r || !r.id) return true;
      const t = now();
      if (r.id === lastId && t - lastAt < cooldownMs) { skipped++; return false; }
      lastId = r.id; lastAt = t;
      return true;
    },
    stats() { return { lastId, lastAt, skipped }; },
  };
}
