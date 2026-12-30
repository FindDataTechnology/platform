/**
 * `<Workbench>` — one renderer for `workbench-spec/1`.
 *
 *   spec (groups / widgets / actions) → groups of DashboardGrid blocks → providers / core widgets
 *
 * The host injects data (`data`) and status (`states`); the spec carries what is on the
 * board and which ability op feeds each widget. Spec problems render one honest error
 * state; a widget bound to an ability the host does not have renders "未接线 + ability id"
 * while the rest of the board still draws; an unknown widget type renders an `unsupported`
 * placeholder and is reported — never dropped silently.
 */

import { useEffect, useState } from "react";
import type { CSSProperties, ReactNode } from "react";

import { Chart } from "../adapters/echarts/chart";
import { DashboardGrid, KPIRow, type DashboardWidget } from "../dashboard-grid/index";
import { DataTable } from "../data-table/index";
import { Button } from "../internal/button";
import { ConfirmDialog, EmptyState, ErrorState } from "../ui-states/index";
import { getProvider, type ProviderView } from "../spec/registry";
import { ProviderBody } from "./provider-bodies";
import {
  WorkbenchSpecError,
  declaredSourceUrls,
  normalizeWorkbenchSpec,
  widgetBindingState,
  workbenchGroups,
  workbenchWidgets,
} from "./spec.mjs";

export interface WorkbenchWidgetState {
  loading?: boolean;
  error?: string | { reason?: string; message?: string; code?: string } | null;
  empty?: string | { reason?: string } | null;
}

export interface WorkbenchAction {
  id: string;
  label?: ReactNode;
  ability: string;
  op: string;
  gate: string;
  confirm?: boolean;
  variant?: "primary" | "secondary" | "ghost";
  disabled?: boolean;
}

export interface WorkbenchWidgetSpec {
  id: string;
  type: string;
  title?: ReactNode;
  ability?: string;
  op?: string;
  args?: Record<string, unknown>;
  gate?: string;
  static?: boolean;
  span?: { col?: number; row?: number; minHeight?: number | string };
  chart?: Record<string, unknown>;
  columns?: Array<{ key: string; header?: ReactNode; align?: "left" | "center" | "right"; mono?: boolean }>;
  rows?: Array<Record<string, unknown>>;
  rowKey?: string;
  text?: string;
  url?: string;
  fields?: Array<Record<string, unknown>>;
  confirm?: boolean;
  submitLabel?: string;
  action?: { id?: string; ability?: string; op?: string; gate?: string; confirm?: boolean; label?: string };
  [key: string]: unknown;
}

export interface WorkbenchSpec {
  schema: string;
  id: string;
  surface?: "dashboard" | "workbench";
  title: string;
  subtitle?: string;
  groups?: Array<{ id?: string; title?: string; widgets?: WorkbenchWidgetSpec[] }>;
  widgets?: WorkbenchWidgetSpec[];
  actions?: WorkbenchAction[];
  sources?: Record<string, unknown>;
  freshness?: { ttlSec?: number };
  [key: string]: unknown;
}

export interface WorkbenchUnsupportedInfo {
  id: string;
  type: string;
  group?: string;
}

export interface WorkbenchProvenanceEntry {
  sources?: Array<{ id?: string; label?: string; url?: string } | string>;
  sampledAt?: string;
  reason?: string;
}

export interface WorkbenchProps {
  spec: WorkbenchSpec;
  /** Ability ids known to the host (`/api/ability-catalog`); present ⇒ unwired widgets marked. */
  abilities?: readonly string[];
  /** Per-widget data injected by the host: `{ [widgetId]: unknown }`. */
  data?: Record<string, unknown>;
  /** Per-widget tri-state injected by the host: `{ [widgetId]: { loading, error, empty } }`. */
  states?: Record<string, WorkbenchWidgetState>;
  /** Per-widget provenance (sources + sampledAt) from the read envelope; rendered as a collapsible line under the widget. */
  provenance?: Record<string, WorkbenchProvenanceEntry>;
  onAction?: (action: WorkbenchAction & { widgetId?: string }, values?: Record<string, unknown>) => void;
  onUnsupported?: (info: WorkbenchUnsupportedInfo) => void;
  className?: string;
  style?: CSSProperties;
  testId?: string;
}

