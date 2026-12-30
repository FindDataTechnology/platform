/**
 * Provider renderers — a provider view-model in, DOM out.
 *
 * Every provider shares the same tri-state shell (`LoadingState` / `ErrorState` /
 * `EmptyState` from ui-states) so a failed widget never paints as zeros. Colours and
 * spacing come only from `--fc-*` variables with host-safe fallbacks.
 */

import type { CSSProperties, ReactNode } from "react";

import { Button } from "../internal/button";
import { EmptyState, ErrorState, LoadingState } from "../ui-states/index";
import type { ProviderView } from "../spec/registry";

const MUTED = "var(--fc-color-text-muted, #6b7280)";
const TEXT = "var(--fc-color-text, #111827)";
const BORDER = "var(--fc-color-border, #e5e7eb)";
const SURFACE = "var(--fc-color-surface-raised, transparent)";
const RADIUS = "var(--fc-radius-sm, 6px)";
const SMALL = "var(--fc-font-size-sm, 13px)";
const XS = "var(--fc-font-size-xs, 12px)";

function toneColor(tone: string): string {
  switch (tone) {
    case "ok":
    case "healthy":
    case "success":
    case "up":
      return "var(--fc-color-success, #16a34a)";
    case "warn":
    case "warning":
    case "degraded":
      return "var(--fc-color-warning, #d97706)";
    case "error":
    case "failed":
    case "down":
    case "critical":
      return "var(--fc-error-color, #dc2626)";
    default:
      return MUTED;
  }
}

function Shell({ children, testId }: { children: ReactNode; testId?: string }) {
  return (
    <div data-fc="workbench-provider" data-testid={testId} style={{ display: "flex", flexDirection: "column", gap: 8 }}>
      {children}
    </div>
  );
}

function TimelineBody({ view }: { view: ProviderView }) {
  const items = (view.items as Array<{ id: string; time: string; title: string; detail: string; tone: string }>) ?? [];
  return (
    <ol data-fc="timeline" style={{ listStyle: "none", margin: 0, padding: 0, display: "flex", flexDirection: "column", gap: 10 }}>
      {items.map((item) => (
        <li key={item.id} data-tone={item.tone} style={{ display: "flex", gap: 10, alignItems: "flex-start" }}>
          <span
            aria-hidden="true"
            style={{ width: 8, height: 8, borderRadius: 999, marginTop: 6, flex: "0 0 auto", background: toneColor(item.tone) }}
          />
          <div style={{ minWidth: 0 }}>
            <div style={{ fontSize: XS, color: MUTED }}>{item.time || "—"}</div>
            <div style={{ fontSize: SMALL, color: TEXT, fontWeight: 500 }}>{item.title}</div>
            {item.detail ? <div style={{ fontSize: XS, color: MUTED }}>{item.detail}</div> : null}
          </div>
        </li>
      ))}
    </ol>
  );
}

