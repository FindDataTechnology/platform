// ControlStrip — the composer's single runtime-configuration row, host-agnostic.
//
// Same rule as Composer/ChatHeader/ActionCard: the component never reads a host
// store, router, i18n singleton or icon package. The host injects the projected
// runtime state (`controller`), a `send` that accepts the messages this row
// emits, the composer's attach/commands/voice callbacks, and the labels.
//
// Two clusters:
//   left  (context)  : the `+` menu (attach / voice file / commands) and the
//                      permission preset chip
//   right (runtime)  : websearch gate, context meter, model, effort, the `⋯`
//                      overflow (workspace), and the host's `trailing` control.
//
// No optimistic local state: a control renders what the controller says the
// runtime IS. The host owns the runtime; this row reports and requests.

import { useEffect, useRef, useState } from "react";
import type { ReactNode } from "react";

export interface ControlStripModel {
  id: string;
  provider?: string;
  contextWindow?: number;
  reasoningEfforts?: readonly string[];
}

export type ControlStripPendingKind = "model" | "effort" | "workspace" | "preset" | "agent";

/** The runtime-config projection a host supplies. Fields mirror 壹座's
 *  ConversationController runtime half; values stay in the form the host has. */
export interface ControlStripController {
  status: string;
  models: readonly ControlStripModel[];
  currentModel: string | null;
  currentEffort: string | null;
  currentWorkspace: string | null;
  workspaceRecents: readonly string[];
  pendingConfig: ControlStripPendingKind | null;
  setPendingConfig: (kind: ControlStripPendingKind) => void;
  isStreaming: boolean;
  hasTurns: boolean;
  ctxTokens: number;
  permissionOptions: readonly { name: string; label: string; description?: string | null }[];
  currentPermission: string | null;
  userBindings: { model: { source: string } | null } | null;
  /** Truthiness only: the host projects its pending saved profile to a flag. */
  runtimePending: boolean;
  liveControl: { modelSet: boolean; toolGate: boolean };
  websearchEnabled: boolean;
  ssoConfigured: boolean;
  savePersonalModel: (provider: string, id: string) => Promise<{ pending?: boolean }>;
}

/** The messages this row emits. A host's wider union is assignable to `send`. */
export type ControlStripMessage =
  | { type: "set_workspace"; path: string }
  | { type: "set_permission"; name: string; acknowledge?: boolean }
  | { type: "set_tool_gate"; server: "websearch"; enabled: boolean }
  | { type: "set_model"; id: string }
  | { type: "set_effort"; effort: string };

export interface ControlStripLabels {
  add: string;
  attach: string;
  voiceFile: string;
  commands: string;
  permission: string;
  permissionUnset: string;
  permissionCustom: string;
  /** Localized label/description for known permission presets. */
  permissions: Partial<Record<string, { label: string; description?: string }>>;
  fullAccessTitle: string;
  fullAccessBody: string;
  fullAccessAcknowledge: string;
  fullAccessConfirm: string;
  cancel: string;
  confirm: string;
  websearch: string;
  websearchHint: string;
  ctx: (pct: number) => string;
  ctxHint: (v: { tokens: string; window: string }) => string;
  model: string;
  modelUnset: string;
  effort: string;
  effortDefault: string;
  more: string;
  workspace: string;
  workspaceAdvanced: string;
  workspaceRecents: string;
  workspacePlaceholder: string;
  workspaceBrowse: string;
  workspaceAbsolute: string;
  workspaceConfirm: (path: string) => { title: string; body: string };
  saveAsMyModel: string;
  myModel: string;
  globalSource: string;
  signIn: string;
  pending: string;
  saved: string;
}