const HEADER: CSSProperties = {
  display: "flex",
  alignItems: "flex-start",
  justifyContent: "space-between",
  gap: "var(--fc-space-3, 12px)",
  marginBottom: "var(--fc-space-4, 16px)",
};
const GROUP_TITLE: CSSProperties = {
  margin: "0 0 var(--fc-space-3, 12px)",
  fontSize: "var(--fc-font-size-sm, 13px)",
  fontWeight: 600,
  color: "var(--fc-color-text-muted)",
  letterSpacing: "0.02em",
};
const SECTION: CSSProperties = { marginBottom: "var(--fc-space-4, 16px)" };
const STATIC_BADGE: CSSProperties = {
  display: "inline-block",
  marginLeft: 6,
  padding: "0 6px",
  borderRadius: 999,
  fontSize: "var(--fc-font-size-xs, 12px)",
  color: "var(--fc-color-text-muted)",
  border: "1px solid var(--fc-color-border, #e5e7eb)",
};
const PROSE: CSSProperties = { margin: 0, color: "var(--fc-color-text-muted)", lineHeight: 1.7 };

const isObj = (value: unknown): value is Record<string, unknown> => Boolean(value) && typeof value === "object" && !Array.isArray(value);

function errorReason(state: WorkbenchWidgetState | undefined): string | null {
  if (!state?.error) return null;
  if (typeof state.error === "string") return state.error;
  return state.error.reason ?? state.error.message ?? "加载失败";
}

function emptyReason(state: WorkbenchWidgetState | undefined): string | null {
  if (!state?.empty) return null;
  return typeof state.empty === "string" ? state.empty : state.empty.reason ?? "暂无数据";
}

function Unsupported({ widget, group }: { widget: WorkbenchWidgetSpec; group: string }) {
  return (
    <div data-workbench-unsupported={widget.type} data-widget-id={widget.id} data-workbench-group={group}>
      <ErrorState message={`不支持的 widget 类型：${widget.type}`} code="WIDGET_TYPE_UNSUPPORTED" compact />
    </div>
  );
}

function Unwired({ widget, group }: { widget: WorkbenchWidgetSpec; group: string }) {
  return (
    <div data-workbench-unwired={widget.ability ?? "unknown"} data-widget-id={widget.id} data-workbench-group={group}>
      <ErrorState message={`未接线：${widget.ability ?? "（未声明 ability）"}`} code="ABILITY_NOT_IN_CATALOG" compact />
    </div>
  );
}

function Provenance({ widgetId, entry }: { widgetId: string; entry: WorkbenchProvenanceEntry }) {
  const sources = Array.isArray(entry.sources) ? entry.sources : [];
  return (
    <details
      data-workbench-provenance={widgetId}
      data-sampled-at={entry.sampledAt ?? ""}
      style={{ marginTop: 6, fontSize: "var(--fc-font-size-xs, 12px)", color: "var(--fc-color-text-muted)" }}
    >
      <summary style={{ cursor: "pointer" }}>来源与采样时间</summary>
      <ul style={{ margin: "4px 0 0", paddingLeft: 18 }}>
        {sources.length ? (
          sources.map((source) => (
            <li key={sourceKey(source)}>
              {typeof source === "string" ? source : source.label || source.id || source.url || JSON.stringify(source)}
            </li>
          ))
        ) : (
          <li>未声明来源</li>
        )}
      </ul>
      <div>采样时间：{entry.sampledAt || "—"}</div>
      {entry.reason ? <div>说明：{entry.reason}</div> : null}
    </details>
  );
}

/** 来源行的稳定 key：字符串本身就是 key，否则按 id → url → label → 序列化内容取第一个。 */
function sourceKey(source: string | { id?: string; url?: string; label?: string }): string {
  if (typeof source === "string") return source;
  return source.id || source.url || source.label || JSON.stringify(source);
}

