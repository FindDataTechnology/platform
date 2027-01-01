// 多智能体同屏网格的纯投影（openspec: facet-multi-agent-surface 1.1）。
//
// 输入 = 会话 lane 行（每段会话一行：谁在跑、哪个 harness、哪张卡）+ 按 sessionId
// 索引的 ACP 事件流（dsh session.v4.jsonl 那套 {type,seq,time,data} 形状，由
// conversation-model.ts 已经吃过的同一份事件解析成块）。输出 = 网格卡。没有
// React、没有 fetch：node --test 即可判定；服务端仍是唯一裁判，本文件只投影，
// 不重算任何状态。
//
// 卡的边界（spec Requirement 第一段的后半）：
//   · 终态会话不成卡（done/failed/cancelled/ended/closed/settled，或 alive === false）。
//   · 卡与 task 是多对一：escalation / rework 让同一 task 产生多段会话，每段各自成卡，
//     **不静默合并**——「同一 task 的会话接力时间线」是另一层（1.3 session-timeline）。
//   · 没有会话身份的行不成卡：卡点开要进全屏单会话面，没有 sessionId 就没有去处。
//   · 未知状态照常成卡（可见性优先于沉默），只有明确的终态才排除。

import {
  sessionEventsToBlocks,
  type ConversationBlock,
  type SessionEventLike,
} from "./conversation-model.ts";

/** 一段会话的 lane 行。字段来源：session 身份来自 task.session 事件的 detail
 *  （facetSessionId / acpSessionId / flotillaSessionId）；agent/harness/role 来
 *  自运行面（task_claims.agent/role、角色偏好解析结果）；alive/status 跟随服务端。 */
export interface AgentSessionLane {
  /** 会话身份：卡的 key，也是进全屏单会话面的入口。 */
  sessionId: string;
  taskId?: string | null;
  changeId?: string | null;
  agent?: string | null;
  harness?: string | null;
  role?: string | null;
  status?: string | null;
  /** /api/tide/lanes 的存活位：显式 false 即不活（不看 status）。 */
  alive?: boolean | null;
  startedAt?: number | string | null;
}

/** 一张网格卡——`sessionsToAgentCards` 的输出，视图只负责画。 */
export interface AgentCard {
  sessionId: string;
  taskId: string | null;
  changeId: string | null;
  agent: string | null;
  harness: string | null;
  role: string | null;
  /** 当前在跑的工具名；没有在飞的工具（或最后一次调用已结算）为 null。 */
  currentTool: string | null;
  /** 会话已跑时长；起跑时间未知为 null（不拿 0 冒充「刚起」）。 */
  elapsedMs: number | null;
  /** 最近一行输出（助手文本优先，其次工具结果/名字/错误）；没有输出为 null。 */
  lastLine: string | null;
}

/** 会话终态：这些状态下的会话不再占网格一格。 */
export const TERMINAL_SESSION_STATUSES: readonly string[] = Object.freeze([
  "done",
  "failed",
  "cancelled",
  "ended",
  "closed",
  "settled",
]);

const TERMINAL = new Set<string>(TERMINAL_SESSION_STATUSES.map((s) => s.toLowerCase()));

/** 终态判定：trim + 大小写不敏感（服务端 status 可能带空白或首字母大写，
 *  「明确的终态」按语义认，不按拼写）。 */
export function isTerminalSessionStatus(status: unknown): boolean {
  return TERMINAL.has(String(status ?? "").trim().toLowerCase());
}

const LINE_MAX = 120;

/** 一行化：折掉换行与连续空白，截断到 LINE_MAX。 */
function oneLine(text: string): string {
  const flat = text.replace(/\s+/g, " ").trim();
  return flat.length <= LINE_MAX ? flat : `${flat.slice(0, LINE_MAX - 1)}…`;
}

/** Epoch ms from an epoch number or an ISO timestamp; null when unreadable
 *  （与 human-board-model 的 epochOf 同一规则：读不出来就是 null，不猜）。 */
function epochOf(value: unknown): number | null {
  if (typeof value === "number") return Number.isFinite(value) && value > 0 ? value : null;
  if (typeof value === "string" && value.trim()) {
    const n = Number(value);
    if (Number.isFinite(n)) return n > 0 ? n : null;
    const t = Date.parse(value);
    return Number.isFinite(t) ? t : null;
  }
  return null;
}

/** 当前工具 = 最新一条 toolTrail 仍处于 running（tool/call 已见、tool/result 未到）。 */
function currentToolOf(blocks: readonly ConversationBlock[]): string | null {
  for (let i = blocks.length - 1; i >= 0; i--) {
    const block = blocks[i]!;
    if (block.kind === "toolTrail") return block.status === "running" ? block.name : null;
  }
  return null;
}

/** 最近一行输出：最新的**助手**文本优先（用户自己的提示不是输出），否则最新的
 *  工具结果/工具名/错误。 */
function lastLineOf(blocks: readonly ConversationBlock[]): string | null {
  let fallback: string | null = null;
  for (let i = blocks.length - 1; i >= 0; i--) {
    const block = blocks[i]!;
    if (block.kind === "text" && block.role === "assistant" && block.text.trim()) return oneLine(block.text);
    if (fallback == null && block.kind === "toolTrail") {
      fallback = oneLine(block.resultSummary ?? block.name);
    }
    if (fallback == null && block.kind === "error") fallback = oneLine(block.message);
  }
  return fallback;
}

/**
 * Project session lanes + their ACP event streams into grid cards.
 * 纯函数：同输入同输出（`now` 显式注入，测试不碰时钟）。卡序 = 输入序（服务端
 * 排好的顺序即视图顺序，这里不重排）。
 */
export function sessionsToAgentCards(
  lanes: readonly AgentSessionLane[] | null | undefined,
  sessionEvents: Record<string, readonly SessionEventLike[]> = {},
  { now = Date.now() }: { now?: number } = {},
): AgentCard[] {
  const cards: AgentCard[] = [];
  for (const lane of Array.isArray(lanes) ? lanes : []) {
    const sessionId = typeof lane?.sessionId === "string" ? lane.sessionId.trim() : "";
    // 没有会话身份不成卡：全屏单会话面没有入口，不编一个 id 出来。
    if (!sessionId) continue;
    if (lane.alive === false) continue;
    if (isTerminalSessionStatus(lane.status)) continue;

    const events = Array.isArray(sessionEvents?.[sessionId]) ? sessionEvents[sessionId] : [];
    const blocks = sessionEventsToBlocks(events);
    // 起跑时间：lane 说的时间优先；没有就用会话事件流里第一条带 time 的事件。
    const firstEventTime = events.find(
      (e) => typeof e?.time === "number" && Number.isFinite(e.time),
    )?.time;
    const startedAt = epochOf(lane.startedAt) ?? (firstEventTime ?? null);

    cards.push({
      sessionId,
      taskId: lane.taskId ?? null,
      changeId: lane.changeId ?? null,
      agent: lane.agent ?? null,
      harness: lane.harness ?? null,
      role: lane.role ?? null,
      currentTool: currentToolOf(blocks),
      elapsedMs: startedAt == null ? null : Math.max(0, now - startedAt),
      lastLine: lastLineOf(blocks),
    });
  }
  return cards;
}
