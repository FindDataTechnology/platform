// 组件库自检面的纯投影（openspec: facet-multi-agent-surface 1.5）。
//
// 证据先于断言（superpowers verification-before-completion）：这条面只读埋点
// （1.4 的 {component, action, status, at} 形状）与组件清单 lanes，给出每个
// 组件的真实读数。清单里零事件的组件**显式列「未观测」**而不是从报告里消失——
// 没读数=没读者，不是「一切正常」。没有 React、没有 fetch：node --test 判定。
//
// Action 约定（InstrumentedShell 侧按此写动作名）：
//   mount        挂载（mounted）
//   empty-state  空态被展示（emptyStatesShown；空态是一次真读数：该分支真跑过）
//   其余         interactions
// 错误按 status==="error" 独立计数，不按 action 归类（挂载失败两头都记）。
//
// 字段位与 chat-kit 的 TelemetryEvent 结构兼容（不跨包 import，结构位足够）。

/** 事件的结构位：兼容 chat-kit telemetry.TelemetryEvent，字段可缺省的脏数据也能吃。 */
export interface TelemetryEventLike {
  component?: string | null;
  action?: string | null;
  durationMs?: number | null;
  status?: string | null;
  at?: number | string | null;
}

/** 组件清单项：字符串，或带 component/name 名位的清单行。清单来源 = 组件索引/导出表。 */
export type ComponentLaneLike =
  | string
  | { component?: string | null; name?: string | null }
  | null
  | undefined;

/** 一个组件的读数。observed=false 时各计数全 0，不冒充「没人用」。 */
export interface ComponentReading {
  component: string;
  mounted: number;
  interactions: number;
  errors: number;
  emptyStatesShown: number;
  /** 最近一条事件时间（epoch ms）；没读到为 null。 */
  lastSeenAt: number | null;
  /** false = 零事件（未观测）：报告必须显式列出，不是缺席。 */
  observed: boolean;
}

/** 自检报告：每组件一行读数，顺序沿用清单序（清单外组件按首见序追加）。 */
export interface SelfVerifyReport {
  generatedAt: number;
  readings: ComponentReading[];
}

export const MOUNT_ACTION = "mount";
export const EMPTY_STATE_ACTIONS: readonly string[] = Object.freeze(["empty-state", "empty_state"]);

/** Epoch ms from an epoch number or an ISO timestamp; null when unreadable（不猜）。 */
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

function blankReading(component: string): ComponentReading {
  return {
    component,
    mounted: 0,
    interactions: 0,
    errors: 0,
    emptyStatesShown: 0,
    lastSeenAt: null,
    observed: false,
  };
}

function laneName(lane: ComponentLaneLike): string {
  if (typeof lane === "string") return lane.trim();
  if (lane && typeof lane === "object") {
    if (typeof lane.component === "string") return lane.component.trim();
    if (typeof lane.name === "string") return lane.name.trim();
  }
  return "";
}

/**
 * Project telemetry events + the declared component lanes into a self-verify
 * report. 纯函数：同输入同输出（`now` 显式注入，测试不碰时钟）。
 * 没有组件身份的事件无法归责到组件，不入读数。
 */
export function buildSelfVerifyReport(
  telemetryEvents: readonly TelemetryEventLike[] | null | undefined,
  lanes: readonly ComponentLaneLike[] | null | undefined = [],
  { now = Date.now() }: { now?: number } = {},
): SelfVerifyReport {
  const byName = new Map<string, ComponentReading>();
  for (const lane of Array.isArray(lanes) ? lanes : []) {
    const name = laneName(lane);
    if (!name || byName.has(name)) continue;
    byName.set(name, blankReading(name));
  }
  for (const event of Array.isArray(telemetryEvents) ? telemetryEvents : []) {
    const name = typeof event?.component === "string" ? event.component.trim() : "";
    if (!name) continue;
    let reading = byName.get(name);
    if (!reading) {
      reading = blankReading(name);
      byName.set(name, reading);
    }
    reading.observed = true;
    const action = String(event.action ?? "").trim().toLowerCase();
    if (action === MOUNT_ACTION) reading.mounted += 1;
    else if (EMPTY_STATE_ACTIONS.includes(action)) reading.emptyStatesShown += 1;
    else reading.interactions += 1;
    if (String(event.status ?? "").trim().toLowerCase() === "error") reading.errors += 1;
    const at = epochOf(event.at);
    if (at != null && (reading.lastSeenAt == null || at > reading.lastSeenAt)) reading.lastSeenAt = at;
  }
  return { generatedAt: now, readings: [...byName.values()] };
}

const UNOBSERVED = "未观测";

function cell(text: string): string {
  return text.replace(/\|/g, "\\|");
}

/** Markdown 渲染：与 JSON 同字段（observed 以行内「未观测」表达）。 */
export function renderSelfVerifyMarkdown(report: SelfVerifyReport): string {
  const lines = [
    "# 组件库自检报告",
    "",
    `生成时间: ${new Date(report.generatedAt).toISOString()}`,
    "",
    "| component | mounted | interactions | errors | emptyStatesShown | lastSeenAt |",
    "|---|---|---|---|---|---|",
  ];
  for (const r of report.readings) {
    const name = cell(r.component);
    if (!r.observed) {
      lines.push(`| ${name} | ${UNOBSERVED} | ${UNOBSERVED} | ${UNOBSERVED} | ${UNOBSERVED} | ${UNOBSERVED} |`);
      continue;
    }
    const seen = r.lastSeenAt == null ? "—" : new Date(r.lastSeenAt).toISOString();
    lines.push(`| ${name} | ${r.mounted} | ${r.interactions} | ${r.errors} | ${r.emptyStatesShown} | ${seen} |`);
  }
  return `${lines.join("\n")}\n`;
}

/** JSON 渲染：报告即契约，原样序列化（测试 round-trip 对拍）。 */
export function renderSelfVerifyJson(report: SelfVerifyReport): string {
  return JSON.stringify(report, null, 2);
}