const DEFAULT_LABELS: ControlStripLabels = {
  add: "Add",
  attach: "Attach file",
  voiceFile: "Voice file",
  commands: "Commands",
  permission: "Permission",
  permissionUnset: "Permission unset",
  permissionCustom: "Custom",
  permissions: {
    "read-only": { label: "Read only", description: "Read files, no writes" },
    "workspace-write": { label: "Workspace write", description: "Write inside the workspace" },
    "danger-full-access": { label: "Full access", description: "No sandbox, no approval prompts" },
  },
  fullAccessTitle: "Enable full access?",
  fullAccessBody: "This disables the sandbox and approval prompts for the shared runtime.",
  fullAccessAcknowledge: "I understand the risk",
  fullAccessConfirm: "Enable full access",
  cancel: "Cancel",
  confirm: "Confirm",
  websearch: "Search",
  websearchHint: "Allow web search for this conversation",
  ctx: (pct) => `${pct}%`,
  ctxHint: (v) => `${v.tokens} / ${v.window} tokens`,
  model: "Model",
  modelUnset: "No model",
  effort: "Reasoning effort",
  effortDefault: "Default",
  more: "More",
  workspace: "Workspace",
  workspaceAdvanced: "Advanced",
  workspaceRecents: "Recent",
  workspacePlaceholder: "Absolute path",
  workspaceBrowse: "Browse…",
  workspaceAbsolute: "Enter an absolute path",
  workspaceConfirm: (path) => ({
    title: "Switch workspace?",
    body: `The transcript references files under the current workspace. Switching to ${path} may leave them unresolved.`,
  }),
  saveAsMyModel: "Save as my model",
  myModel: "My model",
  globalSource: "Global default",
  signIn: "Sign in",
  pending: "Applying…",
  saved: "Saved",
};

export interface ControlStripProps {
  controller: ControlStripController;
  send: (m: ControlStripMessage) => void;
  /** Inserts "/" into the composer, opening the host's command picker. */
  onOpenCommands: () => void;
  /** Opens the composer's own file picker. */
  onAttach: () => void;
  /** Opens the composer's audio-file picker; absent → no voice entry. */
  onVoiceFile?: () => void;
  /** Electron-style native folder picker; absent → path input only. */
  pickWorkdir?: () => Promise<string | null>;
  /** Navigate to the host's sign-in page (optional SSO). */
  onSignIn?: () => void;
  /** The send/stop control, rendered as the row's rightmost element. */
  trailing?: ReactNode;
  labels?: Partial<ControlStripLabels>;
}

// Glyphs, not icons: the kit ships no icon dependency (see UserTurn/ToolBlock).
const GLYPH = {
  plus: "+",
  permission: "⛨",
  websearch: "◐",
  model: "✦",
  effort: "⊟",
  more: "⋯",
  folder: "▸",
  caret: "▾",
  spinner: "◌",
} as const;

function cx(...parts: Array<string | false | null | undefined>): string {
  return parts.filter(Boolean).join(" ");
}

// Shared popover shell. Dismisses on outside click, Escape, and selection.
function StripMenu({
  label,
  value,
  icon,
  pending,
  disabled,
  testId,
  className,
  children,
}: {
  label: string;
  value?: string;
  icon: ReactNode;
  pending?: boolean;
  disabled?: boolean;
  testId: string;
  className?: string;
  children: (close: () => void) => ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false);
    };
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  return (
    <div ref={ref} className={cx("fd-strip-menu", className)}>
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        disabled={disabled}
        aria-label={label}
        title={label}
        aria-haspopup="menu"
        aria-expanded={open}
        data-testid={testId}
        data-pending={pending ? "true" : undefined}
        data-open={open ? "true" : undefined}
        className="fd-strip-trigger"
      >
        {pending ? <span className="fd-strip-spin" aria-hidden="true">{GLYPH.spinner}</span> : icon}
        {value !== undefined && <span className="fd-strip-value">{value}</span>}
        {value !== undefined && <span className="fd-strip-caret" aria-hidden="true">{GLYPH.caret}</span>}
      </button>
      {open && (
        <div role="menu" data-testid={`${testId}-menu`} className="fd-strip-popover">
          {children(() => setOpen(false))}
        </div>
      )}
    </div>
  );
}

