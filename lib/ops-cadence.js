// ── 上报节奏的自检（openspec: establish-tide-ops-capability, us-fleet-ingest-native-per-os）──
//
// 为什么需要它：陈旧阈值（staleAfterMs）是平台侧的判据，节点侧的定时器周期是部署时随手定的。
// 两者没对齐时，机器明明活着却周期性地被判 silent，账本里还会长出成串 heartbeat.gap ——
// 假告警比没有告警更糟：它会训练人不看告警。2027-01-02 接云端 Linux 时就踩了这一脚
// （systemd timer 300s vs staleAfter 180s），所以把约束做成可机测的纯函数，而不是写在 runbook 里。

export const DEFAULT_STALE_AFTER_MS = 180000;

/**
 * 判一次「节点侧定时器周期」是否配得上「平台侧陈旧阈值」。
 *
 * @param {{intervalSec?: number|string|null, staleAfterMs?: number|string|null}} input
 * @returns {{ok: boolean, level: "ok"|"warn"|"error", intervalSec: number|null,
 *            staleAfterMs: number, maxHealthyIntervalSec: number, message: string}}
 */
export function cadenceAdvisory({ intervalSec = null, staleAfterMs = DEFAULT_STALE_AFTER_MS } = {}) {
  const stale = Number(staleAfterMs);
  const staleOk = Number.isFinite(stale) && stale > 0;
  const effectiveStale = staleOk ? stale : DEFAULT_STALE_AFTER_MS;
  // 健康线：周期不超过陈旧阈值的一半。这样最坏情况（两次上报之间正好卡满一个周期）也还有
  // 一整轮余量，网络抖动或一次慢轮询不至于把机器判成离线。
  const maxHealthyIntervalSec = Math.floor(effectiveStale / 1000 / 2);

  const raw = intervalSec === null || intervalSec === undefined || intervalSec === "" ? null : Number(intervalSec);
  if (raw === null || !Number.isFinite(raw) || raw <= 0) {
    return {
      ok: false,
      level: "warn",
      intervalSec: null,
      staleAfterMs: effectiveStale,
      maxHealthyIntervalSec,
      message: `没有声明上报周期（OPS_INTERVAL_SEC）：无法确认它会稳定落在线；建议设为 ${maxHealthyIntervalSec}s 以内`,
    };
  }
  if (raw * 1000 >= effectiveStale) {
    return {
      ok: false,
      level: "error",
      intervalSec: raw,
      staleAfterMs: effectiveStale,
      maxHealthyIntervalSec,
      message: `上报周期 ${raw}s 不短于陈旧阈值 ${effectiveStale / 1000}s：两轮上报之间机器会先被判离线，账本会持续长出 heartbeat.gap`,
    };
  }
  if (raw > maxHealthyIntervalSec) {
    return {
      ok: false,
      level: "warn",
      intervalSec: raw,
      staleAfterMs: effectiveStale,
      maxHealthyIntervalSec,
      message: `上报周期 ${raw}s 超过阈值的一半（${maxHealthyIntervalSec}s）：能上线但没有余量，一次慢轮询或抖动就可能判 silent`,
    };
  }
  return {
    ok: true,
    level: "ok",
    intervalSec: raw,
    staleAfterMs: effectiveStale,
    maxHealthyIntervalSec,
    message: `上报周期 ${raw}s ≤ 阈值一半（${maxHealthyIntervalSec}s）`,
  };
}
