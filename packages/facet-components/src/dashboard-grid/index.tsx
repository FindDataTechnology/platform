/**
 * KPIRow + DashboardGrid.
 *
 * A dashboard is a declaration: metrics with trends, widgets with spans and
 * refresh cadence. The grid owns the responsive columns, the loading/error/empty
 * wrapping, optional drag reordering (persisted per host) and the period
 * selector; a widget only renders its own body.
 */

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { CSSProperties, ReactNode } from "react";
import { Button } from "../internal/button";
import { useMediaQuery } from "../internal/dom";
import { Icon } from "../internal/icons";
import { MotionStyles } from "../internal/motion";
import { cx, font, mergeStyle, radius, sp, v } from "../internal/theme";
import type { EmptyStateConfig, ErrorStateConfig } from "../internal/types";
import { EmptyState, ErrorState, LoadingState } from "../ui-states/index";
import { useFilterSync } from "../data-hooks/index";
import type { DateRange } from "../data-hooks/query";
import {
  applyOrder,
  browserStorage,
  gridColumnsFor,
  loadOrder,
  normalizeSpan,
  reorderById,
  saveOrder,
} from "./layout";
import { PERIOD_OPTIONS, isPeriodToken, periodLabel, periodRange, resolvePeriod, type PeriodRange, type PeriodToken } from "./period";
import { sparklineAreaPath, sparklineDirection, sparklinePath } from "./sparkline";

export type { PeriodRange, PeriodToken } from "./period";
export type { LayoutItem } from "./layout";
export { gridColumnsFor, moveWidget, reorderById, applyOrder, normalizeSpan } from "./layout";
export { periodRange, resolvePeriod, PERIOD_OPTIONS } from "./period";
export { sparklineAreaPath, sparklineDirection, sparklinePath, sparklinePoints } from "./sparkline";

const KPI_COLUMNS = {
  1: "1",
  2: "repeat(2, minmax(0, 1fr))",
  3: "repeat(3, minmax(0, 1fr))",
  4: "repeat(4, minmax(0, 1fr))",
} as const;

export interface KPITrend {
  dir: "up" | "down" | "neutral";
  pct?: number;
  label?: ReactNode;
}

export interface KPIMetric {
  key?: string;
  label: ReactNode;
  value: ReactNode;
  trend?: KPITrend;
  prefix?: ReactNode;
  suffix?: ReactNode;
  /** Series for the inline sparkline; 2+ points. */
  sparkline?: readonly number[];
  action?: { label: ReactNode; onClick?: () => void; href?: string };
  hint?: ReactNode;
}

export interface KPIRowProps {
  metrics: readonly KPIMetric[];
  columns?: 1 | 2 | 3 | 4;
  className?: string;
  style?: CSSProperties;
  testId?: string;
}

function trendColor(dir: KPITrend["dir"]): string {
  if (dir === "up") return v("kpi-trend-up-color");
  if (dir === "down") return v("kpi-trend-down-color");
  return v("kpi-trend-neutral-color");
}

