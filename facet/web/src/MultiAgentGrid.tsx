// MultiAgentGrid — 多智能体同屏网格（openspec: facet-multi-agent-surface 1.2，A 层）。
//
// 每个活会话一张卡：谁在跑（agent/harness/角色）、哪张卡、当前工具、已跑时长、
// 最近一行；无活会话时出空态文案「没有在跑的会话」而不是空白。卡点击把整张卡
// 交给宿主，进全屏单会话面由宿主决定（本组件不做路由、不取数、不持有动作）。
//
// 投影全在 multi-agent-model.ts（1.1）：这里只画它给的 AgentCard，不重算状态、
// 不自己过滤终态——两层各有一条判据，重复一次就多一处漂移。
//
// 为什么没有 JSX：判据跑的是 `node --test`（不跑浏览器），node 内建的
// stripTypeScriptTypes 不转 JSX，本机也没有 esbuild。函数组件无 hooks、纯
// props → 元素树，测试可直接当纯函数调用（范式见 test/memory-dashboard.test.mjs）。
import { createElement, type ReactElement } from "react";
import {
  sessionsToAgentCards,
  type AgentCard,
  type AgentSessionLane,
} from "./multi-agent-model.ts";
import type { SessionEventLike } from "./conversation-model.ts";

/** 无活会话时的空态文案（spec: MUST 有空态文案，不空白）。 */
export const EMPTY_TEXT = "没有在跑的会话";

export interface MultiAgentGridProps {
  /** /api/tide/lanes 的活会话行（1.1 交付的路由）；null/undefined 等同空。 */
  lanes?: readonly AgentSessionLane[] | null;
  /** 按 sessionId 索引的 ACP 事件流；缺省 = 卡片只有 lane 上的字段。 */
  sessionEvents?: Record<string, readonly SessionEventLike[]>;
  /** 注入时钟（测试不碰 Date.now）。 */
  now?: number;
  /** 卡点击：整张卡交给宿主（进全屏单会话面 / 动作，都由宿主决定）。 */
  onOpenSession?: (card: AgentCard) => void;
}

const GRID_CLASS = "grid gap-3 sm:grid-cols-2 lg:grid-cols-3";
const CARD_CLASS =
  "flex flex-col gap-1 rounded-lg border border-border bg-card p-3 text-left hover:border-foreground/40";
const FIELD_CLASS = "text-xs text-muted-foreground";
const LINE_CLASS = "truncate text-sm text-foreground";

/** 一个字段格；未知值是「—」而不是编造。data-field 是判据与宿主共用的锚。 */
function field(name: string, value: string | number | null, className: string): ReactElement {
  return createElement(
    "span",
    { key: name, "data-field": name, className },
    value == null ? "—" : value,
  );
}

function cardOf(card: AgentCard, onOpenSession?: (card: AgentCard) => void): ReactElement {
  // 时长口径与 HumanBoardView 的 elapsed 一致：整秒。
  const elapsed = card.elapsedMs == null ? null : `${Math.round(card.elapsedMs / 1000)}s`;
  return createElement(
    "button",
    {
      key: card.sessionId,
      type: "button",
      "data-testid": "facet-multi-agent-card",
      "data-session-id": card.sessionId,
      className: CARD_CLASS,
      onClick: () => onOpenSession?.(card),
    },
    [
      field("agent", card.agent, LINE_CLASS),
      field("harness", card.harness, FIELD_CLASS),
      field("role", card.role, FIELD_CLASS),
      field("taskId", card.taskId, FIELD_CLASS),
      field("currentTool", card.currentTool, FIELD_CLASS),
      field("elapsed", elapsed, FIELD_CLASS),
      field("lastLine", card.lastLine, LINE_CLASS),
    ],
  );
}

export function MultiAgentGrid(props: MultiAgentGridProps): ReactElement {
  const cards = sessionsToAgentCards(props.lanes, props.sessionEvents ?? {}, { now: props.now });
  return createElement(
    "section",
    { "data-testid": "facet-multi-agent-grid", className: GRID_CLASS },
    cards.length === 0
      ? createElement(
          "p",
          { "data-testid": "facet-multi-agent-empty", className: FIELD_CLASS },
          EMPTY_TEXT,
        )
      : cards.map((card) => cardOf(card, props.onOpenSession)),
  );
}
