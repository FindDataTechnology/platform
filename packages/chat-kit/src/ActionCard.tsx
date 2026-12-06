// ActionCard — a gated action proposal, host-agnostic.
//
// Same rule as Composer/ChatHeader: the component never reads a host store,
// router or i18n singleton. The host injects the proposal, a transport that
// performs approve/reject, the labels, and a navigate callback. Rendering is
// pure structure; colors/typography come from the site's --fd-chat-* variables.
import { useState } from "react";
import type { ReactNode } from "react";

export interface UserFilledArg {
  key: string;
  label: string;
  kind: "url[]" | "text" | "boolean";
  required?: boolean;
}

export interface ActionProposal {
  proposalId: string;
  state: "pending" | "approved" | "executed" | "rejected" | "failed" | "expired";
  impact: string;
  risk: string;
  target: string;
  tier: string;
  userFilledArgs?: UserFilledArg[];
  resultSummary?: string | null;
}

export interface ActionFieldError {
  field: string;
  message: string;
}

/** Result of one approve/reject call, already parsed by the host. */
export interface ActionOutcome {
  ok: boolean;
  /** Terminal state the host observed (defaults: approve → executed, reject → rejected). */
  state?: ActionProposal["state"];
  resultSummary?: string | null;
  error?: string;
  /** Upstream field errors, rendered verbatim. */
  fields?: ActionFieldError[];
  /** Where to send the user when a credential was invalidated. */
  reconnectPath?: string;
  /** The server marked the proposal `failed` (400 validation stays pending). */
  failed?: boolean;
}

export interface ActionCardTransport {
  approve(proposalId: string, userArgs: Record<string, UserValue>): Promise<ActionOutcome>;
  reject(proposalId: string): Promise<ActionOutcome>;
}

export interface ActionCardLabels {
  pending?: string;
  states?: Partial<Record<ActionProposal["state"], string>>;
  confirm?: string;
  confirming?: string;
  cancel?: string;
  fillRequired?: string;
  failed?: string;
  result?: string;
  reconnect?: string;
  userFillTitle?: string;
  userFillHint?: string;
  /** Per-field label override; otherwise the field's own `label` is used. */
  fields?: Record<string, string>;
}

export interface ActionCardProps {
  proposal: ActionProposal;
  transport: ActionCardTransport;
  onNavigate?: (path: string) => void;
  onResolved?: (outcome: { state: ActionProposal["state"]; resultSummary?: string | null }) => void;
  labels?: ActionCardLabels;
  className?: string;
}

export type UserValue = string | boolean | string[];

const DEFAULT_LABELS: Required<Omit<ActionCardLabels, "states" | "fields">> = {
  pending: "Working on the action proposal…",
  confirm: "Confirm",
  confirming: "Confirming…",
  cancel: "Cancel",
  fillRequired: "Fill every required field first",
  failed: "The action failed",
  result: "No result returned",
  reconnect: "Reconnect credential",
  userFillTitle: "Details the model can't fill in",
  userFillHint: "These values are never taken from the model — type them yourself.",
};

const GLYPHS: Partial<Record<ActionProposal["state"], string>> = {
  pending: "◷",
  approved: "✓",
  executed: "✓",
  rejected: "✕",
  failed: "!",
  expired: "!",
};

function cx(...parts: Array<string | false | null | undefined>): string {
  return parts.filter(Boolean).join(" ");
}

function isFilled(field: UserFilledArg, v: UserValue | undefined): boolean {
  if (field.kind === "boolean") return v === true;
  if (field.kind === "url[]") return Array.isArray(v) && v.length > 0;
  return typeof v === "string" && v.trim().length > 0;
}