function MenuItem({
  active,
  disabled,
  onClick,
  primary,
  secondary,
  badge,
  testId = "strip-menu-item",
}: {
  active?: boolean;
  disabled?: boolean;
  onClick: () => void;
  primary: string;
  secondary?: string;
  badge?: ReactNode;
  testId?: string;
}) {
  return (
    <button
      type="button"
      role="menuitemradio"
      aria-checked={!!active}
      disabled={disabled}
      onClick={onClick}
      data-testid={testId}
      data-active={active ? "true" : undefined}
      className="fd-strip-item"
    >
      <span className="fd-strip-item-primary">
        <span className="fd-strip-item-name">{primary}</span>
        {badge}
      </span>
      {secondary && <span className="fd-strip-item-secondary">{secondary}</span>}
    </button>
  );
}

function SectionLabel({ children }: { children: ReactNode }) {
  return <div className="fd-strip-section">{children}</div>;
}

// The project name a workspace path shows as: its basename.
const projectBasename = (p: string) => p.split(/[/\\]/).filter(Boolean).pop() || p;

// The full-access risk gate. Nothing is sent until acknowledged + confirmed.
function FullAccessDialog({
  open,
  labels: l,
  onClose,
  onConfirm,
}: {
  open: boolean;
  labels: ControlStripLabels;
  onClose: () => void;
  onConfirm: () => void;
}) {
  const [ack, setAck] = useState(false);

  useEffect(() => {
    if (open) setAck(false);
  }, [open]);

  if (!open) return null;

  return (
    <div className="fd-strip-overlay">
      <div
        className="fd-strip-dialog"
        data-testid="full-access-dialog"
        role="dialog"
        aria-modal="true"
        aria-label={l.fullAccessTitle}
      >
        <h2 className="fd-strip-dialog-title">{l.fullAccessTitle}</h2>
        <p className="fd-strip-dialog-body">{l.fullAccessBody}</p>
        <label className="fd-strip-dialog-ack">
          <input
            type="checkbox"
            checked={ack}
            onChange={(e) => setAck(e.target.checked)}
            data-testid="full-access-ack"
          />
          <span>{l.fullAccessAcknowledge}</span>
        </label>
        <div className="fd-strip-dialog-actions">
          <button type="button" onClick={onClose} data-testid="full-access-cancel" className="fd-strip-button">
            {l.cancel}
          </button>
          <button
            type="button"
            disabled={!ack}
            onClick={onConfirm}
            data-testid="full-access-confirm"
            className="fd-strip-button fd-strip-button-danger"
          >
            {l.fullAccessConfirm}
          </button>
        </div>
      </div>
    </div>
  );
}