export function Workbench({
  spec,
  abilities,
  data = {},
  states = {},
  provenance = {},
  onAction,
  onUnsupported,
  className,
  style,
  testId = "facet-workbench",
}: WorkbenchProps) {
  // 非法 spec 要在 hooks 之后才能决定渲染什么：React 的调用序不能因为「校验失败
  // 提前 return」而少跑两个 hook（那正是 useHookAtTopLevel 指的错位）。
  let validated: WorkbenchSpec | null = null;
  let specError: WorkbenchSpecError | null = null;
  try {
    validated = normalizeWorkbenchSpec(spec, { abilities }) as WorkbenchSpec;
  } catch (cause) {
    specError = cause as WorkbenchSpecError;
  }

  const providerTypes = new Set(["timeline", "status-grid", "log-viewer", "graph", "action-form", "iframe"]);
  const flat = validated ? workbenchWidgets(validated) : [];
  const unsupported = flat.filter((widget) => !["metric", "chart", "table", "text"].includes(widget.type) && !providerTypes.has(widget.type));
  const unsupportedKey = unsupported.map((widget) => `${widget.group}:${widget.id}:${widget.type}`).join("|");
  const specId = validated?.id;

  // biome-ignore lint/correctness/useExhaustiveDependencies: 上报口径只认 specId + unsupportedKey（widget 集合的指纹）；unsupported/onUnsupported 每次渲染都是新引用，进依赖会把这条上报变成每帧一次。
  useEffect(() => {
    for (const widget of unsupported) onUnsupported?.({ id: widget.id, type: widget.type, group: widget.group });
  }, [specId, unsupportedKey]);

  const [pending, setPending] = useState<WorkbenchAction | null>(null);

  if (!validated) {
    const error = specError ?? { message: "invalid workbench spec", code: "spec_invalid" };
    return (
      <div data-testid={testId} style={style} className={className}>
        <ErrorState message={error.message} code={error.code} />
      </div>
    );
  }

  const groups = workbenchGroups(validated);
  const sources = declaredSourceUrls(validated);

  const renderBody = (widget: WorkbenchWidgetSpec, group: string): ReactNode => {
    const state = states[widget.id];
    const widgetData = data[widget.id];

    switch (widget.type) {
      case "metric": {
        // 空态与错误态必须先落成一行带原因的文字，而不是一个空格子：空 data 数组
        // 落到 KPIRow 上会渲染成"有卡片、没内容"，看上去像坏了；而"表在、内容没导入"
        // 恰恰是读面想让人看见的结论。
        const metricReason = errorReason(state) ?? emptyReason(state);
        if (metricReason) {
          return (
            <div data-workbench-widget={widget.id} data-widget-type="metric">
              <KPIRow metrics={[{ label: widget.title ?? widget.id, value: "—", hint: metricReason } as never]} columns={1} />
            </div>
          );
        }
        // 静态值（`static: true` + `value`）用于由生成器从 manifest 直接算出的只读计数（pack-overview）：
        // 它不绑定 ability，宿主也没有 data 可注入；没有静态值时仍显示 "—"，绝不伪装成 0。
        const staticMetric =
          widget.static === true && (widget as { value?: unknown }).value !== undefined
            ? {
                label: widget.title ?? widget.id,
                value: (widget as { value?: unknown }).value as ReactNode,
                ...((widget as { hint?: ReactNode }).hint !== undefined ? { hint: (widget as { hint?: ReactNode }).hint } : {}),
              }
            : null;
        // 一个数组永远不是 metric 的值（[].toString() 会画出空白）：表/列表型
        // 数据落到 metric 上只在有行数时显示行数，否则退回静态值或 "—"。
        const scalarMetric =
          typeof widgetData === "string" || typeof widgetData === "number"
            ? { label: widget.title ?? widget.id, value: widgetData as ReactNode }
            : Array.isArray(widgetData)
              ? widgetData.length > 0
                ? { label: widget.title ?? widget.id, value: widgetData.length }
                : null
              : null;
        const metric = isObj(widgetData)
          ? { ...(widgetData as Record<string, unknown>), label: (widgetData as { label?: ReactNode }).label ?? widget.title ?? widget.id }
          : scalarMetric ?? staticMetric ?? { label: widget.title ?? widget.id, value: "—" };
        return (
          <div data-workbench-widget={widget.id} data-widget-type="metric">
            <KPIRow metrics={[metric as never]} columns={1} />
          </div>
        );
      }
      case "chart": {
        const payload = isObj(widget.chart) ? { ...widget.chart, ...(isObj(widgetData) ? widgetData : {}) } : isObj(widgetData) ? widgetData : {};
        return (
          <div data-workbench-widget={widget.id} data-widget-type="chart">
            <Chart {...(payload as Record<string, never>)} loading={state?.loading} error={errorReason(state)} empty={emptyReason(state)} />
          </div>
        );
      }
      case "table": {
        // 读面失败也必须显形：错误态若被忽略，空行会落到 DataTable 的"暂无数据"，
        // 看的人会把"没取到"误读成"库里没有"。错误原因原样透出。
        const tableError = errorReason(state);
        if (tableError) {
          return (
            <div data-workbench-widget={widget.id} data-widget-type="table" data-widget-error="true">
              <ErrorState message={tableError} code="WIDGET_LOAD_FAILED" compact />
            </div>
          );
        }
        const rows = Array.isArray(widgetData) ? widgetData : isObj(widgetData) && Array.isArray(widgetData.rows) ? (widgetData.rows as Array<Record<string, unknown>>) : widget.rows ?? [];
        return (
          <div data-workbench-widget={widget.id} data-widget-type="table">
            <DataTable
              columns={(widget.columns ?? []) as never}
              data={rows as never}
              rowKey={(row: Record<string, unknown>) => String(row[widget.rowKey ?? "id"] ?? "")}
              loading={state?.loading}
              emptyState={emptyReason(state) ? { title: emptyReason(state) as string } : undefined}
            />
          </div>
        );
      }
      case "text": {
        const body = (isObj(widgetData) && typeof widgetData.text === "string" ? widgetData.text : widget.text) ?? "";
        return (
          <p data-workbench-widget={widget.id} data-widget-type="text" style={PROSE}>
            {widget.static === true ? <span style={STATIC_BADGE}>静态</span> : null}
            {body}
          </p>
        );
      }
      default: {
        const provider = getProvider(widget.type);
        if (!provider) return <Unsupported widget={widget} group={group} />;
        const view = provider({ widget: widget as Record<string, unknown>, data: widgetData, state: state ?? null, sources: [...sources] }) as ProviderView | null;
        if (!view) return <Unsupported widget={widget} group={group} />;
        if (view.status === "ready") {
          return (
            <div data-workbench-widget={widget.id} data-widget-type={widget.type}>
              <ProviderBody
                view={view}
                testId={`workbench-widget-${widget.id}`}
                onAction={(action, values) => onAction?.({ ...(action as unknown as WorkbenchAction), widgetId: widget.id }, values)}
              />
            </div>
          );
        }
        return (
          <div data-workbench-widget={widget.id} data-widget-type={widget.type} data-widget-status={view.status}>
            <ProviderBody view={view} testId={`workbench-widget-${widget.id}`} onAction={onAction as never} />
          </div>
        );
      }
    }
  };

  return (
    <div
      data-testid={testId}
      data-workbench-id={validated.id}
      data-workbench-surface={validated.surface ?? "dashboard"}
      style={style}
      className={className}
    >
      <header style={HEADER}>
        <div>
          <h1 style={{ margin: 0, fontSize: "var(--fc-font-size-xl, 20px)", color: "var(--fc-color-text)" }}>{validated.title}</h1>
          {validated.subtitle ? (
            <p style={{ margin: "4px 0 0", color: "var(--fc-color-text-muted)", fontSize: "var(--fc-font-size-sm, 13px)" }}>
              {validated.subtitle}
            </p>
          ) : null}
        </div>
        {validated.actions?.length ? (
          <div data-workbench-actions style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
            {validated.actions.map((action) => (
              <Button
                key={action.id}
                variant={action.variant ?? "secondary"}
                disabled={action.disabled}
                data-testid={`workbench-action-${action.id}`}
                data-gate={action.gate}
                onClick={() => {
                  if (action.confirm) setPending(action);
                  else onAction?.(action);
                }}
              >
                {action.label ?? action.id}
              </Button>
            ))}
          </div>
        ) : null}
      </header>

      {groups.map((group) => {
        const widgets: DashboardWidget[] = [];
        for (const widget of group.widgets) {
          if (!isObj(widget) || typeof widget.id !== "string") continue;
          const specWidget = widget as unknown as WorkbenchWidgetSpec;
          const binding = widgetBindingState(specWidget, abilities as string[] | undefined);
          const span = isObj(specWidget.span) ? specWidget.span : {};
          const widgetUnsupported =
            !["metric", "chart", "table", "text"].includes(specWidget.type) && !providerTypes.has(specWidget.type);
          widgets.push({
            id: specWidget.id,
            title:
              specWidget.type === "text"
                ? undefined
                : specWidget.title ?? (widgetUnsupported ? `${specWidget.id} · ${specWidget.type}` : specWidget.id),
            colSpan: typeof span.col === "number" ? span.col : specWidget.type === "text" ? 1 : 2,
            rowSpan: typeof span.row === "number" ? span.row : undefined,
            minHeight: span.minHeight as number | string | undefined,
            testId: `workbench-widget-${specWidget.id}`,
            component: () => {
              if (widgetUnsupported) return <Unsupported widget={specWidget} group={group.id} />;
              if (binding === "unwired") return <Unwired widget={specWidget} group={group.id} />;
              const entry = provenance[specWidget.id];
              return (
                <>
                  {renderBody(specWidget, group.id)}
                  {entry && specWidget.static !== true ? <Provenance widgetId={specWidget.id} entry={entry} /> : null}
                </>
              );
            },
          });
        }
        return (
          <section key={group.id} data-workbench-group={group.id} style={SECTION}>
            {group.title ? <h2 style={GROUP_TITLE}>{group.title}</h2> : null}
            {widgets.length ? <DashboardGrid widgets={widgets} testId={`${testId}-${group.id}`} /> : <EmptyState title="该分组暂无 widget" size="sm" />}
          </section>
        );
      })}

      {pending ? (
        <ConfirmDialog
          open
          title={`确认执行：${typeof pending.label === "string" ? pending.label : pending.id}`}
          description={`ability ${pending.ability} · op ${pending.op} · gate ${pending.gate}`}
          onConfirm={() => {
            const action = pending;
            setPending(null);
            onAction?.(action);
          }}
          onCancel={() => setPending(null)}
        />
      ) : null}
    </div>
  );
}
