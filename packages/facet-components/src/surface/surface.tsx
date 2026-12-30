/**
 * `<Surface>` — one renderer for workbench / dashboard / entry / detail.
 *
 * Three hosts (壹座, FACET, embedded) draw the same surface from the same spec, so a
 * domain dashboard stops being a hand-written page and becomes data:
 *
 *   spec (ability binding) → <Surface> → DashboardGrid + KPIRow + <Chart>/<DataTable>
 *
 * Everything visual comes from `facet-components`; nothing here invents a control,
 * and no colour is written locally. A spec problem renders an honest error state
 * carrying the spec error code instead of a half-drawn page.
 */

import type { CSSProperties, ReactNode } from "react";

import { DataTable } from "../data-table/index";
import { DashboardGrid, KPIRow, type DashboardWidget, type KPIMetric } from "../dashboard-grid/index";
import { Button } from "../internal/button";
import { EmptyState, ErrorState } from "../ui-states/index";
import { Chart } from "../adapters/echarts/chart";
import { SurfaceSpecError, normalizeSurfaceSpec, surfaceWidgets } from "./spec.mjs";

export interface SurfaceAction {
  id: string;
  label: ReactNode;
  /** Ability that backs the action; authorisation reads this, not the label. */
  ability?: string;
  op?: string;
  variant?: "primary" | "secondary" | "ghost";
  disabled?: boolean;
}

export interface SurfaceWidgetState {
  loading?: boolean;
  error?: string | null;
  empty?: string | null;
}

export interface SurfaceSpec {
  id: string;
  kind: "workbench" | "dashboard" | "entry" | "detail";
  title: string;
  subtitle?: string;
  kpis?: KPIMetric[];
  actions?: SurfaceAction[];
  widgets?: Array<{
    id: string;
    kind: "chart" | "table" | "text";
    title?: ReactNode;
    span?: { col?: number; row?: number; minHeight?: number | string };
    source?: { ability: string; op: string; params?: Record<string, unknown> };
    chart?: Record<string, unknown>;
    columns?: Array<{ key: string; header: ReactNode; align?: "left" | "center" | "right"; mono?: boolean }>;
    rows?: Array<Record<string, unknown>>;
    rowKey?: string;
    text?: string;
    state?: SurfaceWidgetState;
    toolbar?: ReactNode;
  }>;
}

export interface SurfaceProps {
  spec: SurfaceSpec;
  /** Ability ids from `/api/ability-catalog`; present ⇒ unregistered bindings fail. */
  abilities?: readonly string[];
  onAction?: (action: SurfaceAction) => void;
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

function renderWidget(widget: SurfaceSpec["widgets"] extends Array<infer T> ? T : never): ReactNode {
  const state = widget.state ?? {};
  switch (widget.kind) {
    case "chart":
      return (
        <Chart
          {...(widget.chart as Record<string, never>)}
          loading={state.loading}
          error={state.error ?? null}
          empty={state.empty ?? null}
          testId={`surface-chart-${widget.id}`}
        />
      );
    case "table":
      return (
        <DataTable
          columns={(widget.columns ?? []) as never}
          data={(widget.rows ?? []) as never}
          rowKey={(row: Record<string, unknown>) => String(row[widget.rowKey ?? "id"] ?? "")}
          loading={state.loading}
          testId={`surface-table-${widget.id}`}
          emptyState={state.empty ? { title: state.empty } : undefined}
        />
      );
    case "text":
      return (
        <p style={{ margin: 0, color: "var(--fc-color-text-muted)", lineHeight: 1.7 }}>{widget.text}</p>
      );
    default:
      return <ErrorState message={`未知 widget 类型：${(widget as { kind?: string }).kind ?? "?"}`} code="WIDGET_KIND_UNKNOWN" />;
  }
}

export function Surface({ spec, abilities, onAction, className, style, testId = "facet-surface" }: SurfaceProps) {
  let validated: SurfaceSpec;
  try {
    validated = normalizeSurfaceSpec(spec, { abilities }) as SurfaceSpec;
  } catch (cause) {
    const error = cause as SurfaceSpecError;
    return (
      <div data-testid={testId} style={style} className={className}>
        <ErrorState message={error.message} code={error.code} />
      </div>
    );
  }

  const layout = surfaceWidgets(validated);
  const widgets: DashboardWidget[] = layout.map((item) => {
    const source = validated.widgets?.find((widget) => widget.id === item.id);
    return {
      ...item,
      component: () => (source ? renderWidget(source) : <EmptyState />),
      toolbar: source?.toolbar,
    };
  });

  return (
    <div data-testid={testId} data-surface-id={validated.id} data-surface-kind={validated.kind} style={style} className={className}>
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
          <div style={{ display: "flex", gap: 8 }}>
            {validated.actions.map((action) => (
              <Button
                key={action.id}
                variant={action.variant ?? "secondary"}
                disabled={action.disabled}
                onClick={() => onAction?.(action)}
                data-testid={`surface-action-${action.id}`}
              >
                {action.label}
              </Button>
            ))}
          </div>
        ) : null}
      </header>

      {validated.kpis?.length ? <div style={{ marginBottom: 16 }}><KPIRow metrics={validated.kpis} /></div> : null}

      {widgets.length ? <DashboardGrid widgets={widgets} testId={`${testId}-grid`} /> : null}
    </div>
  );
}
