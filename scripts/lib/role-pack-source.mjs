// 岗位包来源解析：默认 = facet 市场包（能力属 facet，tide 只是调用方）。
// facet 不可达（发布面 502/断网）且本机恰有 fleet-packs 检出时，回退本地目录
// 并返回 degraded 标记——调用方必须把降级大声打在日志/计划行里。没有本机检出
// 就保持市场引用（让回合在 facet 处显式失败，不静默换源）。
import { existsSync } from "node:fs";

export const FACET_BASE = () => (process.env.FACET_BASE || "https://facet.finddatatech.cloud").replace(/\/+$/, "");

export async function facetPackReachable(packId, { base = FACET_BASE(), timeoutMs = 3000, fetchImpl = fetch } = {}) {
  try {
    const r = await fetchImpl(`${base}/api/packs/${encodeURIComponent(packId)}`, {
      headers: { Accept: "application/json" },
      signal: AbortSignal.timeout(timeoutMs),
    });
    return r.ok;
  } catch {
    return false;
  }
}

/**
 * @returns {{packRef: string, degraded: boolean, reason: string|null}}
 *   degraded=true 表示用的是本机回退，必须告警；reason 给人读。
 */
export function pickRolePackSource({ remoteRef, reachable, localDir, exists = existsSync }) {
  if (reachable) return { packRef: remoteRef, degraded: false, reason: null };
  if (localDir && exists(localDir)) {
    return { packRef: localDir, degraded: true, reason: `facet 不可达——回退本机检出 ${localDir}（岗位能力真源仍是市场包 ${remoteRef}）` };
  }
  return { packRef: remoteRef, degraded: false, reason: null };
}