function StatusGridBody({ view }: { view: ProviderView }) {
  const items = (view.items as Array<{ id: string; name: string; status: string; detail: string }>) ?? [];
  return (
    <div data-fc="status-grid" style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(150px, 1fr))", gap: 8 }}>
      {items.map((item) => (
        <div
          key={item.id}
          data-status={item.status}
          style={{ border: `1px solid ${BORDER}`, borderRadius: RADIUS, padding: "8px 10px", background: SURFACE, minWidth: 0 }}
        >
          <div style={{ fontSize: SMALL, color: TEXT, fontWeight: 500, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
            {item.name}
          </div>
          <div style={{ fontSize: XS, color: toneColor(item.status), marginTop: 2 }}>{item.status}</div>
          {item.detail ? <div style={{ fontSize: XS, color: MUTED, marginTop: 2 }}>{item.detail}</div> : null}
        </div>
      ))}
    </div>
  );
}

function LogViewerBody({ view }: { view: ProviderView }) {
  const lines = (view.lines as string[]) ?? [];
  return (
    <pre
      data-fc="log-viewer"
      style={{
        margin: 0,
        padding: 10,
        maxHeight: 260,
        overflow: "auto",
        background: "var(--fc-color-surface-muted, #f9fafb)",
        border: `1px solid ${BORDER}`,
        borderRadius: RADIUS,
        fontSize: XS,
        lineHeight: 1.6,
        color: TEXT,
        whiteSpace: "pre-wrap",
        wordBreak: "break-word",
      }}
    >
      {lines.join("\n")}
    </pre>
  );
}

function GraphBody({ view }: { view: ProviderView }) {
  const nodes = (view.nodes as Array<{ id: string; label: string }>) ?? [];
  const edges = (view.edges as Array<{ from: string; to: string; label: string }>) ?? [];
  return (
    <div data-fc="graph" style={{ display: "flex", flexDirection: "column", gap: 10 }}>
      <div style={{ display: "flex", flexWrap: "wrap", gap: 6 }}>
        {nodes.map((node) => (
          <span
            key={node.id}
            data-node-id={node.id}
            style={{ border: `1px solid ${BORDER}`, borderRadius: 999, padding: "2px 10px", fontSize: XS, color: TEXT, background: SURFACE }}
          >
            {node.label}
          </span>
        ))}
      </div>
      {edges.length ? (
        <ul style={{ listStyle: "none", margin: 0, padding: 0, display: "flex", flexDirection: "column", gap: 4 }}>
          {edges.map((edge) => (
            <li key={`${edge.from}-${edge.to}-${edge.label ?? ""}`} style={{ fontSize: XS, color: MUTED }}>
              {edge.from} → {edge.to}
              {edge.label ? ` · ${edge.label}` : ""}
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}

type ActionFormAction = { id: string; ability: string; op: string; gate: string; confirm?: boolean; label?: string };

function ActionFormBody({ view, onAction }: { view: ProviderView; onAction?: (action: ActionFormAction, values: Record<string, string>) => void }) {
  const fields = (view.fields as Array<{ name: string; label: string; kind: string; required: boolean; placeholder: string; options?: string[]; value?: string }>) ?? [];
  const action = view.action as ActionFormAction | undefined;
  const values = (view.values as Record<string, string>) ?? {};
  const state = new Map<string, string>(Object.entries(values));
  const formId = `wb-form-${action?.id ?? "action"}`;
  return (
    <form
      data-fc="action-form"
      id={formId}
      onSubmit={(event) => {
        event.preventDefault();
        onAction?.(action ?? { id: "action", ability: "", op: "", gate: "dashboard.run" }, Object.fromEntries(state));
      }}
      style={{ display: "flex", flexDirection: "column", gap: 8 }}
    >
      {fields.map((field) => (
        <label key={field.name} style={{ display: "flex", flexDirection: "column", gap: 4, fontSize: XS, color: MUTED }}>
          <span>
            {field.label}
            {field.required ? " *" : ""}
          </span>
          {field.kind === "select" && Array.isArray(field.options) ? (
            <select
              name={field.name}
              required={field.required}
              defaultValue={values[field.name] ?? ""}
              onChange={(event) => state.set(field.name, event.target.value)}
              style={{ border: `1px solid ${BORDER}`, borderRadius: RADIUS, padding: "6px 8px", fontSize: SMALL, color: TEXT, background: SURFACE }}
            >
              {field.options.map((option) => (
                <option key={option} value={option}>
                  {option}
                </option>
              ))}
            </select>
          ) : (
            <input
              name={field.name}
              type={field.kind === "number" ? "number" : "text"}
              required={field.required}
              placeholder={field.placeholder || undefined}
              defaultValue={values[field.name] ?? ""}
              onChange={(event) => state.set(field.name, event.target.value)}
              style={{ border: `1px solid ${BORDER}`, borderRadius: RADIUS, padding: "6px 8px", fontSize: SMALL, color: TEXT, background: SURFACE }}
            />
          )}
        </label>
      ))}
      <div>
        <Button type="submit" variant="primary" size="sm" data-testid={`workbench-action-form-${action?.id ?? "submit"}`}>
          {action?.label ?? "提交"}
        </Button>
      </div>
    </form>
  );
}

function IframeBody({ view }: { view: ProviderView }) {
  return (
    <iframe
      data-fc="iframe-widget"
      title={(view as { title?: string }).title ?? "embedded"}
      src={String(view.url)}
      style={{ width: "100%", height: 320, border: `1px solid ${BORDER}`, borderRadius: RADIUS, background: SURFACE }}
    />
  );
}

export interface ProviderBodyProps {
  view: ProviderView;
  testId?: string;
  onAction?: (action: ActionFormAction, values: Record<string, string>) => void;
}

/** Render one provider view-model through the shared tri-state shell. */
export function ProviderBody({ view, testId, onAction }: ProviderBodyProps): ReactNode {
  if (view.status === "loading") {
    return (
      <Shell testId={testId}>
        <LoadingState type="card" rows={3} label="加载中…" />
      </Shell>
    );
  }
  if (view.status === "error") {
    return (
      <Shell testId={testId}>
        <ErrorState message={String(view.reason ?? "加载失败")} code={view.code ? String(view.code) : undefined} compact />
      </Shell>
    );
  }
  if (view.status === "empty") {
    return (
      <Shell testId={testId}>
        <EmptyState title={String(view.reason ?? "暂无数据")} size="sm" />
      </Shell>
    );
  }
  switch (view.type) {
    case "timeline":
      return <TimelineBody view={view} />;
    case "status-grid":
      return <StatusGridBody view={view} />;
    case "log-viewer":
      return <LogViewerBody view={view} />;
    case "graph":
      return <GraphBody view={view} />;
    case "action-form":
      return <ActionFormBody view={view} onAction={onAction} />;
    case "iframe":
      return <IframeBody view={view} />;
    default:
      return <ErrorState message={`未知 provider 类型：${view.type}`} code="PROVIDER_UNKNOWN" compact />;
  }
}

export const PROVIDER_STYLE_HINTS: CSSProperties = { display: "flex", flexDirection: "column", gap: 8 };