export function ControlStrip({
  controller,
  send,
  onOpenCommands,
  onAttach,
  onVoiceFile,
  pickWorkdir,
  onSignIn,
  trailing,
  labels,
}: ControlStripProps) {
  const l: ControlStripLabels = { ...DEFAULT_LABELS, ...labels };
  const {
    status,
    models,
    currentModel,
    currentEffort,
    currentWorkspace,
    workspaceRecents,
    pendingConfig,
    setPendingConfig,
    isStreaming,
    hasTurns,
    ctxTokens,
    permissionOptions,
    currentPermission,
    userBindings,
    runtimePending,
    liveControl,
    websearchEnabled,
    ssoConfigured,
    savePersonalModel,
  } = controller;

  const [bindingMsg, setBindingMsg] = useState<string | null>(null);
  const [bindingError, setBindingError] = useState<string | null>(null);
  const [confirmingFullAccess, setConfirmingFullAccess] = useState(false);

  const saveAsMyModel = async () => {
    const m = models.find((x) => x.id === currentModel);
    if (!m) return;
    setBindingMsg(null);
    setBindingError(null);
    try {
      const res = await savePersonalModel(m.provider ?? "", m.id);
      setBindingMsg(res.pending ? l.pending : l.saved);
    } catch (e) {
      setBindingError((e as Error).message);
    }
  };

  const [pathDraft, setPathDraft] = useState("");
  const [pathError, setPathError] = useState<string | null>(null);

  const disabled =
    status !== "connected" ||
    pendingConfig !== null ||
    (!liveControl.modelSet && isStreaming);

  const contextWindow = models.find((m) => m.id === currentModel)?.contextWindow ?? 0;
  const ctxPct =
    contextWindow > 0 && ctxTokens > 0 ? Math.min(100, Math.round((ctxTokens / contextWindow) * 100)) : 0;

  const efforts = models.find((m) => m.id === currentModel)?.reasoningEfforts ?? [];

  const [wsConfirm, setWsConfirm] = useState<{ path: string; close: () => void } | null>(null);
  const switchWorkspace = (path: string, close: () => void) => {
    const next = path.trim();
    if (!next) return;
    if (!next.startsWith("/") && !/^[A-Za-z]:[\\/]/.test(next)) {
      setPathError(l.workspaceAbsolute);
      return;
    }
    if (next === currentWorkspace) {
      close();
      return;
    }
    if (hasTurns) {
      setWsConfirm({ path: next, close });
      return;
    }
    setPathError(null);
    setPathDraft("");
    setPendingConfig("workspace");
    send({ type: "set_workspace", path: next });
    close();
  };

  const canPickNative = typeof pickWorkdir === "function";
  const browseWorkspace = async (close: () => void) => {
    if (!pickWorkdir) return;
    const picked = await pickWorkdir();
    if (picked) switchWorkspace(picked, close);
  };

  const permissionLabel = (name: string | null) => {
    if (!name) return l.permissionUnset;
    if (name === "custom") return l.permissionCustom;
    return l.permissions[name]?.label ?? name;
  };

  const choosePermission = (name: string, close: () => void) => {
    close();
    if (name === currentPermission) return;
    if (name === "danger-full-access") {
      setConfirmingFullAccess(true);
      return;
    }
    send({ type: "set_permission", name });
  };

  const wsText = wsConfirm ? l.workspaceConfirm(wsConfirm.path) : null;

  return (
    <div className="fd-strip" data-testid="composer-control-strip">
      {/* ── Left cluster: context and input affordances ─────────────────── */}
      <div className="fd-strip-cluster">
        <StripMenu label={l.add} icon={<span aria-hidden="true">{GLYPH.plus}</span>} disabled={disabled} testId="strip-plus">
          {(close) => (
            <div className="fd-strip-list">
              <MenuItem
                testId="composer-attach"
                primary={l.attach}
                onClick={() => {
                  close();
                  onAttach();
                }}
              />
              {onVoiceFile && (
                <MenuItem
                  testId="composer-voice-file"
                  primary={l.voiceFile}
                  onClick={() => {
                    close();
                    onVoiceFile();
                  }}
                />
              )}
              <MenuItem
                testId="strip-commands"
                primary={l.commands}
                onClick={() => {
                  close();
                  onOpenCommands();
                }}
              />
            </div>
          )}
        </StripMenu>

        {permissionOptions.length > 0 && (
          <StripMenu
            label={l.permission}
            value={permissionLabel(currentPermission)}
            icon={<span aria-hidden="true">{GLYPH.permission}</span>}
            disabled={status !== "connected" || isStreaming}
            testId="strip-permission"
          >
            {(close) => (
              <div className="fd-strip-list fd-strip-scroll">
                {permissionOptions.map((o) => (
                  <MenuItem
                    key={o.name}
                    active={o.name === currentPermission}
                    primary={l.permissions[o.name]?.label ?? o.label}
                    secondary={l.permissions[o.name]?.description ?? o.description ?? undefined}
                    onClick={() => choosePermission(o.name, close)}
                  />
                ))}
              </div>
            )}
          </StripMenu>
        )}
      </div>

      {/* ── Right cluster: runtime configuration, then send/stop ────────── */}
      <div className="fd-strip-cluster fd-strip-cluster-end">
        {liveControl.toolGate && (
          <button
            type="button"
            onClick={() => send({ type: "set_tool_gate", server: "websearch", enabled: !websearchEnabled })}
            aria-pressed={websearchEnabled}
            data-testid="strip-websearch"
            data-enabled={websearchEnabled ? "true" : "false"}
            title={l.websearchHint}
            className="fd-strip-chip fd-strip-narrow-hide"
          >
            <span aria-hidden="true">{GLYPH.websearch}</span>
            {l.websearch}
          </button>
        )}

        {ctxPct > 0 && (
          <span
            data-testid="strip-context-meter"
            title={l.ctxHint({ tokens: ctxTokens.toLocaleString(), window: contextWindow.toLocaleString() })}
            className="fd-strip-meter fd-strip-narrow-hide"
          >
            <span className="fd-strip-meter-track">
              <span className="fd-strip-meter-fill" data-level={ctxPct >= 90 ? "high" : ctxPct >= 70 ? "warn" : "ok"} style={{ width: `${ctxPct}%` }} />
            </span>
            {l.ctx(ctxPct)}
          </span>
        )}

        <StripMenu
          label={l.model}
          value={currentModel || l.modelUnset}
          icon={<span aria-hidden="true">{GLYPH.model}</span>}
          pending={pendingConfig === "model"}
          disabled={disabled || models.length === 0}
          testId="strip-model"
        >
          {(close) => (
            <div className="fd-strip-list fd-strip-scroll">
              {userBindings ? (
                currentModel && (
                  <div className="fd-strip-binding">
                    <button type="button" data-testid="strip-save-model" onClick={saveAsMyModel} className="fd-strip-link">
                      {l.saveAsMyModel}
                    </button>
                    {userBindings.model && (
                      <div className="fd-strip-hint" data-testid="strip-model-source">
                        {userBindings.model.source === "personal" ? l.myModel : l.globalSource}
                      </div>
                    )}
                    {runtimePending && (
                      <div className="fd-strip-hint fd-strip-hint-warn" data-testid="strip-model-pending">
                        {l.pending}
                      </div>
                    )}
                    {bindingMsg && <div className="fd-strip-hint">{bindingMsg}</div>}
                    {bindingError && <div className="fd-strip-hint fd-strip-hint-error">{bindingError}</div>}
                  </div>
                )
              ) : (
                ssoConfigured &&
                onSignIn && (
                  <div className="fd-strip-binding">
                    <button type="button" data-testid="strip-model-signin" onClick={onSignIn} className="fd-strip-link">
                      {l.signIn}
                    </button>
                  </div>
                )
              )}
              {models.map((m) => (
                <MenuItem
                  key={m.id}
                  active={m.id === currentModel}
                  primary={m.id}
                  secondary={m.provider}
                  onClick={() => {
                    close();
                    if (m.id === currentModel) return;
                    if (!liveControl.modelSet) setPendingConfig("model");
                    send({ type: "set_model", id: m.id });
                  }}
                />
              ))}
            </div>
          )}
        </StripMenu>

        {efforts.length > 0 && (
          <StripMenu
            label={l.effort}
            value={currentEffort || l.effortDefault}
            icon={<span aria-hidden="true">{GLYPH.effort}</span>}
            pending={pendingConfig === "effort"}
            disabled={disabled}
            testId="strip-effort"
            className="fd-strip-narrow-hide"
          >
            {(close) => (
              <div className="fd-strip-list">
                {efforts.map((e) => (
                  <MenuItem
                    key={e}
                    active={e === currentEffort}
                    primary={e}
                    onClick={() => {
                      close();
                      if (e === currentEffort) return;
                      setPendingConfig("effort");
                      send({ type: "set_effort", effort: e });
                    }}
                  />
                ))}
              </div>
            )}
          </StripMenu>
        )}

        <StripMenu
          label={l.more}
          icon={<span aria-hidden="true">{GLYPH.more}</span>}
          pending={pendingConfig === "workspace"}
          disabled={disabled}
          testId="strip-more"
        >
          {(close) => (
            <div className="fd-strip-list fd-strip-scroll">
              <div className="fd-strip-section-group">
                <SectionLabel>{l.workspace}</SectionLabel>
                <div data-testid="strip-workspace">
                  {currentWorkspace && (
                    <div className="fd-strip-workspace-name" data-testid="strip-workspace-name">
                      {projectBasename(currentWorkspace)}
                    </div>
                  )}
                  <details className="fd-strip-details" data-testid="strip-workspace-advanced">
                    <summary data-testid="strip-workspace-advanced-toggle" className="fd-strip-summary">
                      {l.workspaceAdvanced}
                    </summary>
                    {currentWorkspace && (
                      <div className="fd-strip-workspace-path">{currentWorkspace}</div>
                    )}
                    {workspaceRecents.filter((p) => p !== currentWorkspace).length > 0 && (
                      <div className="fd-strip-recents">
                        <SectionLabel>{l.workspaceRecents}</SectionLabel>
                        {workspaceRecents
                          .filter((p) => p !== currentWorkspace)
                          .map((p) => (
                            <MenuItem key={p} onClick={() => switchWorkspace(p, close)} primary={p} />
                          ))}
                      </div>
                    )}
                    <div className="fd-strip-workspace-form">
                      <input
                        type="text"
                        value={pathDraft}
                        onChange={(e) => {
                          setPathDraft(e.target.value);
                          if (pathError) setPathError(null);
                        }}
                        onKeyDown={(e) => {
                          if (e.key === "Enter") {
                            e.preventDefault();
                            switchWorkspace(pathDraft, close);
                          }
                        }}
                        placeholder={l.workspacePlaceholder}
                        aria-label={l.workspacePlaceholder}
                        data-testid="strip-workspace-input"
                        className={cx("fd-strip-input", pathError && "fd-strip-input-error")}
                      />
                      {pathError && (
                        <p data-testid="strip-workspace-error" className="fd-strip-hint fd-strip-hint-error">
                          {pathError}
                        </p>
                      )}
                      {canPickNative && (
                        <button type="button" onClick={() => void browseWorkspace(close)} data-testid="strip-workspace-browse" className="fd-strip-browse">
                          <span aria-hidden="true">{GLYPH.folder}</span>
                          {l.workspaceBrowse}
                        </button>
                      )}
                    </div>
                  </details>
                </div>
              </div>
            </div>
          )}
        </StripMenu>

        {trailing}
      </div>

      <FullAccessDialog
        open={confirmingFullAccess}
        labels={l}
        onClose={() => setConfirmingFullAccess(false)}
        onConfirm={() => {
          setConfirmingFullAccess(false);
          send({ type: "set_permission", name: "danger-full-access", acknowledge: true });
        }}
      />

      {wsConfirm && wsText && (
        <div className="fd-strip-overlay">
          <div className="fd-strip-dialog" role="dialog" aria-modal="true" aria-label={wsText.title} data-testid="strip-workspace-confirm">
            <h2 className="fd-strip-dialog-title">{wsText.title}</h2>
            <p className="fd-strip-dialog-body">{wsText.body}</p>
            <div className="fd-strip-dialog-actions">
              <button type="button" className="fd-strip-button" onClick={() => setWsConfirm(null)}>
                {l.cancel}
              </button>
              <button
                type="button"
                className="fd-strip-button fd-strip-button-danger"
                onClick={() => {
                  const c = wsConfirm;
                  setWsConfirm(null);
                  if (!c) return;
                  setPathError(null);
                  setPathDraft("");
                  setPendingConfig("workspace");
                  send({ type: "set_workspace", path: c.path });
                  c.close();
                }}
              >
                {l.confirm}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
