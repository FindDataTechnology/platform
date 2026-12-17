// ToolBlock — the generic collapsible tool-call block, driven by injected
// props, never a store.
//
// Mirrors the generic branch of 壹座's `web/src/components/chat-kit/ToolBlock.tsx`.
// That component's host concerns are injected here instead of read:
//   - its store hooks (chat + preview) → `preview` action prop;
//   - its i18n hook → `labels`;
//   - `useToolAnnotation` fetch → host passes the localized label through
//     `renderName`;
//   - cron/delegate/question/action/input-request/zhiyu cards → the host
//     returns them from `renderSpecial` (they own their own store reads);
//   - produced-file resolution → host passes `preview`.
// The plan-count summary is likewise host-formatted, via `renderName`.
import { useId, type ReactNode } from "react";

export type ToolBlockState = "running" | "error" | "done";

/** The slice of a tool block this component renders. Opened structurally:
 *  hosts may carry more (connect panel, file refs) without the kit knowing. */
export interface ToolBlockLike {
  name: string;
  args?: unknown;
  state?: ToolBlockState;
  result?: unknown;
  partial?: unknown;
  open?: boolean;
  /** 该工具调用耗时（毫秒）。AI-native 会话要让人看见「这一步花了多久」，
   *  缺省不渲染——不编造耗时，也不显示 0。 */
  durationMs?: number;
}

export interface ToolBlockLabels {
  /** 耗时的展示模板，如 "{ms}ms"；缺省不显示。 */
  duration?: string;
  statusRunning: string;
  statusError: string;
  statusDone: string;
  input: string;
  partial: string;
  output: string;
  outputError: string;
}

const DEFAULT_LABELS: ToolBlockLabels = {
  statusRunning: "Running",
  statusError: "Error",
  statusDone: "Done",
  input: "Input",
  partial: "Partial",
  output: "Output",
  outputError: "Error output",
};

export interface ToolBlockPreview {
  label: string;
  onOpen: () => void;
}

export interface ToolBlockProps {
  block: ToolBlockLike;
  onToggle: () => void;
  labels?: Partial<ToolBlockLabels>;
  /** Replaces the default `<code>name</code>` summary line. Hosts use this for
   *  a localized annotation label or a plan-update count summary. */
  renderName?: (name: string) => ReactNode;
  /** Host-owned "open produced file" action, shown while expanded. */
  preview?: ToolBlockPreview | null;
  /** Host-owned content after the sections (e.g. connect guidance). */
  footer?: ReactNode;
  className?: string;
  /** Return a special-purpose card (cron/task/question/action…) to take over
   *  rendering entirely; return null to fall through to the generic block. */
  renderSpecial?: () => ReactNode | null;
}

function stringify(v: unknown): string {
  if (v == null) return "";
  if (typeof v === "string") return v;
  try {
    return JSON.stringify(v, null, 2);
  } catch {
    return String(v);
  }
}

export function ToolBlock({
  block,
  onToggle,
  labels,
  renderName,
  preview,
  footer,
  className = "",
  renderSpecial,
}: ToolBlockProps) {
  // Above the early return: hooks must run unconditionally.
  const bodyId = useId();
  const special = renderSpecial?.();
  if (special != null) return <>{special}</>;

  const l = { ...DEFAULT_LABELS, ...labels };
  const { name, args, state = "done", result, partial, open = false, durationMs } = block;
  const statusLabel = state === "running" ? l.statusRunning : state === "error" ? l.statusError : l.statusDone;

  return (
    <div
      className={`fd-tool ${className}`.trim()}
      data-testid="tool-block"
      data-tool-name={name}
      data-tool-state={state}
      data-open={open ? "true" : "false"}
    >
      <button
        type="button"
        onClick={onToggle}
        aria-expanded={open}
        aria-controls={bodyId}
        className="fd-tool-head"
      >
        <span className="fd-tool-caret" aria-hidden="true">
          ▸
        </span>
        <span className="fd-tool-name">{renderName ? renderName(name) : <code>{name}</code>}</span>
        <span className="fd-tool-status" data-state={state}>
          {statusLabel}
        </span>
        {typeof durationMs === "number" && Number.isFinite(durationMs) && durationMs >= 0 ? (
          <span className="fd-tool-duration" data-testid="tool-duration">
            {durationMs < 1000 ? `${Math.round(durationMs)}ms` : `${(durationMs / 1000).toFixed(1)}s`}
          </span>
        ) : null}
      </button>
      {open ? (
        <div id={bodyId} className="fd-tool-body">
          {preview ? (
            <button type="button" data-testid="tool-preview" onClick={preview.onOpen} className="fd-tool-preview">
              {preview.label}
            </button>
          ) : null}
          {args !== undefined && args !== null ? <Section label={l.input} body={stringify(args)} /> : null}
          {state === "running" && partial !== undefined ? (
            <Section label={l.partial} body={stringify(partial)} />
          ) : null}
          {state !== "running" && result !== undefined ? (
            <Section
              label={state === "error" ? l.outputError : l.output}
              body={stringify(result)}
              error={state === "error"}
            />
          ) : null}
          {footer}
        </div>
      ) : null}
    </div>
  );
}

function Section({ label, body, error }: { label: string; body: string; error?: boolean }) {
  return (
    <div className="fd-tool-section">
      <div className="fd-tool-section-label">{label}</div>
      <pre className={`fd-tool-pre ${error ? "fd-tool-pre-error" : ""}`.trim()}>{body}</pre>
    </div>
  );
}