function Sparkline({ values }: { values: readonly number[] }) {
  const width = 60;
  const height = 20;
  const line = sparklinePath(values, { width, height });
  const area = sparklineAreaPath(values, { width, height });
  if (!line) return null;
  const gradientId = `fc-spark-${Math.abs(hash(values.join(",")))}`;
  return (
    <svg
      viewBox={`0 0 ${width} ${height}`}
      width="var(--fc-kpi-sparkline-width)"
      height="var(--fc-kpi-sparkline-height)"
      aria-hidden="true"
      focusable="false"
      style={{ display: "block", overflow: "visible", flex: "0 0 auto" }}
    >
      <defs>
        <linearGradient id={gradientId} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor={v("kpi-sparkline-color")} stopOpacity="0.28" />
          <stop offset="100%" stopColor={v("kpi-sparkline-color")} stopOpacity="0" />
        </linearGradient>
      </defs>
      {area ? <path d={area} fill={`url(#${gradientId})`} stroke="none" /> : null}
      <path
        d={line}
        fill="none"
        stroke={v("kpi-sparkline-color")}
        strokeWidth={1.5}
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

function hash(input: string): number {
  let value = 0;
  for (let index = 0; index < input.length; index += 1) {
    value = (value * 31 + input.charCodeAt(index)) | 0;
  }
  return value;
}

function KPICard({ metric, index, testId }: { metric: KPIMetric; index: number; testId?: string }) {
  const trend = metric.trend;
  const dir = trend?.dir ?? (metric.sparkline ? sparklineDirection(metric.sparkline) : "neutral");
  return (
    <div
      data-fc="kpi-card"
      data-testid={testId ? `${testId}-${metric.key ?? index}` : undefined}
      style={{
        display: "flex",
        flexDirection: "column",
        gap: sp(0.75),
        padding: v("kpi-card-padding"),
        background: v("kpi-card-bg"),
        border: `1px solid ${v("kpi-card-border")}`,
        borderRadius: v("kpi-card-radius"),
        boxShadow: v("kpi-card-shadow"),
        minWidth: 0,
      }}
    >
      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: sp(1) }}>
        <span style={{ color: v("kpi-label-color"), ...font("sm"), overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
          {metric.label}
        </span>
        {metric.action ? (
          metric.action.href ? (
            <a
              href={metric.action.href}
              style={{ color: v("color-primary"), textDecoration: "none", ...font("xs", 500) }}
            >
              {metric.action.label}
            </a>
          ) : (
            <button
              type="button"
              onClick={metric.action.onClick}
              style={{
                border: "none",
                background: "transparent",
                color: v("color-primary"),
                cursor: "pointer",
                padding: 0,
                ...font("xs", 500),
              }}
            >
              {metric.action.label}
            </button>
          )
        ) : null}
      </div>

      <div style={{ display: "flex", alignItems: "flex-end", justifyContent: "space-between", gap: sp(1) }}>
        <div style={{ display: "flex", alignItems: "baseline", gap: 2, minWidth: 0 }}>
          {metric.prefix ? <span style={{ color: v("kpi-label-color"), ...font("md") }}>{metric.prefix}</span> : null}
          <span
            data-fc="kpi-value"
            style={{ color: v("kpi-value-color"), ...font("xl", 600), lineHeight: 1.2, whiteSpace: "nowrap" }}
          >
            {metric.value}
          </span>
          {metric.suffix ? <span style={{ color: v("kpi-label-color"), ...font("md") }}>{metric.suffix}</span> : null}
        </div>
        {metric.sparkline && metric.sparkline.length > 1 ? <Sparkline values={metric.sparkline} /> : null}
      </div>

      {trend || metric.hint ? (
        <div style={{ display: "flex", alignItems: "center", gap: sp(0.75), flexWrap: "wrap" }}>
          {trend ? (
            <span
              data-fc="kpi-trend"
              data-dir={dir}
              style={{ display: "inline-flex", alignItems: "center", gap: 2, color: trendColor(dir), ...font("sm", 500) }}
            >
              {dir === "up" ? <Icon name="arrow-up" size={11} /> : dir === "down" ? <Icon name="arrow-down" size={11} /> : null}
              {trend.pct !== undefined ? `${Math.abs(trend.pct)}%` : null}
              {trend.label ? <span style={{ opacity: 0.85 }}>{trend.label}</span> : null}
            </span>
          ) : null}
          {metric.hint ? <span style={{ color: v("kpi-label-color"), ...font("xs") }}>{metric.hint}</span> : null}
        </div>
      ) : null}
    </div>
  );
}

export function KPIRow({ metrics, columns, className, style, testId }: KPIRowProps) {
  return (
    <div
      className={cx("fc-kpi-row", className)}
      data-fc="kpi-row"
      data-testid={testId}
      style={mergeStyle(
        {
          display: "grid",
          gridTemplateColumns: columns
            ? KPI_COLUMNS[columns]
            : "repeat(auto-fit, minmax(min(100%, 168px), 1fr))",
          gap: v("kpi-gap"),
        },
        style
      )}
    >
      {metrics.map((metric, index) => (
        <KPICard key={metric.key ?? index} metric={metric} index={index} testId={testId} />
      ))}
    </div>
  );
}

/* ────────────────────────────── DashboardGrid ──────────────────────────── */

export interface DashboardWidgetContext {
  /** Bump to force the widget to reload. */
  refresh: () => void;
  /** Increments on every refresh request; use as an effect dependency. */
  token: number;
  period: PeriodRange | null;
}

export interface DashboardWidget {
  id: string;
  title?: ReactNode;
  /** Element, or a render prop receiving refresh/period. */
  component: ReactNode | ((context: DashboardWidgetContext) => ReactNode);
  colSpan?: number;
  rowSpan?: number;
  minHeight?: number | string;
  refreshInterval?: number;
  loading?: boolean;
  error?: ErrorStateConfig | null;
  empty?: boolean;
  emptyState?: EmptyStateConfig;
  toolbar?: ReactNode;
  testId?: string;
}

export interface DashboardGridProps {
  widgets: readonly DashboardWidget[];
  columns?: number;
  gap?: string;
  reorderable?: boolean;
  storageKey?: string;
  onLayoutChange?: (order: string[], widgets: DashboardWidget[]) => void;
  periodSelector?: boolean;
  period?: PeriodToken | null;
  onPeriodChange?: (token: PeriodToken, range: PeriodRange) => void;
  /** Mirror `?period=` (+ `?period.start/end` when custom) via useFilterSync. */
  periodSyncUrl?: boolean;
  className?: string;
  style?: CSSProperties;
  testId?: string;
}

const PERIOD_SPECS = [
  // No default: "this-month" is the component's fallback, not a URL value, so
  // clicking 本月 actually writes `?period=this-month` instead of being dropped.
  { key: "period", kind: "select" as const },
  { key: "periodRange", kind: "date-range" as const },
];

function useColumns(override?: number): number {
  const wide = useMediaQuery("(min-width: 1440px)");
  const large = useMediaQuery("(min-width: 1024px)");
  const medium = useMediaQuery("(min-width: 640px)");
  if (override !== undefined && Number.isFinite(override)) return Math.max(1, Math.trunc(override));
  if (typeof window === "undefined") return 3;
  if (wide) return 4;
  if (large) return 3;
  if (medium) return 2;
  if (window.innerWidth > 0) return gridColumnsFor(window.innerWidth);
  return 1;
}

function WidgetState({
  widget,
  children,
  onRetry,
}: {
  widget: DashboardWidget;
  children: ReactNode;
  onRetry: () => void;
}) {
  if (widget.loading) {
    return <LoadingState type="card" rows={1} minHeight={widget.minHeight ?? "var(--fc-widget-min-height)"} />;
  }
  if (widget.error) {
    return (
      <ErrorState
        message={widget.error.message}
        code={widget.error.code}
        retryable={widget.error.retryable ?? true}
        onRetry={widget.error.onRetry ?? onRetry}
        onDismiss={widget.error.onDismiss}
        compact
      />
    );
  }
  if (widget.empty) {
    return (
      <EmptyState
        title={widget.emptyState?.title ?? "暂无数据"}
        description={widget.emptyState?.description}
        illustration={widget.emptyState?.illustration}
        action={widget.emptyState?.action}
        size="sm"
      />
    );
  }
  return <>{children}</>;
}

function WidgetSlot({
  widget,
  colSpan,
  rowSpan,
  period,
  reorderable,
  dragging,
  dropTarget,
  onDragStart,
  onDragOver,
  onDrop,
  onDragEnd,
}: {
  widget: DashboardWidget;
  colSpan: number;
  rowSpan: number;
  period: PeriodRange | null;
  reorderable: boolean;
  dragging: boolean;
  dropTarget: boolean;
  onDragStart: (id: string) => void;
  onDragOver: (id: string) => void;
  onDrop: (id: string) => void;
  onDragEnd: () => void;
}) {
  const [token, setToken] = useState(0);
  const refresh = useCallback(() => setToken((value) => value + 1), []);

  useEffect(() => {
    if (!widget.refreshInterval || widget.refreshInterval <= 0) return;
    const timer = setInterval(refresh, widget.refreshInterval);
    return () => clearInterval(timer);
  }, [refresh, widget.refreshInterval]);

  const body =
    typeof widget.component === "function"
      ? widget.component({ refresh, token, period })
      : widget.component;

  return (
    <section
      data-fc="widget"
      data-widget-id={widget.id}
      data-dragging={dragging || undefined}
      data-drop-target={dropTarget || undefined}
      data-testid={widget.testId}
      onDragOver={
        reorderable
          ? (event) => {
              event.preventDefault();
              onDragOver(widget.id);
            }
          : undefined
      }
      onDrop={
        reorderable
          ? (event) => {
              event.preventDefault();
              onDrop(widget.id);
            }
          : undefined
      }
      style={{
        gridColumn: colSpan > 1 ? `span ${colSpan}` : undefined,
        gridRow: rowSpan > 1 ? `span ${rowSpan}` : undefined,
        minWidth: 0,
        display: "flex",
        flexDirection: "column",
        gap: sp(1),
        padding: v("widget-padding"),
        minHeight: widget.minHeight ?? "var(--fc-widget-min-height)",
        background: dragging ? v("widget-drag-bg") : v("widget-bg"),
        border: `1px solid ${dropTarget ? v("color-primary") : v("widget-border")}`,
        borderRadius: v("widget-radius"),
        boxShadow: v("widget-shadow"),
        opacity: dragging ? "var(--fc-widget-drag-opacity)" : 1,
      }}
    >
      {widget.title || widget.toolbar || reorderable ? (
        <header style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: sp(1) }}>
          <div
            draggable={reorderable}
            onDragStart={
              reorderable
                ? (event) => {
                    event.dataTransfer.setData("text/plain", widget.id);
                    event.dataTransfer.effectAllowed = "move";
                    onDragStart(widget.id);
                  }
                : undefined
            }
            onDragEnd={reorderable ? onDragEnd : undefined}
            title={reorderable ? "拖动以重排" : undefined}
            style={{
              display: "flex",
              alignItems: "center",
              gap: sp(0.75),
              color: v("widget-header-color"),
              ...font("md", 600),
              cursor: reorderable ? "grab" : "default",
              minWidth: 0,
            }}
          >
            {reorderable ? <Icon name="more" size={12} color={v("color-text-subtle")} /> : null}
            <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{widget.title}</span>
          </div>
          <div style={{ display: "flex", alignItems: "center", gap: sp(0.5) }}>
            {widget.toolbar}
            <button
              type="button"
              aria-label="刷新"
              onClick={refresh}
              style={{
                display: "inline-flex",
                alignItems: "center",
                justifyContent: "center",
                width: "max(var(--fc-control-height-sm), 28px)",
                height: "max(var(--fc-control-height-sm), 28px)",
                border: "none",
                background: "transparent",
                color: v("color-text-subtle"),
                cursor: "pointer",
                borderRadius: radius(0.5),
              }}
            >
              <Icon name="refresh" size={12} />
            </button>
          </div>
        </header>
      ) : null}

      <div style={{ flex: 1, minHeight: 0, display: "flex", flexDirection: "column" }}>
        <WidgetState widget={widget} onRetry={refresh}>
          {body}
        </WidgetState>
      </div>
    </section>
  );
}

