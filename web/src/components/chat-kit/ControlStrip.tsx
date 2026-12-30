// ControlStrip — the composer's single control row, in two clusters:
//
//   left  (context)  : the `+` menu (attach a file / insert a command) and the
//                      permission chip
//   right (runtime)  : the model, the reasoning effort, the `⋯` overflow
//                      (workspace + agent, the two low-frequency long-label
//                      controls), and the send/stop control the composer passes
//                      in as `trailing`
//
// This is the SOLE surface for per-turn runtime configuration. Persistent
// configuration (which providers exist, what the default is) lives in Settings.
// That split is why the sidebar no longer carries a model chip or agent select.
//
// Workspace and effort change dsh runtime config, and dsh bakes that config
// into the `initialize` handshake — no live RPC — so each of those restarts the
// child process. Model follows the bridge capability: when it declares the
// `model/set` RPC (liveControl.modelSet) the switch is step-safe with no
// restart and no pending window; otherwise it restarts like the others. The
// restart cost is deliberately visible: the changed control shows a spinner and
// the send button disables until the server's confirming broadcast lands (see
// `pendingConfig` in the store).
// Persona selection no longer lives here (simplify-chat-and-agents-ia): the
// unified assistant picker owns set_agent/set_preset — the overflow keeps the
// workspace only.
//
// Nothing here holds optimistic local state. A control renders what the store
// says the runtime IS, not what was requested — so a dropdown briefly shows
// the old value after a click. That is correct: the strip reports reality.
//
// The `+` menu owns no upload path of its own: its attachment entry clicks the
// composer's file input, and its commands entry drives the same text-derived
// SlashCommandPicker the typed `/` path uses.

import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import {
  ChevronDown,
  Folder,
  FolderOpen,
  Globe,
  Loader2,
  MonitorCog,
  MoreHorizontal,
  Plus,
  ShieldCheck,
  SlidersHorizontal,
  Sparkles,
} from "lucide-react";
import { useTranslation } from "react-i18next";
import { Link } from "react-router-dom";
import type { ClientMessage } from "@platform/core";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import { Input } from "@/components/ui/input";;
import { cn } from "@/lib/utils";
import { Checkbox } from "@/components/ui/checkbox";
import { Button } from "@/components/ui/button";

export interface ControlStripModel {
  id: string;
  provider?: string;
  contextWindow?: number;
  reasoningEfforts?: readonly string[];
}

// The strip's host contract — a projection of the host conversation state it
// renders (the runtime config half of ConversationController's host). Fields
// mirror what the strip reads; values stay in the form the host already has.
export interface ControlStripController {
  status: string;
  models: readonly ControlStripModel[];
  currentModel: string | null;
  currentEffort: string | null;
  currentWorkspace: string | null;
  workspaceRecents: readonly string[];
  // First-class projects (host projects /api/projects onto the strip). Optional
  // so a weakened host without a project concept keeps compiling. The strip
  // renders a visible project chip before the overflow menu, never burying the
  // control that decides where the next session lives.
  projects?: readonly { id: string; name: string; backingPath: string }[];
  currentProjectName?: string | null;
  // First-class paired-machine roster (host projects /api/machines). Present
  // (even empty) once the host read succeeded; undefined hides the chip while
  // the roster is unknown. Selecting a machine is not a chat-routing action:
  // chats stay cloud-side, the chip states the real multi-machine roster and
  // links to the machines console.
  machines?: readonly { deviceId: string; label: string; online: boolean }[];
  pendingConfig: "model" | "effort" | "workspace" | "preset" | "agent" | null;
  setPendingConfig: (kind: "model" | "effort" | "workspace" | "preset" | "agent") => void;
  isStreaming: boolean;
  hasTurns: boolean;
  ctxTokens: number;
  permissionOptions: readonly { name: string; label: string; description?: string | null }[];
  currentPermission: string | null;
  userBindings: { model: { source: string } | null } | null;
  // Truthiness only: the host projects its pending saved profile to a flag.
  runtimePending: boolean;
  liveControl: { modelSet: boolean; toolGate: boolean };
  websearchEnabled: boolean;
  ssoConfigured: boolean;
  savePersonalModel: (provider: string, id: string) => Promise<{ pending?: boolean }>;
}

