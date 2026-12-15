// 会话接力时间线的纯投影（openspec: facet-multi-agent-surface 1.3）。
//
// 一张卡的多段会话（escalation / rework 让同一 task 换过 facetSessionId）在同一条
// 垂直时间线上按时间排列，段间标注「换人 / 回炉」。输入 = 台账 task_events 行
// （{id,taskId,attempt,kind,detail,at}，lib/wave-ledger.js 的形状），输出 =
// 有序条目。没有 React、没有 fetch：node --test 即可判定；服务端仍是唯一裁判，
// 本文件只投影，不重算任何状态。
//
// 段的边界：
//   · 会话身份取 detail 的 facet → flotilla → acp 三级回退（与 server/tide-dispatch
//     写 task.session detail 的优先序同一套）；三个都没有 → 不成段。
//   · 连续同 sessionId 的留痕合成一段；中间隔了标注再进场 → 新的一段。
//   · 标注只认两个既有事件：task.harness_escalated（换人）/ task.rework（回炉）。
//     不新造事件类型（spec: UI 不新造动作通道）。
//   · 混排按 at 升序；同 at 按 id 升序（台账自增 id 是同一毫秒里的先后）。

/** 换人标注文案（spec 原文：中间「换人」标注）。 */
export const ESCALATION_LABEL = "换人";

/** 回炉标注文案（spec 原文：rework 标注「回炉」）。 */
export const REWORK_LABEL = "回炉";

/** 标注来源 → 文案；不在表里的 kind 不产生标注。 */
const MARKER_LABELS: Record<string, string> = {
  "task.harness_escalated": ESCALATION_LABEL,
  "task.rework": REWORK_LABEL,
};

/** 台账事件行（listTaskEvents 的输出形状）。 */
export interface TaskEventRow {
  id?: number | string | null;
  taskId?: string | null;
  attempt?: number | null;
  kind?: string | null;
  detail?: Record<string, unknown> | null;
  at?: number | string | null;
}

/** 时间线上的一段会话。 */
export interface TimelineSegment {
  type: "segment";
  sessionId: string;
  attempt: number | null;
  at: number;
}

/** 段间的过渡标注（换人 / 回炉）。 */
export interface TimelineMarker {
  type: "marker";
  /** 台账事件 kind——视图据此选图标，文案只是默认值。 */
  event: string;
  label: string;
  attempt: number | null;
  at: number;
  /** 事件的 detail 原样带出（from/to、failing 等），视图不回头再读台账。 */
  detail: Record<string, unknown>;
}

export type TimelineEntry = TimelineSegment | TimelineMarker;

/** Epoch ms from an epoch number or an ISO timestamp; 不可读记 0（排最前，不丢）。 */
function epochOf(value: unknown): number {
  if (typeof value === "number") return Number.isFinite(value) && value > 0 ? value : 0;
  if (typeof value === "string" && value.trim()) {
    const n = Number(value);
    if (Number.isFinite(n)) return n > 0 ? n : 0;
    const t = Date.parse(value);
    return Number.isFinite(t) ? t : 0;
  }
  return 0;
}

/** 会话身份：facet → flotilla → acp；空串不算。 */
function sessionIdOf(detail: Record<string, unknown>): string | null {
  for (const key of ["facetSessionId", "flotillaSessionId", "acpSessionId"]) {
    const value = detail[key];
    if (typeof value === "string" && value.trim()) return value.trim();
  }
  return null;
}

/**
 * Project one task's task_events rows into a relay timeline.
 * 纯函数：同输入同输出。混排按 at 升序、同 at 按 id 升序。
 */
export function sessionTimelineOf(
  events: readonly TaskEventRow[] | null | undefined,
): TimelineEntry[] {
  const rows = (Array.isArray(events) ? events : [])
    .map((e) => ({
      row: e,
      at: epochOf(e?.at),
      id: Number(e?.id) || 0,
      kind: String(e?.kind ?? ""),
      detail: e?.detail && typeof e.detail === "object" ? e.detail : {},
    }))
    .sort((a, b) => (a.at - b.at) || (a.id - b.id));

  const entries: TimelineEntry[] = [];
  let lastSessionId: string | null = null;
  for (const { row, at, kind, detail } of rows) {
    const label = MARKER_LABELS[kind];
    if (label) {
      entries.push({
        type: "marker",
        event: kind,
        label,
        attempt: row.attempt ?? null,
        at,
        detail,
      });
      // 标注隔断连续性：再进同一会话也算新的一段（人换过/回过炉，段必须断）。
      lastSessionId = null;
      continue;
    }
    if (kind !== "task.session") continue;
    const sessionId = sessionIdOf(detail);
    if (!sessionId) continue;
    if (sessionId === lastSessionId) continue;
    entries.push({ type: "segment", sessionId, attempt: row.attempt ?? null, at });
    lastSessionId = sessionId;
  }
  return entries;
}