export function ActionCard({ proposal, transport, onNavigate, onResolved, labels, className = "" }: ActionCardProps) {
  const [state, setState] = useState<ActionProposal["state"]>(proposal.state ?? "pending");
  const [summary, setSummary] = useState<string | null>(proposal.resultSummary ?? null);
  const [error, setError] = useState<string | null>(null);
  const [fields, setFields] = useState<ActionFieldError[]>([]);
  const [connectPath, setConnectPath] = useState<string | null>(null);
  const [busy, setBusy] = useState<"approve" | "reject" | null>(null);
  const [values, setValues] = useState<Record<string, UserValue>>({});

  const l = { ...DEFAULT_LABELS, ...labels };
  const schema = proposal.userFilledArgs ?? [];
  const ready = schema.every((f) => !f.required || isFilled(f, values[f.key]));
  const risk = proposal.risk ?? "read";
  const tier = proposal.tier ?? "auto";

  const finish = (next: ActionProposal["state"], resultSummary?: string | null) => {
    setState(next);
    onResolved?.({ state: next, resultSummary });
  };

  const approve = async () => {
    if (!ready || busy) return;
    setBusy("approve");
    setError(null);
    setFields([]);
    try {
      const userArgs: Record<string, UserValue> = {};
      for (const f of schema) if (values[f.key] !== undefined) userArgs[f.key] = values[f.key];
      const out = await transport.approve(proposal.proposalId, userArgs);
      if (out.ok) {
        setSummary(out.resultSummary ?? null);
        finish(out.state ?? "executed", out.resultSummary ?? null);
        return;
      }
      setError(out.error ?? l.failed);
      if (out.fields) setFields(out.fields);
      if (out.reconnectPath) setConnectPath(out.reconnectPath);
      if (out.failed) finish("failed", out.error ?? null);
    } catch (err) {
      setError(err instanceof Error ? err.message : l.failed);
    } finally {
      setBusy(null);
    }
  };

  const reject = async () => {
    if (busy) return;
    setBusy("reject");
    try {
      const out = await transport.reject(proposal.proposalId);
      if (out.ok) finish(out.state ?? "rejected", out.resultSummary ?? null);
      else setError(out.error ?? l.failed);
    } catch (err) {
      setError(err instanceof Error ? err.message : l.failed);
    } finally {
      setBusy(null);
    }
  };

  const stateLabel = labels?.states?.[state] ?? state;

  return (
    <div
      data-testid={`action-card-${state}`}
      data-proposal-id={proposal.proposalId}
      className={cx("fd-action-card", `fd-action-card-${state}`, className)}
    >
      <div className="fd-action-card-head">
        <span aria-hidden="true">{GLYPHS[state] ?? null}</span>
        <span className="fd-action-card-state">{stateLabel}</span>
        <span className="fd-action-card-risk" data-risk={risk}>
          {risk}
        </span>
        <span className="fd-action-card-target">{proposal.target}</span>
      </div>
      <p className="fd-action-card-impact">{proposal.impact}</p>

      {state === "pending" && (
        <>
          <div className="fd-action-card-meta">
            <span>{tier}</span>
            <span aria-hidden="true">•</span>
            <span>ID: {proposal.proposalId.slice(0, 8)}…</span>
          </div>

          {schema.length > 0 && (
            <fieldset data-testid="action-user-fill" className="fd-action-user-fill">
              <legend>{l.userFillTitle}</legend>
              <p>{l.userFillHint}</p>
              {schema.map((f) => (
                <UserField
                  key={f.key}
                  field={f}
                  label={labels?.fields?.[f.key] ?? f.label}
                  value={values[f.key]}
                  onChange={(v) => setValues((s) => ({ ...s, [f.key]: v }))}
                />
              ))}
            </fieldset>
          )}

          {error && (
            <p data-testid="action-card-error" className="fd-action-card-error">
              {error}
            </p>
          )}

          <div className="fd-action-card-actions">
            <button
              type="button"
              data-testid="action-confirm"
              onClick={approve}
              disabled={!ready || busy !== null}
              title={ready ? undefined : l.fillRequired}
            >
              {busy === "approve" ? l.confirming : l.confirm}
            </button>
            <button type="button" data-testid="action-cancel" onClick={reject} disabled={busy !== null}>
              {l.cancel}
            </button>
            {!ready && schema.length > 0 && <span>{l.fillRequired}</span>}
          </div>
        </>
      )}

      {state !== "pending" && (
        <div className="fd-action-card-result">
          {summary && (state === "executed" || state === "approved") && (
            <p data-testid="action-card-summary">{summary}</p>
          )}
          {error && (
            <p data-testid="action-card-error" className="fd-action-card-error">
              {error}
            </p>
          )}
          {fields.length > 0 && (
            <ul data-testid="action-card-fields">
              {fields.map((fe) => (
                <li key={`${fe.field}:${fe.message}`}>
                  <span className="fd-action-card-field-name">{fe.field}</span>: {fe.message}
                </li>
              ))}
            </ul>
          )}
          {connectPath && onNavigate && (
            <button type="button" data-testid="action-card-reconnect" onClick={() => onNavigate(connectPath)}>
              {l.reconnect}
            </button>
          )}
          {!summary && !error && <span>{l.result}</span>}
        </div>
      )}
    </div>
  );
}

function UserField({
  field,
  label,
  value,
  onChange,
}: {
  field: UserFilledArg;
  label: string;
  value: UserValue | undefined;
  onChange: (v: UserValue) => void;
}): ReactNode {
  const id = `uf-${field.key}`;
  const required = field.required ? <span aria-hidden="true"> *</span> : null;
  if (field.kind === "boolean") {
    return (
      <label htmlFor={id} className="fd-action-field">
        <input
          id={id}
          type="checkbox"
          data-testid={`action-field-${field.key}`}
          checked={value === true}
          onChange={(e) => onChange(e.target.checked)}
        />
        <span>
          {label}
          {required}
        </span>
      </label>
    );
  }
  if (field.kind === "url[]") {
    return (
      <label htmlFor={id} className="fd-action-field">
        <span>
          {label}
          {required}
        </span>
        <textarea
          id={id}
          data-testid={`action-field-${field.key}`}
          rows={2}
          value={Array.isArray(value) ? value.join("\n") : ""}
          onChange={(e) =>
            onChange(
              e.target.value
                .split(/\r?\n/)
                .map((s) => s.trim())
                .filter(Boolean),
            )
          }
        />
      </label>
    );
  }
  return (
    <label htmlFor={id} className="fd-action-field">
      <span>
        {label}
        {required}
      </span>
      <input
        id={id}
        type="text"
        data-testid={`action-field-${field.key}`}
        value={typeof value === "string" ? value : ""}
        onChange={(e) => onChange(e.target.value)}
      />
    </label>
  );
}