interface Props {
  // Host state for the runtime controls. The kit never imports the 壹座 store:
  // each host projects its own state onto this contract (壹座 binds
  // useChatStore in `hooks/useControlStripController`).
  controller: ControlStripController;
  send: (m: ClientMessage) => void;
  // Inserts "/" into the composer, which opens the existing SlashCommandPicker
  // through its normal text-derived path. The picker needs no click-mode.
  onOpenCommands: () => void;
  // Opens the composer's own file picker. The input (and the upload path it
  // feeds) stays in the composer — this menu only triggers it.
  onAttach: () => void;
  // Opens the composer's audio-file picker (voice-lane): a dedicated input
  // that goes to transcription, never to the document upload path. Absent
  // when voice is unavailable — the entry then does not render.
  onVoiceFile?: () => void;
  // The send/stop control, rendered as the row's rightmost element.
  trailing?: React.ReactNode;
}

// Shared popover shell for the menu-style controls. Dismisses on outside
// click, Escape, and selection — same behavior as the settings modal.
function StripMenu({
  label,
  value,
  icon,
  pending,
  disabled,
  testId,
  className,
  valueClassName,
  children,
}: {
  label: string;
  // Absent for icon-only triggers (the `+` button).
  value?: string;
  icon: React.ReactNode;
  pending?: boolean;
  disabled?: boolean;
  testId: string;
  // Layout hook for the trigger's wrapper (e.g. max-w-/visibility classes —
  // the strip wraps into two rows below lg, and each chip caps its own width
  // so long values truncate instead of colliding with the right cluster).
  className?: string;
  // Optional per-chip treatment of the value text (the permission chip hides
  // its long label on phones, where the icon + menu state carry it).
  valueClassName?: string;
  children: (close: () => void) => React.ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const [placement, setPlacement] = useState<{
    left: number;
    top: number;
    minWidth: number;
    maxWidth: number;
  } | null>(null);

  // The strip wraps into two rows on narrow screens and some triggers sit near
  // the right edge. A bare `bottom-full left-0` menu therefore ran off the
  // viewport (390px: project / machines / overflow menus; 1440px: overflow).
  // Measure the trigger + menu and pin the menu inside the viewport on every
  // open / resize / scroll, flipping below the trigger when there is no room
  // above. Fixed positioning is safe here: no ancestor establishes a transform
  // containing block (same reason the existing absolute menu escaped the
  // composer box).
  useLayoutEffect(() => {
    if (!open) {
      setPlacement(null);
      return;
    }
    const place = () => {
      const trigger = ref.current;
      const menu = menuRef.current;
      if (!trigger || !menu) return;
      const vw = window.innerWidth;
      const vh = window.innerHeight;
      const margin = 8;
      const gap = 4;
      const maxWidth = Math.max(200, Math.min(384, vw - margin * 2));
      const minWidth = Math.min(272, maxWidth);
      const mw = Math.min(menu.offsetWidth, maxWidth);
      const mh = menu.offsetHeight;
      const t = trigger.getBoundingClientRect();
      let left = t.left;
      if (left + mw > vw - margin) left = t.right - mw;
      left = Math.max(margin, Math.min(left, vw - margin - mw));
      const placeBelow =
        t.top - margin < mh + gap && vh - t.bottom - margin >= mh + gap;
      let top = placeBelow ? t.bottom + gap : t.top - gap - mh;
      top = Math.max(margin, Math.min(top, vh - margin - mh));
      setPlacement((prev) =>
        prev &&
        prev.left === left &&
        prev.top === top &&
        prev.minWidth === minWidth &&
        prev.maxWidth === maxWidth
          ? prev
          : { left, top, minWidth, maxWidth },
      );
    };
    place();
    const observer =
      typeof ResizeObserver !== "undefined" ? new ResizeObserver(place) : null;
    if (observer) {
      if (menuRef.current) observer.observe(menuRef.current);
      if (ref.current) observer.observe(ref.current);
    }
    window.addEventListener("resize", place);
    window.addEventListener("scroll", place, true);
    return () => {
      observer?.disconnect();
      window.removeEventListener("resize", place);
      window.removeEventListener("scroll", place, true);
    };
  }, [open]);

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
    <div ref={ref} className={cn("relative min-w-0", className)}>
      <Button variant="bare"
        type="button"
        onClick={() => setOpen((o) => !o)}
        disabled={disabled}
        aria-label={value ? `${label}: ${value}` : label}
        title={value ? `${label}: ${value}` : label}
        aria-haspopup="menu"
        aria-expanded={open}
        data-testid={testId}
        data-pending={pending ? "true" : undefined}
        className={cn(
          "flex min-h-7 max-w-full min-w-0 items-center gap-1 rounded-md px-1.5 py-1 text-xs",
          "text-muted-foreground hover:bg-muted hover:text-foreground",
          "disabled:cursor-not-allowed disabled:opacity-40",
          open && "bg-muted text-foreground",
        )}
      >
        {pending ? <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin" /> : icon}
        {value !== undefined && <span className={cn("min-w-0 truncate", valueClassName)}>{value}</span>}
        {value !== undefined && <ChevronDown className="h-3 w-3 shrink-0 opacity-60" aria-hidden="true" />}
      </Button>
      {open && (
        <div
          ref={menuRef}
          role="menu"
          data-testid={`${testId}-menu`}
          className="fixed z-50 overflow-hidden rounded-md border border-border bg-popover shadow-lg"
          style={
            placement
              ? {
                  left: placement.left,
                  top: placement.top,
                  minWidth: placement.minWidth,
                  maxWidth: placement.maxWidth,
                }
              : { left: 0, top: 0, visibility: "hidden" }
          }
        >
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
  mono = true,
  testId = "strip-menu-item",
}: {
  active?: boolean;
  disabled?: boolean;
  onClick: () => void;
  primary: string;
  secondary?: string;
  badge?: React.ReactNode;
  /** Paths/commands render monospace; human project names keep the UI face. */
  mono?: boolean;
  testId?: string;
}) {
  return (
    <Button variant="bare"
      type="button"
      role="menuitemradio"
      aria-checked={!!active}
      disabled={disabled}
      onClick={onClick}
      data-testid={testId}
      className={cn(
        "flex w-full flex-col items-start gap-0.5 px-3 py-1.5 text-left text-xs",
        "disabled:cursor-not-allowed disabled:opacity-40",
        active ? "bg-muted text-foreground" : "text-foreground hover:bg-muted/60",
      )}
    >
      <span className="flex w-full items-center gap-1.5">
        <span className={cn("min-w-0 truncate", mono && "font-mono")}>{primary}</span>
        {badge}
      </span>
      {secondary && <span className="w-full truncate text-[10px] text-muted-foreground">{secondary}</span>}
    </Button>
  );
}

// Section header inside the overflow popover (two stacked sections, one
// popover — no nested menus).
function SectionLabel({ children }: { children: React.ReactNode }) {
  return (
    <div className="micro-label px-3 pb-1 font-medium text-muted-foreground">
      {children}
    </div>
  );
}

// Shipped permission presets have localized labels/descriptions in the web
// bundles (the runtime table carries raw keys); anything else renders the
// server-provided label verbatim — the same rule the agent-preset picker uses.
const PERMISSION_I18N = {
  "read-only": "permissionReadonly",
  "workspace-write": "permissionWrite",
  "danger-full-access": "permissionFull",
} as const;

// The project name a workspace path shows as: its basename — the same rule
// the sidebar's project grouping uses, so both surfaces name one workspace
// identically (simplify-chat-and-agents-ia D5).
const projectBasename = (p: string) => p.split(/[/\\]/).filter(Boolean).pop() || p;

// The native folder picker exists only inside the Electron shell (exposed via
// the preload bridge); in a plain browser the path input is the only entry.
const CAN_PICK_NATIVE =
  typeof window !== "undefined" && typeof window.platform?.pickWorkdir === "function";

// The full-access risk gate. Selecting `danger-full-access` disables the
// sandbox and the approval prompts, so it is the one preset the client asks
// about first: nothing is sent until the acknowledgement is checked and
// confirmed. Cancel, Escape, and a mask click send nothing.
function FullAccessDialog({
  open,
  onOpenChange,
  onConfirm,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onConfirm: () => void;
}) {
  const { t } = useTranslation();
  const [ack, setAck] = useState(false);

  // Each opening starts unacknowledged — the gate is per selection.
  useEffect(() => {
    if (open) setAck(false);
  }, [open]);

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        data-testid="full-access-dialog"
        role="dialog"
        aria-modal="true"
        aria-label={t("composer.strip.permissionFull.confirmTitle")}
        className="max-w-md"
      >
        <DialogHeader>
          <DialogTitle>{t("composer.strip.permissionFull.confirmTitle")}</DialogTitle>
          <DialogDescription>{t("composer.strip.permissionFull.confirmBody")}</DialogDescription>
        </DialogHeader>
        <label className="mt-4 flex items-start gap-2 text-xs text-foreground">
          <Checkbox unstyled
            checked={ack}
            onChange={(e) => setAck(e.target.checked)}
            data-testid="full-access-ack"
            className="mt-0.5 h-3.5 w-3.5 shrink-0"
          />
          <span>{t("composer.strip.permissionFull.acknowledge")}</span>
        </label>
        <div className="mt-5 flex justify-end gap-2">
          <Button variant="bare"
            type="button"
            onClick={() => onOpenChange(false)}
            data-testid="full-access-cancel"
            className="rounded-md border border-border px-3 py-1.5 text-xs text-foreground hover:bg-muted"
          >
            {t("common.cancel")}
          </Button>
          <Button variant="bare"
            type="button"
            disabled={!ack}
            onClick={onConfirm}
            data-testid="full-access-confirm"
            className={cn(
              "rounded-md bg-destructive px-3 py-1.5 text-xs font-medium text-primary-foreground",
              "hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-40",
            )}
          >
            {t("composer.strip.permissionFull.confirm")}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}

export function ControlStrip({ controller, send, onOpenCommands, onAttach, onVoiceFile, trailing }: Props) {
  const { t } = useTranslation();
  const {
    status,
    models,
    currentModel,
    currentEffort,
    currentWorkspace,
    workspaceRecents,
    projects,
    currentProjectName,
    machines,
    pendingConfig,
    setPendingConfig,
    isStreaming,
    hasTurns,
    ctxTokens,
    permissionOptions,
    currentPermission,
    // Non-null only when the socket carries an identity the server can bind to.
    userBindings,
    runtimePending,
    // Live-control affordances (live-runtime-control): the web-search chip only
    // exists when the child answers tools/set; the model selector stays usable
    // mid-run only when model/set does (a legacy restart switch would kill the
    // turn — disable instead of letting the server reject).
    liveControl,
    websearchEnabled,
    ssoConfigured,
    savePersonalModel,
  } = controller;
  const [bindingMsg, setBindingMsg] = useState<string | null>(null);
  const [bindingError, setBindingError] = useState<string | null>(null);
  const [confirmingFullAccess, setConfirmingFullAccess] = useState(false);
  // Pinning the model currently in effect is a separate, explicit act — the
  // picker above stays a global operation and never writes a personal row.
  const saveAsMyModel = async () => {
    const m = models.find((x) => x.id === currentModel);
    if (!m) return;
    setBindingMsg(null);
    setBindingError(null);
    try {
      const res = await savePersonalModel(m.provider ?? "", m.id);
      setBindingMsg(res.pending ? t("bindings.pending") : t("bindings.saved"));
    } catch (e) {
      setBindingError((e as Error).message);
    }
  };

  const [pathDraft, setPathDraft] = useState("");
  const [pathError, setPathError] = useState<string | null>(null);

  const disabled =
    status !== "connected" ||
    pendingConfig !== null ||
    // Legacy runtime (no model/set): a mid-run switch is restart-carrying and
    // server-rejected — disable the strip's switchers while streaming instead
    // of surfacing the rejection as a toast. With live control the switch is
    // step-safe and stays available.
    (!liveControl.modelSet && isStreaming);

  // Context meter (chat-usage-display): the LAST completed turn's input is the
  // live context size (a request's input carries the whole session history);
  // the current model's contextWindow is the denominator.
  const contextWindow = models.find((m) => m.id === currentModel)?.contextWindow ?? 0;
  const ctxPct = contextWindow > 0 && ctxTokens > 0 ? Math.min(100, Math.round((ctxTokens / contextWindow) * 100)) : 0;

  // The effort control exists only for models that declare levels. A
  // permanently-disabled control teaches users to ignore this region.
  const efforts = models.find((m) => m.id === currentModel)?.reasoningEfforts ?? [];

  const [wsConfirm, setWsConfirm] = useState<{ path: string; close: () => void } | null>(null);
  const switchWorkspace = (path: string, close: () => void) => {
    const next = path.trim();
    if (!next) return;
    // Validation proper is server-side; this catches the one mistake worth
    // catching before a round-trip.
    if (!next.startsWith("/") && !/^[A-Za-z]:[\\/]/.test(next)) {
      setPathError(t("composer.strip.workspaceAbsolute"));
      return;
    }
    if (next === currentWorkspace) {
      close();
      return;
    }
    // Switching mid-conversation leaves the transcript referencing paths that
    // no longer resolve — make that the user's call, not a side effect.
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

  // Electron only: hand the picked folder to the same validation/confirm/
  // restart path as a typed one. A cancelled dialog resolves null — the menu
  // simply stays open.
  const browseWorkspace = async (close: () => void) => {
    const picked = await window.platform?.pickWorkdir();
    if (picked) switchWorkspace(picked, close);
  };

  const projectLabel = currentProjectName || t("composer.strip.projectNone");
  const onlineMachines = machines?.filter((m) => m.online).length ?? 0;
  const machinesLabel = machines
    ? machines.length === 0
      ? t("composer.strip.machinesNone")
      : t("composer.strip.machinesCount", { online: onlineMachines, total: machines.length })
    : "";

  // Chip label: localized name for known presets, the server label for any
  // user-defined table entry, `custom` when the knobs match no preset, and a
  // placeholder while no session has pinned a value yet.
  const permissionLabel = (name: string | null) => {
    if (!name) return t("composer.strip.permissionUnset");
    if (name === "custom") return t("composer.strip.permissionCustom");
    const known = PERMISSION_I18N[name as keyof typeof PERMISSION_I18N];
    return known ? t(`composer.strip.${known}.label`) : name;
  };

  // Full access is the one preset that goes through a risk gate; every other
  // preset applies on selection exactly as before.
  const choosePermission = (name: string, close: () => void) => {
    close();
    if (name === currentPermission) return;
    if (name === "danger-full-access") {
      setConfirmingFullAccess(true);
      return;
    }
    send({ type: "set_permission", name });
  };

  return (
    <div
      className="flex min-w-0 flex-1 flex-wrap items-center justify-between gap-x-2 gap-y-1"
      data-testid="composer-control-strip"
    >
      {/* ── Left cluster: context and input affordances ───────────────────── */}
      <div className="flex min-w-0 flex-wrap items-center gap-0.5">
        {/* The `+` menu: the two ways to add something to a prompt. Attachment
            is first because it is the frequent one; commands keep the same
            text-derived picker the typed `/` path uses. */}
        <StripMenu
          label={t("composer.strip.add")}
          icon={<Plus className="h-4 w-4 shrink-0" />}
          disabled={disabled}
          testId="strip-plus"
        >
          {(close) => (
            <div className="py-1">
              <MenuItem
                testId="composer-attach"
                primary={t("composer.attach")}
                onClick={() => {
                  close();
                  onAttach();
                }}
              />
              {onVoiceFile && (
                <MenuItem
                  testId="composer-voice-file"
                  primary={t("composer.voice.file")}
                  onClick={() => {
                    close();
                    onVoiceFile();
                  }}
                />
              )}
              <MenuItem
                testId="strip-commands"
                primary={t("composer.strip.commands")}
                onClick={() => {
                  close();
                  onOpenCommands();
                }}
              />
            </div>
          )}
        </StripMenu>

        {/* Permission preset (sandbox + approval bundle). Hidden until the
            roster arrives — a control showing nothing real teaches users to
            ignore the strip. Unlike every restart-carrying control above, a
            permission switch applies to the LIVE session, so there is no
            pending window and send stays enabled; the chip re-renders when the
            confirming current_permission broadcast lands. The current value can
            be `custom` (knobs match no preset) — shown, never switchable. */}
        {permissionOptions.length > 0 && (
          <StripMenu
            label={t("composer.strip.permission")}
            value={permissionLabel(currentPermission)}
            icon={<ShieldCheck className="h-3.5 w-3.5 shrink-0" />}
            disabled={status !== "connected" || isStreaming}
            testId="strip-permission"
            className="max-w-[9rem] sm:max-w-[12rem]"
            valueClassName="max-sm:hidden"
          >
            {(close) => (
              <div className="max-h-72 overflow-y-auto py-1">
                {permissionOptions.map((o) => {
                  const known = PERMISSION_I18N[o.name as keyof typeof PERMISSION_I18N];
                  return (
                    <MenuItem
                      key={o.name}
                      active={o.name === currentPermission}
                      primary={known ? t(`composer.strip.${known}.label`) : o.label}
                      secondary={known ? t(`composer.strip.${known}.desc`) : o.description || undefined}
                      onClick={() => choosePermission(o.name, close)}
                    />
                  );
                })}
              </div>
            )}
          </StripMenu>
        )}

        {/* 项目 (Doubao-style context chip): the active project is visible at
            the point of action, not buried behind the overflow. Selecting a
            project runs the same switchWorkspace path as the workspace control
            below; "管理全部项目" opens /projects. */}
        {projects !== undefined && (
          <StripMenu
            label={t("composer.strip.project")}
            value={projectLabel}
            icon={<Folder className="h-3.5 w-3.5 shrink-0" />}
            disabled={disabled}
            testId="strip-project"
            className="max-w-[8.5rem] sm:max-w-[11rem]"
          >
            {(close) => (
              <div className="max-h-72 overflow-y-auto py-1">
                <SectionLabel>{t("composer.strip.projectPick")}</SectionLabel>
                {projects.length === 0 ? (
                  <div className="px-3 py-2 text-xs text-muted-foreground" data-testid="strip-project-empty">
                    {t("composer.strip.noProjectsHint")}
                  </div>
                ) : (
                  projects.map((p) => (
                    <MenuItem
                      key={p.id}
                      testId={`strip-project-${p.id}`}
                      active={p.backingPath === currentWorkspace}
                      mono={false}
                      primary={p.name}
                      secondary={p.backingPath}
                      onClick={() => switchWorkspace(p.backingPath, close)}
                    />
                  ))
                )}
                <div className="border-t border-border px-3 py-2">
                  <Link
                    to="/projects"
                    onClick={close}
                    data-testid="strip-project-manage"
                    className="text-xs font-medium text-primary hover:underline"
                  >
                    {t("composer.strip.manageProjects")}
                  </Link>
                </div>
              </div>
            )}
          </StripMenu>
        )}

        {/* 机器 (multi-machine context chip): the paired roster with live
            online status. It is read-only about chat routing — chats run in
            the cloud — and links to the machines console for management. */}
        {machines !== undefined && (
          <StripMenu
            label={t("composer.strip.machines")}
            value={machinesLabel}
            icon={<MonitorCog className="h-3.5 w-3.5 shrink-0" />}
            testId="strip-machines"
            className="max-w-[8rem] sm:max-w-[10rem]"
          >
            {(close) => (
              <div className="max-h-72 overflow-y-auto py-1">
                <div
                  className="px-3 pb-1.5 text-[10px] leading-4 text-muted-foreground"
                  data-testid="strip-machines-note"
                >
                  {t("composer.strip.machinesNote")}
                </div>
                {machines.length === 0 ? (
                  <div className="px-3 py-2 text-xs text-muted-foreground" data-testid="strip-machines-empty">
                    {t("composer.strip.machinesEmpty")}
                  </div>
                ) : (
                  machines.map((m) => (
                    <div
                      key={m.deviceId}
                      data-testid={`strip-machine-${m.deviceId}`}
                      className="flex items-center gap-2 px-3 py-1.5 text-xs"
                    >
                      <span
                        className={cn(
                          "h-1.5 w-1.5 shrink-0 rounded-full",
                          m.online ? "bg-success" : "bg-muted-foreground/40",
                        )}
                        aria-hidden="true"
                      />
                      <span className="min-w-0 flex-1 truncate text-foreground">{m.label || m.deviceId}</span>
                      <span className="shrink-0 text-[10px] text-muted-foreground">
                        {m.online ? t("machines.health.online") : t("machines.health.silent")}
                      </span>
                    </div>
                  ))
                )}
                <div className="border-t border-border px-3 py-2">
                  <Link
                    to="/machines"
                    onClick={close}
                    data-testid="strip-machines-manage"
                    className="text-xs font-medium text-primary hover:underline"
                  >
                    {t("composer.strip.manageMachines")}
                  </Link>
                </div>
              </div>
            )}
          </StripMenu>
        )}
      </div>

      {/* ── Right cluster: runtime configuration, then send/stop ──────────── */}
      <div className="flex shrink-0 items-center gap-0.5">
        {/* Web-search session gate (live-runtime-control): a per-conversation
            on/off toggle for the default-closed websearch server. Rendered
            only when the child answers tools/set — a toggle the runtime
            cannot honor is worse than none. Not disabled while streaming: the
            gate applies to the next tool call by design. */}
        {liveControl.toolGate && (
          <Button variant="bare"
            type="button"
            onClick={() => send({ type: "set_tool_gate", server: "websearch", enabled: !websearchEnabled })}
            aria-pressed={websearchEnabled}
            data-testid="strip-websearch"
            data-enabled={websearchEnabled ? "true" : "false"}
            title={t("composer.strip.websearchHint")}
            className={cn(
              "flex h-7 items-center gap-1 rounded-md px-2 text-[11px] transition-colors",
              // Narrow viewports (copilot dock iframe, phones) cannot fit the
              // full strip — the send control wins the slot (copilot-dock
              // overflow fix 2026-10-21).
              "max-md:hidden",
              websearchEnabled
                ? "bg-primary/15 text-primary"
                : "text-muted-foreground hover:bg-muted hover:text-foreground",
            )}
          >
            <Globe className={cn("h-3.5 w-3.5 shrink-0", websearchEnabled && "text-primary")} />
            {t("composer.strip.websearch")}
          </Button>
        )}

        {/* Context meter (chat-usage-display): passive readout of the session's
            live context against the current model's window. Appears once the
            first turn reports usage; disappears for models without a declared
            window. */}
        {ctxPct > 0 && (
          <span
            data-testid="strip-context-meter"
            title={t("composer.strip.ctxHint", { tokens: ctxTokens.toLocaleString(), window: contextWindow.toLocaleString() })}
            className="flex h-7 items-center gap-1.5 rounded-md px-2 text-[11px] text-muted-foreground max-md:hidden"
          >
            <span className="relative inline-block h-1.5 w-10 overflow-hidden rounded-full bg-muted">
              <span
                className={cn("absolute inset-y-0 left-0 rounded-full", ctxPct >= 90 ? "bg-destructive" : ctxPct >= 70 ? "bg-warning" : "bg-primary")}
                style={{ width: `${ctxPct}%` }}
              />
            </span>
            {t("composer.strip.ctx", { pct: ctxPct })}
          </span>
        )}

        <StripMenu
          label={t("composer.strip.model")}
          value={currentModel || t("composer.strip.modelUnset")}
          icon={<Sparkles className="h-3.5 w-3.5 shrink-0" />}
          pending={pendingConfig === "model"}
          disabled={disabled || models.length === 0}
          testId="strip-model"
          className="max-w-[10rem] sm:max-w-[14rem]"
        >
          {(close) => (
            <div className="max-h-72 overflow-y-auto py-1">
              {userBindings
                ? currentModel && (
                    <div className="border-b border-border px-3 py-2">
                      <Button variant="bare"
                        type="button"
                        data-testid="strip-save-model"
                        onClick={saveAsMyModel}
                        className="text-xs font-medium text-primary hover:underline"
                      >
                        {t("bindings.saveAsMyModel")}
                      </Button>
                      {userBindings.model && (
                        <div className="mt-1 text-[10px] text-muted-foreground" data-testid="strip-model-source">
                          {userBindings.model.source === "personal"
                            ? t("bindings.myModel")
                            : t("bindings.globalSource")}
                        </div>
                      )}
                      {runtimePending && (
                        <div className="mt-1 text-[10px] text-warning" data-testid="strip-model-pending">
                          {t("bindings.pending")}
                        </div>
                      )}
                      {bindingMsg && <div className="mt-1 text-[10px] text-muted-foreground">{bindingMsg}</div>}
                      {bindingError && <div className="mt-1 text-[10px] text-destructive">{bindingError}</div>}
                    </div>
                  )
                : ssoConfigured && (
                    <div className="border-b border-border px-3 py-2">
                      <Link
                        to="/login"
                        data-testid="strip-model-signin"
                        className="text-xs font-medium text-primary hover:underline"
                      >
                        {t("bindings.signIn")}
                      </Link>
                    </div>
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
                    // pendingConfig disables the whole strip + send, so it is
                    // only for restart-carrying switches. With live model/set
                    // the switch is step-safe and instant — no pending window.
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
            label={t("composer.strip.effort")}
            value={currentEffort || t("composer.strip.effortDefault")}
            icon={<SlidersHorizontal className="h-3.5 w-3.5 shrink-0" />}
            pending={pendingConfig === "effort"}
            disabled={disabled}
            testId="strip-effort"
            className="max-w-[8rem] max-md:hidden"
          >
            {(close) => (
              <div className="py-1">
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

        {/* Overflow: the workspace (low-frequency, and its value is a path
            basename of unbounded length). The agent section moved to the
            unified assistant picker (simplify-chat-and-agents-ia). */}
        <StripMenu
          label={t("composer.strip.more")}
          icon={<MoreHorizontal className="h-4 w-4 shrink-0" />}
          // A workspace switch restarts the child; its control lives in here
          // now, so the overflow trigger is what carries the pending spinner.
          pending={pendingConfig === "workspace"}
          disabled={disabled}
          testId="strip-more"
        >
          {(close) => (
            <div className="max-h-80 overflow-y-auto py-1">
              <div className="border-b border-border py-1">
                <SectionLabel>{t("composer.strip.workspace")}</SectionLabel>
                <div data-testid="strip-workspace">
                  {/* Project semantics (simplify-chat-and-agents-ia): the
                      default face is the project NAME — the path's basename,
                      the same resolution the sidebar's project grouping uses —
                      never a raw absolute path. The path itself, the recents,
                      and the path input collapse behind the Advanced
                      disclosure. */}
                  {currentWorkspace && (
                    <div className="px-3 pb-1 text-[10px] text-muted-foreground" data-testid="strip-workspace-name">
                      <span className="block truncate font-mono">{projectBasename(currentWorkspace)}</span>
                    </div>
                  )}
                  <details className="px-0" data-testid="strip-workspace-advanced">
                    <summary
                      data-testid="strip-workspace-advanced-toggle"
                      className="cursor-pointer px-3 py-1 text-[10px] text-muted-foreground hover:text-foreground"
                    >
                      {t("composer.strip.workspaceAdvanced")}
                    </summary>
                    {currentWorkspace && (
                      <div className="px-3 pb-1 text-[10px] text-muted-foreground">
                        <span className="break-all font-mono">{currentWorkspace}</span>
                      </div>
                    )}
                  {workspaceRecents.filter((p) => p !== currentWorkspace).length > 0 && (
                    <div className="py-1">
                      <div className="micro-label px-3 pb-1 font-medium text-muted-foreground">
                        {t("composer.strip.workspaceRecents")}
                      </div>
                      {workspaceRecents
                        .filter((p) => p !== currentWorkspace)
                        .map((p) => (
                          <MenuItem key={p} onClick={() => switchWorkspace(p, close)} primary={p} />
                        ))}
                    </div>
                  )}
                  {/* In a plain browser, picking a server-side directory is
                      impossible — typing the absolute path once is the cost, and
                      the recents list above pays it back. Inside the Electron
                      shell the browse button opens the native picker instead. */}
                  <div className="p-2">
                    <Input unstyled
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
                      placeholder={t("composer.strip.workspacePlaceholder")}
                      aria-label={t("composer.strip.workspacePlaceholder")}
                      data-testid="strip-workspace-input"
                      className={cn(
                        "w-full rounded-md border bg-background px-2 py-1 font-mono text-xs outline-none",
                        pathError ? "border-destructive" : "border-border focus:border-primary",
                      )}
                    />
                    {pathError && (
                      <p data-testid="strip-workspace-error" className="mt-1 text-[10px] text-destructive">
                        {pathError}
                      </p>
                    )}
                    {CAN_PICK_NATIVE && (
                      <Button recipe="row.nav"
                        type="button"
                        onClick={() => void browseWorkspace(close)}
                        data-testid="strip-workspace-browse"
                        className="mt-1"
                      >
                        <FolderOpen className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                        {t("composer.strip.workspaceBrowse")}
                      </Button>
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
        onOpenChange={setConfirmingFullAccess}
        onConfirm={() => {
          setConfirmingFullAccess(false);
          // The server refuses full access without this flag: the dialog is a
          // UI convention, so the acknowledgement has to ride the message or
          // anything bypassing the UI could escalate the shared runtime.
          send({ type: "set_permission", name: "danger-full-access", acknowledge: true });
        }}
      />
      <ConfirmDialog
        open={wsConfirm != null}
        onOpenChange={(open) => {
          if (!open) setWsConfirm(null);
        }}
        title={wsConfirm ? (t("composer.strip.workspaceConfirm", { path: wsConfirm.path }).split("\n")[0] ?? "") : ""}
        description={wsConfirm ? (t("composer.strip.workspaceConfirm", { path: wsConfirm.path }).split("\n").slice(1).join("\n").trim() || "") : ""}
        confirmLabel={t("common.confirm")}
        cancelLabel={t("common.cancel")}
        onConfirm={() => {
          const c = wsConfirm;
          setWsConfirm(null);
          if (!c) return;
          setPathError(null);
          setPathDraft("");
          setPendingConfig("workspace");
          send({ type: "set_workspace", path: c.path });
          c.close();
        }}
      />
    </div>
  );
}