export function DashboardGrid({
  widgets,
  columns,
  gap,
  reorderable = false,
  storageKey,
  onLayoutChange,
  periodSelector = false,
  period,
  onPeriodChange,
  periodSyncUrl = false,
  className,
  style,
  testId,
}: DashboardGridProps) {
  const cols = useColumns(columns);
  const [order, setOrder] = useState<string[]>(() => loadOrder(browserStorage(), storageKey));
  const [draggingId, setDraggingId] = useState<string | null>(null);
  const [overId, setOverId] = useState<string | null>(null);
  const orderRef = useRef(order);
  orderRef.current = order;
  const draggedRef = useRef<string | null>(null);
  draggedRef.current = draggingId;

  const sync = useFilterSync(PERIOD_SPECS, { syncMode: "replace", debounceMs: 0 });
  const urlToken = sync.filters.period;
  const urlRange = sync.filters.periodRange as DateRange | undefined;
  const token: PeriodToken = isPeriodToken(period)
    ? period
    : isPeriodToken(urlToken)
      ? urlToken
      : "this-month";
  const range = useMemo(
    () => resolvePeriod(token, { start: urlRange?.start ?? null, end: urlRange?.end ?? null }),
    [token, urlRange?.start, urlRange?.end]
  );

  const ordered = useMemo(() => applyOrder(widgets, order), [widgets, order]);

  const persist = useCallback(
    (next: DashboardWidget[], ids: string[]) => {
      setOrder(ids);
      saveOrder(browserStorage(), storageKey, ids);
      onLayoutChange?.(ids, next);
    },
    [onLayoutChange, storageKey]
  );

  const onDrop = useCallback(
    (targetId: string) => {
      const dragId = draggedRef.current;
      setOverId(null);
      setDraggingId(null);
      if (!dragId || dragId === targetId) return;
      const next = reorderById(ordered, dragId, targetId);
      persist(next, next.map((widget) => widget.id));
    },
    [ordered, persist]
  );

  const changePeriod = (next: PeriodToken) => {
    if (periodSyncUrl) sync.setFilter("period", next);
    onPeriodChange?.(next, resolvePeriod(next, { start: urlRange?.start ?? null, end: urlRange?.end ?? null }));
  };

  return (
    <div
      className={cx("fc-dashboard", className)}
      data-fc="dashboard-grid"
      data-columns={cols}
      data-testid={testId}
      style={mergeStyle(
        {
          display: "flex",
          flexDirection: "column",
          gap: v("dashboard-gap"),
          background: v("dashboard-bg"),
        },
        style
      )}
    >
      <MotionStyles />
      {periodSelector ? (
        <div
          style={{
            display: "flex",
            alignItems: "center",
            flexWrap: "wrap",
            gap: v("dashboard-toolbar-gap"),
            justifyContent: "space-between",
          }}
        >
          <div role="group" aria-label="时间范围" style={{ display: "inline-flex", gap: 4, flexWrap: "wrap" }}>
            {PERIOD_OPTIONS.map((option) => {
              const active = token === option.value;
              return (
                <Button
                  key={option.value}
                  size="sm"
                  variant={active ? "primary" : "ghost"}
                  onClick={() => changePeriod(option.value)}
                  aria-pressed={active}
                  testId={testId ? `${testId}-period-${option.value}` : undefined}
                >
                  {option.label}
                </Button>
              );
            })}
          </div>
          <div style={{ display: "flex", alignItems: "center", gap: sp(0.5), color: v("kpi-label-color"), ...font("xs") }}>
            <Icon name="chevron-right" size={11} />
            {periodLabel(token)}：{formatRange(range)}
          </div>
        </div>
      ) : null}

      <div
        style={{
          display: "grid",
          gridTemplateColumns: `repeat(${cols}, minmax(0, 1fr))`,
          gap: gap ?? v("dashboard-gap"),
          alignItems: "start",
        }}
      >
        {ordered.map((widget) => (
          <WidgetSlot
            key={widget.id}
            widget={widget}
            colSpan={Math.min(normalizeSpan(widget.colSpan, 1, cols), cols)}
            rowSpan={normalizeSpan(widget.rowSpan, 1, 4)}
            period={range}
            reorderable={reorderable}
            dragging={draggingId === widget.id}
            dropTarget={overId === widget.id && draggingId !== widget.id}
            onDragStart={(id) => setDraggingId(id)}
            onDragOver={(id) => setOverId(id)}
            onDrop={onDrop}
            onDragEnd={() => {
              setDraggingId(null);
              setOverId(null);
            }}
          />
        ))}
      </div>
    </div>
  );
}

function formatRange(range: PeriodRange): string {
  const format = (iso: string) => iso.slice(0, 10);
  return `${format(range.start)} ~ ${format(range.end)}`;
}

export { periodRange as defaultPeriodRange };
