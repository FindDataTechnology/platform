// ── Facet ACP chat view — Orca-style multi-harness conversation ──────────────
//
// #/chat's primary surface (replaces the dsh-only 壹座 ChatPage as the default;
// the classic page stays reachable through the sidebar link). The shape
// follows Orca: a project/cwd-grouped session rail on the left, a harness +
// model + workspace bar, streaming markdown replies, collapsible thinking and
// tool trails, and stop/new-session controls.
//
// All conversation state is keyed by session id, so switching to another
// session while one is streaming keeps the running session's turns/state
// intact (the fetch loop updates its own slot in turnsBySession).

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ArrowDown,
  CheckCircle2,
  ChevronDown,
  Circle,
  Folder,
  ListTodo,
  Loader2,
  MessageSquarePlus,
  PanelRightClose,
  PanelRightOpen,
  Pencil,
  Plus,
  RefreshCw,
  Search,
  ShieldAlert,
  Trash2,
  X,
} from "lucide-react";
import { StreamingMarkdown } from "./StreamingMarkdown";
import { ToolTrail } from "./ToolTrail";
import { WorkspacePanel } from "./WorkspacePanel";
import type { ToolTrailBlock } from "./conversation-model";
import { ChatComposer, ImageLightbox, useComposerAttachments } from "@finddatatechnology/chat-kit";
import type {
  ComposerAttachmentItem,
  ComposerMenuSource,
  ComposerVoiceState,
  ImageLightboxImage,
} from "@finddatatechnology/chat-kit";
import { VoiceRecorder, composeTranscript } from "@platform/core";
import { fetchVoiceStatus, recordingSupported, transcribeAudio } from "@/lib/voice";
import { createBrowserRecorderAdapter, type BlobLike } from "@/lib/voice-adapter";
import {
  cancelAcpTurn,
  createAcpSession,
  deleteAcpSession,
  getAcpSession,
  listAcpDraftFiles,
  listAcpFiles,
  listAcpHarnesses,
  listAcpSessions,
  renameAcpSession,
  resolveAcpPermission,
  streamAcpTurn,
  uploadAcpAttachment,
  warmAcpSession,
  type AcpAvailableCommand,
  type AcpBlock,
  type AcpContextUsage,
  type AcpFileSuggestion,
  type AcpHarnessInfo,
  type AcpPermissionRequest,
  type AcpPlanEntry,
  type AcpSessionSummary,
  type AcpThinkingBlock,
  type AcpToolTrailBlock,
  type AcpTurn,
} from "./lib/acp-chat-client";

export interface AcpChatViewProps {
  /** Switch back to 壹座's classic multi-agent ChatPage (dsh). */
  onOpenClassic?: () => void;
}

const LS = {
  harness: "facet.acpChat.harness",
  model: (id: string) => `facet.acpChat.model.${id}`,
  cwd: "facet.acpChat.cwd",
  session: "facet.acpChat.lastSessionId",
  drafts: "facet.acpChat.drafts.v1",
  attachmentDrafts: "facet.acpChat.attachmentDrafts.v1",
  workspaceOpen: "facet.acpChat.workspaceOpen",
};

// Matches the facet upload route ceiling; a 16 kHz mono PCM WAV is ~32 KB/s,
// so the 10-minute auto-stop stays comfortably below it.
const MAX_RECORDING_BYTES = 20 * 1024 * 1024;
const MAX_RECORDING_MS = 10 * 60 * 1000;

function readLs(key: string): string {
  try {
    return window.localStorage.getItem(key) ?? "";
  } catch {
    return "";
  }
}

function writeLs(key: string, value: string): void {
  try {
    if (value) window.localStorage.setItem(key, value);
    else window.localStorage.removeItem(key);
  } catch {
    /* storage disabled: preferences fall back to defaults */
  }
}

function readDraftMap(): Record<string, string> {
  try {
    const raw = window.localStorage.getItem(LS.drafts);
    if (!raw) return {};
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
    const out: Record<string, string> = {};
    for (const [key, value] of Object.entries(parsed as Record<string, unknown>)) {
      if (typeof value === "string" && value) out[key] = value;
    }
    return out;
  } catch {
    return {};
  }
}

function writeDraftMap(map: Record<string, string>): void {
  const compact = Object.fromEntries(Object.entries(map).filter(([, value]) => Boolean(value)));
  writeLs(LS.drafts, Object.keys(compact).length > 0 ? JSON.stringify(compact) : "");
}

function snapshotAttached(items: readonly ComposerAttachmentItem[]): ComposerAttachmentItem[] {
  return items
    .filter((item) => item.status === "attached")
    .map((item) => ({
      key: item.key,
      name: item.name,
      ...(item.size !== undefined ? { size: item.size } : {}),
      ...(item.mimeType !== undefined ? { mimeType: item.mimeType } : {}),
      ...(item.kind !== undefined ? { kind: item.kind } : {}),
      ...(item.meta !== undefined ? { meta: item.meta } : {}),
      status: "attached" as const,
      progress: 1,
    }));
}

function readAttachmentDraftMap(): Record<string, ComposerAttachmentItem[]> {
  try {
    const raw = window.localStorage.getItem(LS.attachmentDrafts);
    if (!raw) return {};
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
    const out: Record<string, ComposerAttachmentItem[]> = {};
    for (const [key, value] of Object.entries(parsed as Record<string, unknown>)) {
      if (!Array.isArray(value)) continue;
      const items = value.filter(
        (item): item is ComposerAttachmentItem =>
          Boolean(item) &&
          typeof item === "object" &&
          typeof (item as { key?: unknown }).key === "string" &&
          typeof (item as { name?: unknown }).name === "string" &&
          (item as { status?: unknown }).status === "attached" &&
          typeof (item as { meta?: { id?: unknown } }).meta?.id === "string",
      );
      if (items.length > 0) out[key] = snapshotAttached(items);
    }
    return out;
  } catch {
    return {};
  }
}

function writeAttachmentDraftMap(map: Record<string, ComposerAttachmentItem[]>): void {
  const compact: Record<string, ComposerAttachmentItem[]> = {};
  for (const [key, items] of Object.entries(map)) {
    const attached = snapshotAttached(items);
    if (attached.length > 0) compact[key] = attached;
  }
  writeLs(LS.attachmentDrafts, Object.keys(compact).length > 0 ? JSON.stringify(compact) : "");
}

function errorMessage(err: unknown): string {
  if (err && typeof err === "object" && "message" in err && typeof (err as { message?: unknown }).message === "string") {
    return (err as { message: string }).message;
  }
  return String(err ?? "未知错误");
}

function shortPath(cwd: string, home: string): string {
  let p = cwd;
  if (home && (p === home || p.startsWith(`${home}/`))) p = `~${p.slice(home.length)}`;
  const parts = p.split("/").filter(Boolean);
  if (parts.length <= 3) return p;
  return `…/${parts.slice(-2).join("/")}`;
}

function formatUpdated(iso: string): string {
  const t = new Date(iso).getTime();
  if (!Number.isFinite(t)) return "";
  const diff = Math.max(0, Date.now() - t);
  if (diff < 60_000) return "刚刚";
  if (diff < 3_600_000) return `${Math.floor(diff / 60_000)} 分钟前`;
  const d = new Date(t);
  return `${d.getMonth() + 1}/${d.getDate()} ${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
}

function formatTokens(value: number | null | undefined): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return "—";
  if (value >= 1_000_000) return `${(value / 1_000_000).toFixed(value >= 10_000_000 ? 0 : 1)}M`;
  if (value >= 1_000) return `${(value / 1_000).toFixed(value >= 100_000 ? 0 : 1)}k`;
  return String(Math.round(value));
}

function formatCost(cost: unknown): string {
  if (typeof cost === "number" && Number.isFinite(cost)) return cost === 0 ? "" : ` · $${cost.toFixed(4).replace(/0+$/, "").replace(/\.$/, "")}`;
  if (cost && typeof cost === "object") {
    const c = cost as { amount?: unknown; currency?: unknown };
    if (typeof c.amount === "number" && Number.isFinite(c.amount)) {
      const cur = typeof c.currency === "string" ? c.currency : "USD";
      return ` · ${cur === "USD" ? "$" : `${cur} `}${c.amount.toFixed(4).replace(/0+$/, "").replace(/\.$/, "")}`;
    }
  }
  return "";
}

function turnUsageLabel(usage: unknown): string | null {
  if (!usage || typeof usage !== "object") return null;
  const u = usage as { inputTokens?: unknown; outputTokens?: unknown; totalTokens?: unknown };
  const input = typeof u.inputTokens === "number" ? u.inputTokens : null;
  const output = typeof u.outputTokens === "number" ? u.outputTokens : null;
  const total = typeof u.totalTokens === "number" ? u.totalTokens : null;
  const parts: string[] = [];
  if (input !== null) parts.push(`输入 ${formatTokens(input)}`);
  if (output !== null) parts.push(`输出 ${formatTokens(output)}`);
  if (total !== null) parts.push(`合计 ${formatTokens(total)}`);
  return parts.length > 0 ? `本轮 ${parts.join(" · ")} tokens` : null;
}

function PlanPanel({ entries }: { entries: AcpPlanEntry[] }) {
  const done = entries.filter((entry) => entry.status === "completed").length;
  return (
    <div className="rounded-xl border border-border bg-muted/20 p-2.5" data-testid="acp-plan-panel">
      <div className="flex items-center gap-1.5 text-xs font-medium">
        <ListTodo className="h-3.5 w-3.5 text-primary" aria-hidden />
        <span>执行计划</span>
        <span className="ml-auto rounded-full bg-muted px-1.5 py-0.5 text-[10px] tabular-nums text-muted-foreground">
          {done}/{entries.length}
        </span>
      </div>
      <ul className="mt-1.5 space-y-1">
        {entries.map((entry) => {
          const status = entry.status === "completed" ? "completed" : entry.status === "in_progress" ? "in_progress" : "pending";
          return (
            <li
              key={`${entry.content}:${entry.status ?? "pending"}`}
              className="flex items-start gap-1.5 text-xs leading-relaxed"
              data-testid="acp-plan-item"
              data-status={status}
            >
              {status === "completed" ? (
                <CheckCircle2 className="mt-0.5 h-3.5 w-3.5 shrink-0 text-emerald-600" aria-hidden />
              ) : status === "in_progress" ? (
                <Loader2 className="mt-0.5 h-3.5 w-3.5 shrink-0 animate-spin text-primary" aria-hidden />
              ) : (
                <Circle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-muted-foreground/60" aria-hidden />
              )}
              <span className={status === "completed" ? "text-muted-foreground line-through" : "text-foreground"}>{entry.content}</span>
            </li>
          );
        })}
      </ul>
    </div>
  );
}

function appendTextBlock(turn: AcpTurn, kind: "text" | "thinking", blockId: string, piece: string): AcpTurn {
  if (!piece) return turn;
  const blocks = [...turn.blocks];
  const id = blockId || `${kind}-${blocks.length + 1}`;
  let idx = blockId ? blocks.findIndex((b) => b.kind === kind && b.id === id) : -1;
  if (idx < 0) {
    const last = blocks[blocks.length - 1];
    if (!blockId && last && last.kind === kind) idx = blocks.length - 1;
  }
  if (idx < 0) {
    const next = (kind === "thinking"
      ? { kind: "thinking", id, text: piece }
      : { kind: "text", id, text: piece }) as AcpBlock;
    blocks.push(next);
    return { ...turn, blocks };
  }
  const existing = blocks[idx] as { kind: string; id: string; text: string };
  blocks[idx] = { ...existing, text: `${existing.text ?? ""}${piece}` } as AcpBlock;
  return { ...turn, blocks };
}

function toTrailBlock(block: AcpToolTrailBlock): ToolTrailBlock {
  return {
    kind: "toolTrail",
    id: block.id,
    turn: block.turn ?? 0,
    step: block.step ?? 0,
    name: block.name,
    argsSummary: block.argsSummary ?? "",
    status: block.status,
    ...(block.durationMs !== undefined ? { durationMs: block.durationMs } : {}),
    ...(block.resultSummary !== undefined ? { resultSummary: block.resultSummary } : {}),
    ...(block.rawInputText ? { rawInputText: block.rawInputText } : {}),
    ...(block.resultFull ? { resultFull: block.resultFull } : {}),
    ...(block.diffs && block.diffs.length > 0 ? { diffs: block.diffs } : {}),
  };
}

function groupByWorkspace(sessions: AcpSessionSummary[]): Array<{ cwd: string; items: AcpSessionSummary[] }> {
  const map = new Map<string, AcpSessionSummary[]>();
  for (const s of sessions) {
    const arr = map.get(s.cwd);
    if (arr) arr.push(s);
    else map.set(s.cwd, [s]);
  }
  return [...map.entries()]
    .map(([cwd, items]) => ({
      cwd,
      items: [...items].sort((a, b) => String(b.updatedAt).localeCompare(String(a.updatedAt))),
    }))
    .sort((a, b) => String(b.items[0]?.updatedAt ?? "").localeCompare(String(a.items[0]?.updatedAt ?? "")));
}

function TurnView({
  turn,
  harnessLabel,
  streaming,
  highlighted = false,
}: {
  turn: AcpTurn;
  harnessLabel: string;
  streaming: boolean;
  highlighted?: boolean;
}) {
  const [preview, setPreview] = useState<ImageLightboxImage | null>(null);
  const hasText = turn.blocks.some((b) => b.kind === "text" && b.text.trim() !== "");
  const usageLabel = turnUsageLabel(turn.usage);
  return (
    <div
      id={`acp-turn-${turn.id}`}
      className={`space-y-2 rounded-xl transition-all duration-500 ${
        highlighted ? "bg-primary/[0.04] ring-2 ring-primary/50 ring-offset-2 ring-offset-background" : ""
      }`}
      data-testid="acp-turn"
      data-turn-id={turn.id}
      data-status={turn.status}
      data-highlighted={highlighted ? "true" : "false"}
    >
      <div className="flex flex-col items-end gap-1">
        {turn.userText ? (
          <div
            className="max-w-[82%] whitespace-pre-wrap break-words rounded-2xl bg-primary px-3.5 py-2 text-sm leading-relaxed text-primary-foreground"
            data-testid="acp-user-message"
          >
            {turn.userText}
          </div>
        ) : null}
        {turn.attachments && turn.attachments.length > 0 ? (
          <div className="flex flex-wrap items-end justify-end gap-1.5" data-testid="acp-user-attachments">
            {turn.attachments.map((attachment) => {
              const isImage = attachment.kind === "image" || String(attachment.mimeType ?? "").startsWith("image/");
              if (isImage && attachment.url) {
                return (
                  <button
                    key={attachment.id}
                    type="button"
                    className="overflow-hidden rounded-xl border border-border bg-muted transition-opacity hover:opacity-90"
                    title={`${attachment.name}（点击查看大图）`}
                    onClick={() => setPreview({ src: attachment.url as string, alt: attachment.name })}
                    data-testid="acp-user-image"
                  >
                    <img src={attachment.url} alt={attachment.name} className="h-28 w-auto max-w-[240px] object-cover" />
                  </button>
                );
              }
              return (
                <span
                  key={attachment.id}
                  className="inline-flex max-w-[240px] items-center rounded-full border border-border bg-muted px-2 py-0.5 text-[11px] text-muted-foreground"
                  title={attachment.name}
                  data-testid="acp-user-attachment"
                >
                  <span className="truncate">附件 · {attachment.name}</span>
                </span>
              );
            })}
          </div>
        ) : null}
      </div>

      <div className="space-y-1.5" data-testid="acp-assistant-message">
        {turn.blocks.map((block) => {
          if (block.kind === "thinking") {
            const thinking = block as AcpThinkingBlock;
            return (
              <details
                key={block.id}
                className="group/think rounded-lg border border-border/60 bg-muted/20"
                data-testid="acp-thinking"
              >
                <summary className="flex cursor-pointer list-none items-center gap-1.5 px-2.5 py-1.5 text-xs text-muted-foreground transition-colors hover:bg-muted/40">
                  <ChevronDown className="h-3.5 w-3.5 shrink-0 transition-transform group-open/think:rotate-180" aria-hidden />
                  <span className="font-medium">思考过程</span>
                  <span className="tabular-nums text-[11px] opacity-70">{thinking.text.length} 字</span>
                </summary>
                <pre className="max-h-72 overflow-auto whitespace-pre-wrap break-words px-3 pb-2.5 font-sans text-xs leading-relaxed text-muted-foreground">
                  {thinking.text}
                </pre>
              </details>
            );
          }
          if (block.kind === "toolTrail") {
            return (
              <div
                key={block.id}
                className="rounded-lg border border-border/50 bg-muted/10 px-1.5 py-1"
                data-testid="acp-tool-trail"
              >
                <ToolTrail block={toTrailBlock(block as AcpToolTrailBlock)} />
              </div>
            );
          }
          return (
            <div key={block.id} className="rounded-lg px-0.5 text-sm leading-relaxed" data-testid="acp-text-block">
              <StreamingMarkdown text={block.text} live={streaming && turn.status === "running"} />
            </div>
          );
        })}

        {turn.plan && turn.plan.length > 0 ? <PlanPanel entries={turn.plan} /> : null}

        {turn.status === "running" && (
          <div className="flex items-center gap-2 px-0.5 py-1 text-xs text-muted-foreground" data-testid="acp-running">
            <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden />
            {hasText
              ? "模型仍在处理…"
              : `${harnessLabel} 正在启动 / 思考…（首次启动 ACP 可能约需 30 秒）`}
          </div>
        )}

        {turn.status === "error" && turn.error && (
          <div
            className="rounded-lg border border-destructive/40 bg-destructive/5 px-2.5 py-2 text-xs text-destructive"
            data-testid="acp-error"
            role="alert"
          >
            {turn.error}
          </div>
        )}

        {turn.status === "cancelled" && (
          <div className="px-0.5 text-xs text-muted-foreground" data-testid="acp-cancelled">
            已停止本轮生成
          </div>
        )}

        {usageLabel ? (
          <div className="px-0.5 text-[11px] tabular-nums text-muted-foreground" data-testid="acp-turn-usage">
            {usageLabel}
          </div>
        ) : null}
      </div>
      <ImageLightbox image={preview} onClose={() => setPreview(null)} />
    </div>
  );
}

const EMPTY_COMMANDS: AcpAvailableCommand[] = [];

export function AcpChatView({ onOpenClassic }: AcpChatViewProps) {
  const [harnesses, setHarnesses] = useState<AcpHarnessInfo[]>([]);
  const [home, setHome] = useState("");
  const [defaultCwd, setDefaultCwd] = useState("");
  const [sessions, setSessions] = useState<AcpSessionSummary[]>([]);
  const [turnsBySession, setTurnsBySession] = useState<Record<string, AcpTurn[]>>({});
  const [commandsBySession, setCommandsBySession] = useState<Record<string, AcpAvailableCommand[]>>({});
  const [pendingPermissionsBySession, setPendingPermissionsBySession] = useState<Record<string, AcpPermissionRequest[]>>({});
  const [contextUsageBySession, setContextUsageBySession] = useState<Record<string, AcpContextUsage | null>>({});
  const [permissionBusyId, setPermissionBusyId] = useState<string | null>(null);
  const [searchQuery, setSearchQuery] = useState("");
  const [editingSessionId, setEditingSessionId] = useState<string | null>(null);
  const [editTitle, setEditTitle] = useState("");
  const skipRenameBlurRef = useRef(false);
  const [workspaceOpen, setWorkspaceOpen] = useState<boolean>(() => {
    const stored = readLs(LS.workspaceOpen);
    if (stored === "1") return true;
    if (stored === "0") return false;
    return typeof window !== "undefined" && window.innerWidth >= 1280;
  });
  const [activeId, setActiveId] = useState<string | null>(null);
  const [harness, setHarness] = useState("");
  const [model, setModel] = useState("");
  const [cwd, setCwd] = useState("");
  const [draft, setDraft] = useState("");
  const [loading, setLoading] = useState(true);
  const [bootError, setBootError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [streaming, setStreaming] = useState<Record<string, boolean>>({});
  const [showJumpToBottom, setShowJumpToBottom] = useState(false);
  const [voiceAvailable, setVoiceAvailable] = useState(false);
  const [voiceState, setVoiceState] = useState<ComposerVoiceState>({ phase: "idle", error: null, available: false, supported: false });
  const [audioRecordingState, setAudioRecordingState] = useState<ComposerVoiceState>({ phase: "idle", error: null });
  const controllersRef = useRef<Record<string, AbortController>>({});
  const [highlightedTurn, setHighlightedTurn] = useState<{ sessionId: string; turnId: string } | null>(null);
  const highlightTimerRef = useRef<number | null>(null);
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const bootedRef = useRef(false);
  const activeIdRef = useRef<string | null>(null);
  const openSeqRef = useRef(0);
  activeIdRef.current = activeId;
  const draftRef = useRef(draft);
  draftRef.current = draft;
  const sessionsRef = useRef(sessions);
  sessionsRef.current = sessions;
  const draftsByKeyRef = useRef<Record<string, string>>({});
  const draftsLoadedRef = useRef(false);
  if (!draftsLoadedRef.current) {
    draftsLoadedRef.current = true;
    draftsByKeyRef.current = readDraftMap();
  }
  const attachmentDraftsRef = useRef<Record<string, ComposerAttachmentItem[]>>({});
  const attachmentsLoadedRef = useRef(false);
  if (!attachmentsLoadedRef.current) {
    attachmentsLoadedRef.current = true;
    attachmentDraftsRef.current = readAttachmentDraftMap();
  }
  const attachmentsHydratedRef = useRef(false);
  const commandsBySessionRef = useRef(commandsBySession);
  commandsBySessionRef.current = commandsBySession;
  const commandsReadyRef = useRef<Set<string>>(new Set());
  const warmCommandsPromiseRef = useRef<Map<string, Promise<AcpAvailableCommand[]>>>(new Map());
  const stickToBottomRef = useRef(true);
  const configRef = useRef({ harness, cwd, defaultCwd, model, harnesses });
  configRef.current = { harness, cwd, defaultCwd, model, harnesses };
  const ensureSessionRef = useRef<() => Promise<string>>(async () => {
    throw new Error("ACP 对话尚未初始化");
  });
  const ensureSessionPromiseRef = useRef<Promise<string> | null>(null);
  const refreshVoiceStatusRef = useRef<() => Promise<void>>(async () => {});
  const insertTranscriptRef = useRef<(text: string) => void>(() => {});
  const recorderRef = useRef<VoiceRecorder<BlobLike> | null>(null);
  const audioRecorderRef = useRef<VoiceRecorder<BlobLike> | null>(null);
  const attachmentsRef = useRef<{ addFiles: (files: readonly File[]) => void } | null>(null);

  const activeSession = useMemo(
    () => (activeId ? sessions.find((s) => s.id === activeId) ?? null : null),
    [activeId, sessions],
  );
  const activeTurns = activeId ? turnsBySession[activeId] ?? [] : [];
  const activeStreaming = activeId ? Boolean(streaming[activeId]) : false;
  const currentHarness = useMemo(
    () => harnesses.find((h) => h.id === (activeSession?.harness ?? harness)) ?? harnesses.find((h) => h.id === harness) ?? null,
    [activeSession?.harness, harness, harnesses],
  );
  const selectedHarnessId = activeSession?.harness ?? harness;
  const selectedModel = activeSession ? activeSession.model ?? "" : model;
  const shownCwd = cwd;
  const workspaceCwd = activeSession?.cwd || cwd.trim() || defaultCwd;
  const activeCommands = activeId ? commandsBySession[activeId] ?? EMPTY_COMMANDS : EMPTY_COMMANDS;

  const refreshVoiceStatus = useCallback(async () => {
    try {
      const status = await fetchVoiceStatus();
      const supported = recordingSupported();
      const available = Boolean(status.available) && supported;
      setVoiceAvailable(available);
      setVoiceState((prev) => ({ ...prev, available, supported }));
    } catch {
      setVoiceAvailable(false);
      setVoiceState((prev) => ({ ...prev, available: false, supported: false }));
    }
  }, []);
  refreshVoiceStatusRef.current = refreshVoiceStatus;

  // `/` commands are advertised by the ACP agent only after `session/new`.
  // Warm a fresh draft session (or an existing one whose command list was
  // never persisted) the first time the user opens the slash menu.
  const loadCommandsForSlash = useCallback(async (): Promise<AcpAvailableCommand[]> => {
    let sid: string;
    try {
      sid = activeIdRef.current ?? (await ensureSessionRef.current());
    } catch {
      return [];
    }
    const cached = commandsBySessionRef.current[sid];
    if (cached && cached.length > 0) return cached;
    if (commandsReadyRef.current.has(sid)) return cached ?? [];
    let pending = warmCommandsPromiseRef.current.get(sid);
    if (!pending) {
      pending = (async () => {
        try {
          const res = await warmAcpSession(sid);
          const commands = Array.isArray(res.availableCommands) ? res.availableCommands : [];
          commandsReadyRef.current.add(sid);
          commandsBySessionRef.current = { ...commandsBySessionRef.current, [sid]: commands };
          setCommandsBySession((prev) => ({ ...prev, [sid]: commands }));
          return commands;
        } catch (err) {
          setNotice(`加载 / 命令失败：${errorMessage(err)}`);
          return [];
        } finally {
          warmCommandsPromiseRef.current.delete(sid);
        }
      })();
      warmCommandsPromiseRef.current.set(sid, pending);
    }
    return await pending;
  }, []);

  const focusComposer = () => {
    requestAnimationFrame(() => textareaRef.current?.focus());
  };

  const scrollTranscriptToBottom = () => {
    stickToBottomRef.current = true;
    setShowJumpToBottom(false);
    const el = scrollRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  };

  const handleTranscriptScroll = () => {
    const el = scrollRef.current;
    if (!el) return;
    const distance = el.scrollHeight - el.scrollTop - el.clientHeight;
    const nearBottom = distance < 80;
    stickToBottomRef.current = nearBottom;
    setShowJumpToBottom(!nearBottom && activeTurns.length > 0);
  };

  // Attachments are uploaded to a concrete facet session; if the user stages a
  // file before the first turn, ensureSessionRef lazily creates that session.
  const attachments = useComposerAttachments({
    upload: async (file, { signal }) => {
      const sid = await ensureSessionRef.current();
      const uploaded = await uploadAcpAttachment(sid, file, signal);
      return {
        name: uploaded.name,
        size: uploaded.size,
        mimeType: uploaded.mimeType,
        kind: uploaded.kind,
        meta: { id: uploaded.id, ...(uploaded.url ? { url: uploaded.url } : {}) },
      };
    },
  });
  attachmentsRef.current = attachments;
  const attachmentItems = attachments.items;
  const restoreAttachments = attachments.restore;

  useEffect(() => {
    if (!attachmentsHydratedRef.current) return;
    const key = activeId ?? "__new__";
    const next = snapshotAttached(attachmentItems);
    const prev = attachmentDraftsRef.current[key] ?? [];
    if (JSON.stringify(prev) === JSON.stringify(next)) return;
    if (next.length > 0) attachmentDraftsRef.current[key] = next;
    else delete attachmentDraftsRef.current[key];
    writeAttachmentDraftMap(attachmentDraftsRef.current);
  }, [activeId, attachmentItems]);

  const applyDraft = (text: string) => {
    const key = activeIdRef.current ?? "__new__";
    draftRef.current = text;
    if (text) draftsByKeyRef.current[key] = text;
    else delete draftsByKeyRef.current[key];
    writeDraftMap(draftsByKeyRef.current);
    setDraft(text);
  };

  insertTranscriptRef.current = (text) => {
    const next = composeTranscript(draftRef.current, text);
    if (next === null) return;
    applyDraft(next);
    requestAnimationFrame(() => textareaRef.current?.focus());
  };

  // Voice uses the shared cross-client state machine and platform ASR; facet
  // only proxies /api/voice/* to the platform gateway (same-origin).
  if (recorderRef.current === null) {
    recorderRef.current = new VoiceRecorder<BlobLike>({
      adapter: createBrowserRecorderAdapter(),
      upload: async (take) => transcribeAudio(take.artifact as unknown as Blob, take.fileName),
      insert: (text) => insertTranscriptRef.current(text),
      onPhase: (phase, failure) => {
        if (phase === "error") {
          if (failure) void refreshVoiceStatusRef.current();
          const message =
            failure?.code === "permission_denied"
              ? "没有麦克风权限，请在浏览器中允许后重试"
              : failure?.message || "语音输入失败";
          setVoiceState((prev) => ({ ...prev, phase: "error", error: message }));
          return;
        }
        setVoiceState((prev) => ({
          ...prev,
          phase: phase === "recording" ? "recording" : phase === "transcribing" ? "transcribing" : "idle",
          error: null,
        }));
      },
    });
  }
  const recorder = recorderRef.current;

  // Recordings are staged through the same attachment pipeline as picked files:
  // the recorded WAV becomes an audio attachment (never silently discarded),
  // so the agent receives the actual recording rather than only a transcript.
  if (audioRecorderRef.current === null) {
    audioRecorderRef.current = new VoiceRecorder<BlobLike>({
      adapter: createBrowserRecorderAdapter(),
      autoStopMs: MAX_RECORDING_MS,
      preflight: (take) =>
        take.artifact.size > MAX_RECORDING_BYTES
          ? { ok: false, reason: "录音过大（最大 20MB）" }
          : { ok: true },
      upload: async (take) => {
        const blob = take.artifact as unknown as Blob;
        const name = take.fileName || "recording.wav";
        const file = new File([blob], name, { type: blob.type || "audio/wav" });
        attachmentsRef.current?.addFiles([file]);
        return { text: "" };
      },
      insert: () => {},
      onPhase: (phase, failure) => {
        if (phase === "error") {
          const message =
            failure?.code === "permission_denied"
              ? "没有麦克风权限，请在浏览器中允许后重试"
              : failure?.message || "录音失败";
          setAudioRecordingState((prev) => ({ ...prev, phase: "error", error: message }));
          return;
        }
        setAudioRecordingState((prev) => ({
          ...prev,
          phase: phase === "recording" ? "recording" : phase === "transcribing" ? "transcribing" : "idle",
          error: null,
        }));
      },
    });
  }
  const audioRecorder = audioRecorderRef.current;

  const toggleVoice = () => {
    if (!recorder) return;
    if (recorder.phase() === "recording") void recorder.stop();
    else if (recorder.phase() !== "transcribing") {
      if (audioRecorder && audioRecorder.phase() !== "idle" && audioRecorder.phase() !== "error") return;
      void recorder.start();
    }
  };

  const toggleAudioRecording = () => {
    if (!audioRecorder) return;
    if (audioRecorder.phase() === "recording") void audioRecorder.stop();
    else if (audioRecorder.phase() !== "transcribing") {
      if (recorder.phase() !== "idle" && recorder.phase() !== "error") return;
      void audioRecorder.start();
    }
  };

  useEffect(() => {
    void refreshVoiceStatus();
  }, [refreshVoiceStatus]);

  useEffect(() => {
    return () => {
      void recorderRef.current?.cancel();
      void audioRecorderRef.current?.cancel();
    };
  }, []);

  const refreshSessions = useCallback(async () => {
    try {
      const next = await listAcpSessions();
      setSessions(next);
    } catch (err) {
      setNotice(errorMessage(err));
    }
  }, []);

  useEffect(() => {
    if (bootedRef.current) return;
    bootedRef.current = true;
    let alive = true;
    (async () => {
      setLoading(true);
      setBootError(null);
      try {
        const [h, s] = await Promise.all([listAcpHarnesses(), listAcpSessions()]);
        if (!alive) return;
        setHarnesses(h.harnesses);
        setHome(h.home ?? "");
        setDefaultCwd(h.defaultCwd ?? "");
        setSessions(s);
        const installed = h.harnesses.filter((x) => x.installed);
        const savedHarness = readLs(LS.harness);
        const pick =
          (savedHarness && installed.some((x) => x.id === savedHarness) ? savedHarness : "") ||
          (installed.some((x) => x.id === "doubao") ? "doubao" : "") ||
          installed[0]?.id ||
          h.harnesses[0]?.id ||
          "";
        setHarness(pick);
        const pickInfo = h.harnesses.find((x) => x.id === pick);
        setModel(readLs(LS.model(pick)) || pickInfo?.defaultModel || "");
        setCwd(readLs(LS.cwd) || h.defaultCwd || "");

        const lastId = readLs(LS.session);
        let restoredKey = "__new__";
        if (lastId && s.some((x) => x.id === lastId)) {
          try {
            const detail = await getAcpSession(lastId);
            if (!alive) return;
            const commands = detail.availableCommands ?? [];
            if (commands.length > 0) commandsReadyRef.current.add(detail.id);
            setTurnsBySession((prev) => ({ ...prev, [detail.id]: detail.turns }));
            setCommandsBySession((prev) => ({ ...prev, [detail.id]: commands }));
            setPendingPermissionsBySession((prev) => ({ ...prev, [detail.id]: detail.pendingPermissions ?? [] }));
            setContextUsageBySession((prev) => ({ ...prev, [detail.id]: detail.contextUsage ?? null }));
            activeIdRef.current = detail.id;
            setActiveId(detail.id);
            restoredKey = detail.id;
            setHarness(detail.harness);
            setModel(detail.model || "");
            setCwd(detail.cwd);
            stickToBottomRef.current = true;
            if (detail.running) setStreaming((prev) => ({ ...prev, [detail.id]: true }));
          } catch {
            writeLs(LS.session, "");
          }
        }
        if (!alive) return;
        const restoredDraft = draftsByKeyRef.current[restoredKey] ?? "";
        draftRef.current = restoredDraft;
        setDraft(restoredDraft);
        restoreAttachments(attachmentDraftsRef.current[restoredKey] ?? []);
        attachmentsHydratedRef.current = true;
      } catch (err) {
        if (alive) setBootError(errorMessage(err));
      } finally {
        if (alive) setLoading(false);
      }
    })();
    return () => {
      alive = false;
    };
  }, [restoreAttachments]);

  const scrollKey = useMemo(() => {
    const last = activeTurns.at(-1);
    const chars =
      last?.blocks.reduce(
        (total, block) => total + (block.kind === "toolTrail" ? (block.resultSummary?.length ?? 0) : block.text.length),
        0,
      ) ?? 0;
    return `${activeId ?? ""}:${activeTurns.length}:${chars}:${activeStreaming ? 1 : 0}`;
  }, [activeId, activeTurns, activeStreaming]);

  useEffect(() => {
    const el = scrollRef.current;
    if (!el || !scrollKey) return;
    if (!stickToBottomRef.current) return;
    el.scrollTop = el.scrollHeight;
    setShowJumpToBottom(false);
  }, [scrollKey]);

  // After a reload (or opening a session that was already running in another
  // tab) there is no local SSE reader. Follow the server snapshot and keep the
  // stop button usable until the turn settles.
  useEffect(() => {
    const sid = activeId;
    if (!sid || (!activeSession?.running && !activeStreaming) || controllersRef.current[sid]) return;
    let cancelled = false;
    let timer: number | null = null;
    setStreaming((prev) => (prev[sid] ? prev : { ...prev, [sid]: true }));
    const poll = async () => {
      try {
        const detail = await getAcpSession(sid);
        if (cancelled) return;
        setTurnsBySession((prev) => ({ ...prev, [sid]: detail.turns }));
        const commands = detail.availableCommands ?? [];
        if (commands.length > 0) commandsReadyRef.current.add(sid);
        setCommandsBySession((prev) => ({ ...prev, [sid]: commands }));
        setPendingPermissionsBySession((prev) => ({ ...prev, [sid]: detail.pendingPermissions ?? [] }));
        setContextUsageBySession((prev) => ({ ...prev, [sid]: detail.contextUsage ?? prev[sid] ?? null }));
        if (detail.running) {
          timer = window.setTimeout(() => void poll(), 1_500);
        } else {
          setStreaming((prev) => {
            if (!prev[sid]) return prev;
            const next = { ...prev };
            delete next[sid];
            return next;
          });
          void refreshSessions();
        }
      } catch {
        if (cancelled) return;
        timer = window.setTimeout(() => void poll(), 3_000);
      }
    };
    void poll();
    return () => {
      cancelled = true;
      if (timer !== null) window.clearTimeout(timer);
    };
  }, [activeId, activeSession?.running, activeStreaming, refreshSessions]);

  const swapDraftFor = (targetKey: string) => {
    const currentKey = activeIdRef.current ?? "__new__";
    if (currentKey !== targetKey) {
      draftsByKeyRef.current[currentKey] = draftRef.current;
      attachmentDraftsRef.current[currentKey] = snapshotAttached(attachments.items);
      writeDraftMap(draftsByKeyRef.current);
      writeAttachmentDraftMap(attachmentDraftsRef.current);
    }
    const next = draftsByKeyRef.current[targetKey] ?? "";
    draftRef.current = next;
    setDraft(next);
    if (currentKey !== targetKey) attachments.restore(attachmentDraftsRef.current[targetKey] ?? []);
  };

  const clearToDraft = () => {
    openSeqRef.current += 1;
    swapDraftFor("__new__");
    activeIdRef.current = null;
    setActiveId(null);
    setNotice(null);
    writeLs(LS.session, "");
    stickToBottomRef.current = true;
    setShowJumpToBottom(false);
  };

  const handleHarnessChange = (id: string) => {
    setHarness(id);
    writeLs(LS.harness, id);
    const info = harnesses.find((h) => h.id === id);
    setModel(readLs(LS.model(id)) || info?.defaultModel || "");
    if (activeIdRef.current) clearToDraft();
  };

  const handleModelChange = (value: string) => {
    setModel(value);
    writeLs(LS.model(harness), value);
    if (activeIdRef.current) clearToDraft();
  };

  const handleCwdChange = (value: string) => {
    setCwd(value);
    writeLs(LS.cwd, value);
    if (activeIdRef.current) clearToDraft();
  };

  const handleNewConversation = () => {
    writeLs(LS.cwd, cwd);
    clearToDraft();
    focusComposer();
  };

  const handleContinueOutcome = (prompt: string, target: "new" | "current" = "new") => {
    if (target === "current" && activeIdRef.current) {
      const existing = draftRef.current.trim();
      applyDraft(existing ? `${existing}\n\n${prompt}` : prompt);
      focusComposer();
      return;
    }
    writeLs(LS.cwd, cwd);
    if (activeIdRef.current) clearToDraft();
    const existing = draftRef.current.trim();
    applyDraft(existing ? `${existing}\n\n${prompt}` : prompt);
    focusComposer();
  };

  const ensureSession = async (): Promise<string> => {
    if (activeIdRef.current) return activeIdRef.current;
    // Multiple files staged in parallel (or a file picked while a first turn
    // is being sent) must all land in ONE lazily created session.
    if (ensureSessionPromiseRef.current) return ensureSessionPromiseRef.current;
    const task = (async () => {
      const cfg = configRef.current;
      const chosen = cfg.harnesses.find((h) => h.id === cfg.harness);
      if (!chosen?.installed) {
        const message = "请先选择本机已安装的 ACP harness";
        setNotice(message);
        throw new Error(message);
      }
      const targetCwd = cfg.cwd.trim() || cfg.defaultCwd;
      if (!targetCwd) {
        const message = "请填写工作目录";
        setNotice(message);
        throw new Error(message);
      }
      const targetModel = cfg.model.trim() || null;
      // Reuse an empty session created by an earlier warm/upload for the same
      // config instead of accumulating hidden 0-turn sessions in the data dir.
      const reusable = sessionsRef.current.find(
        (s) =>
          s.turnCount === 0 &&
          !s.running &&
          s.harness === cfg.harness &&
          s.cwd === targetCwd &&
          (s.model ?? null) === targetModel,
      );
      const created =
        reusable ??
        (await createAcpSession({
          harness: cfg.harness,
          cwd: targetCwd,
          model: targetModel,
        }));
      // The unsent new-conversation draft now belongs to this lazily created
      // session; a future "新建对话" should start from a blank draft.
      draftsByKeyRef.current[created.id] = draftRef.current;
      draftsByKeyRef.current.__new__ = "";
      writeDraftMap(draftsByKeyRef.current);
      const carriedAttachments = attachmentDraftsRef.current.__new__ ?? [];
      if (carriedAttachments.length > 0) attachmentDraftsRef.current[created.id] = carriedAttachments;
      delete attachmentDraftsRef.current.__new__;
      writeAttachmentDraftMap(attachmentDraftsRef.current);
      activeIdRef.current = created.id;
      if (!reusable) {
        setSessions((prev) => [created, ...prev.filter((s) => s.id !== created.id)]);
        setTurnsBySession((prev) => ({ ...prev, [created.id]: [] }));
        commandsBySessionRef.current = { ...commandsBySessionRef.current, [created.id]: [] };
        setCommandsBySession((prev) => ({ ...prev, [created.id]: [] }));
      } else if (!turnsBySession[created.id]) {
        setTurnsBySession((prev) => ({ ...prev, [created.id]: [] }));
      }
      setActiveId(created.id);
      writeLs(LS.session, created.id);
      writeLs(LS.harness, created.harness);
      writeLs(LS.cwd, created.cwd);
      return created.id;
    })();
    ensureSessionPromiseRef.current = task;
    try {
      return await task;
    } finally {
      if (ensureSessionPromiseRef.current === task) ensureSessionPromiseRef.current = null;
    }
  };
  ensureSessionRef.current = ensureSession;

  const openSession = async (id: string) => {
    if (id === activeIdRef.current) {
      openSeqRef.current += 1;
      return;
    }
    const seq = ++openSeqRef.current;
    setNotice(null);
    try {
      const detail = await getAcpSession(id);
      if (seq !== openSeqRef.current) return;
      swapDraftFor(id);
      const commands = detail.availableCommands ?? [];
      if (commands.length > 0) commandsReadyRef.current.add(id);
      setTurnsBySession((prev) => ({ ...prev, [detail.id]: detail.turns }));
      setCommandsBySession((prev) => ({ ...prev, [detail.id]: commands }));
      setPendingPermissionsBySession((prev) => ({ ...prev, [detail.id]: detail.pendingPermissions ?? [] }));
      setContextUsageBySession((prev) => ({ ...prev, [detail.id]: detail.contextUsage ?? null }));
      activeIdRef.current = detail.id;
      setActiveId(detail.id);
      if (detail.running) setStreaming((prev) => ({ ...prev, [detail.id]: true }));
      setHarness(detail.harness);
      setModel(detail.model || "");
      setCwd(detail.cwd);
      stickToBottomRef.current = true;
      setShowJumpToBottom(false);
      writeLs(LS.session, detail.id);
      writeLs(LS.harness, detail.harness);
      writeLs(LS.cwd, detail.cwd);
      focusComposer();
    } catch (err) {
      if (seq === openSeqRef.current) setNotice(errorMessage(err));
    }
  };

  const handleOpenOutcomeSource = async (sourceSessionId: string, turnId: string) => {
    if (!sourceSessionId || !turnId) return;
    if (sourceSessionId !== activeIdRef.current) {
      await openSession(sourceSessionId);
    }
    if (sourceSessionId !== activeIdRef.current) return;
    setHighlightedTurn({ sessionId: sourceSessionId, turnId });
  };

  useEffect(() => {
    if (!highlightedTurn || highlightedTurn.sessionId !== activeId) return;
    const selector = `[data-turn-id="${highlightedTurn.turnId.replace(/["\\]/g, "\\$&")}"]`;
    const element = document.querySelector(selector);
    if (!element) return;
    element.scrollIntoView({ block: "center", behavior: "smooth" });
    if (highlightTimerRef.current !== null) window.clearTimeout(highlightTimerRef.current);
    const target = highlightedTurn;
    highlightTimerRef.current = window.setTimeout(() => {
      highlightTimerRef.current = null;
      setHighlightedTurn((current) =>
        current && current.sessionId === target.sessionId && current.turnId === target.turnId ? null : current,
      );
    }, 2400);
  }, [activeId, highlightedTurn]);

  useEffect(
    () => () => {
      if (highlightTimerRef.current !== null) window.clearTimeout(highlightTimerRef.current);
    },
    [],
  );

  const handleDelete = async (id: string) => {
    try {
      await deleteAcpSession(id);
      openSeqRef.current += 1;
      controllersRef.current[id]?.abort();
      delete controllersRef.current[id];
      commandsReadyRef.current.delete(id);
      delete draftsByKeyRef.current[id];
      writeDraftMap(draftsByKeyRef.current);
      delete attachmentDraftsRef.current[id];
      writeAttachmentDraftMap(attachmentDraftsRef.current);
      setSessions((prev) => prev.filter((s) => s.id !== id));
      setTurnsBySession((prev) => {
        const next = { ...prev };
        delete next[id];
        return next;
      });
      setStreaming((prev) => {
        const next = { ...prev };
        delete next[id];
        return next;
      });
      setCommandsBySession((prev) => {
        const next = { ...prev };
        delete next[id];
        return next;
      });
      setPendingPermissionsBySession((prev) => {
        const next = { ...prev };
        delete next[id];
        return next;
      });
      setContextUsageBySession((prev) => {
        const next = { ...prev };
        delete next[id];
        return next;
      });
      if (editingSessionId === id) {
        setEditingSessionId(null);
        setEditTitle("");
      }
      if (activeIdRef.current === id) {
        activeIdRef.current = null;
        clearToDraft();
        restoreAttachments(attachmentDraftsRef.current.__new__ ?? []);
      }
    } catch (err) {
      setNotice(errorMessage(err));
    }
  };

  const handleCancel = async () => {
    if (!activeId || !activeStreaming) return;
    try {
      await cancelAcpTurn(activeId);
    } catch (err) {
      setNotice(errorMessage(err));
    }
  };

  const handleResolvePermission = async (permissionId: string, optionId: string | null) => {
    const sid = activeIdRef.current;
    if (!sid) return;
    setPermissionBusyId(permissionId);
    try {
      await resolveAcpPermission(sid, permissionId, optionId ? { optionId } : { cancel: true });
      setPendingPermissionsBySession((prev) => ({
        ...prev,
        [sid]: (prev[sid] ?? []).filter((item) => item.id !== permissionId),
      }));
    } catch (err) {
      setNotice(errorMessage(err));
    } finally {
      setPermissionBusyId(null);
    }
  };

  const handleRenameSession = async (id: string, rawTitle: string) => {
    const title = rawTitle.trim();
    if (!title) {
      setEditingSessionId(null);
      setEditTitle("");
      return;
    }
    try {
      const updated = await renameAcpSession(id, title);
      setSessions((prev) =>
        prev.map((item) =>
          item.id === id
            ? { ...item, title: updated.title || title, updatedAt: updated.updatedAt || item.updatedAt }
            : item,
        ),
      );
      setEditingSessionId(null);
      setEditTitle("");
    } catch (err) {
      setNotice(errorMessage(err));
    }
  };

  const toggleWorkspace = () => {
    setWorkspaceOpen((prev) => {
      const next = !prev;
      writeLs(LS.workspaceOpen, next ? "1" : "0");
      return next;
    });
  };

  const closeWorkspace = () => {
    setWorkspaceOpen(false);
    writeLs(LS.workspaceOpen, "0");
  };

  const handleSend = async () => {
    const text = draft.trim();
    const readyAttachments = attachments.attached
      .map((item) => {
        const id = typeof item.meta?.id === "string" ? item.meta.id : "";
        return id
          ? {
              id,
              name: item.name,
              mimeType: item.mimeType ?? null,
              size: item.size ?? null,
              kind: item.kind ?? null,
              ...(typeof item.meta?.url === "string" ? { url: item.meta.url } : {}),
            }
          : null;
      })
      .filter((item): item is NonNullable<typeof item> => item !== null);
    if (!text && readyAttachments.length === 0) return;
    if (attachments.uploading) return;
    if (activeStreaming) return;
    setNotice(null);
    const attachmentIds = readyAttachments.map((item) => item.id);

    try {
      const sid = await ensureSession();
      const exchangeId = `local-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
      const exchange: AcpTurn = {
        id: exchangeId,
        at: new Date().toISOString(),
        userText: text,
        attachments: readyAttachments,
        blocks: [],
        status: "running",
      };
      stickToBottomRef.current = true;
      setShowJumpToBottom(false);
      setTurnsBySession((prev) => ({ ...prev, [sid]: [...(prev[sid] ?? []), exchange] }));
      draftRef.current = "";
      draftsByKeyRef.current[sid] = "";
      draftsByKeyRef.current.__new__ = "";
      writeDraftMap(draftsByKeyRef.current);
      delete attachmentDraftsRef.current[sid];
      delete attachmentDraftsRef.current.__new__;
      writeAttachmentDraftMap(attachmentDraftsRef.current);
      setDraft("");
      attachments.clear();
      setStreaming((prev) => ({ ...prev, [sid]: true }));

      const controller = new AbortController();
      controllersRef.current[sid] = controller;
      const updateExchange = (fn: (turn: AcpTurn) => AcpTurn) => {
        setTurnsBySession((prev) => ({
          ...prev,
          [sid]: (prev[sid] ?? []).map((t) => (t.id === exchangeId ? fn(t) : t)),
        }));
      };

      let sawDone = false;
      try {
        for await (const { event, data } of streamAcpTurn(
          sid,
          { text, attachments: attachmentIds },
          controller.signal,
        )) {
          if (event === "ping") continue;
          if (event === "commands") {
            const commands = Array.isArray(data.commands) ? (data.commands as AcpAvailableCommand[]) : [];
            commandsReadyRef.current.add(sid);
            commandsBySessionRef.current = { ...commandsBySessionRef.current, [sid]: commands };
            setCommandsBySession((prev) => ({ ...prev, [sid]: commands }));
            continue;
          }
          if (event === "delta" || event === "thinking") {
            const piece = typeof data.text === "string" ? data.text : "";
            const blockId = typeof data.blockId === "string" ? data.blockId : "";
            const kind = event === "thinking" ? "thinking" : "text";
            updateExchange((turn) => appendTextBlock(turn, kind, blockId, piece));
          } else if (event === "tool") {
            const block = data.block as AcpToolTrailBlock | undefined;
            if (!block || typeof block.id !== "string") continue;
            updateExchange((turn) => {
              const index = turn.blocks.findIndex((b) => b.kind === "toolTrail" && b.id === block.id);
              const blocks = [...turn.blocks];
              if (index >= 0) blocks[index] = block;
              else blocks.push(block);
              return { ...turn, blocks };
            });
          } else if (event === "permission_request") {
            const permission = data.permission as AcpPermissionRequest | undefined;
            if (!permission || typeof permission.id !== "string") continue;
            setPendingPermissionsBySession((prev) => ({
              ...prev,
              [sid]: [...(prev[sid] ?? []).filter((item) => item.id !== permission.id), permission],
            }));
          } else if (event === "permission_resolved") {
            const permissionId = typeof data.id === "string" ? data.id : "";
            if (!permissionId) continue;
            setPendingPermissionsBySession((prev) => ({
              ...prev,
              [sid]: (prev[sid] ?? []).filter((item) => item.id !== permissionId),
            }));
          } else if (event === "plan") {
            const entries = Array.isArray(data.entries) ? (data.entries as AcpPlanEntry[]) : [];
            updateExchange((turn) => ({ ...turn, plan: entries }));
          } else if (event === "usage") {
            const nextUsage: AcpContextUsage = {
              used: typeof data.used === "number" ? data.used : null,
              size: typeof data.size === "number" ? data.size : null,
              cost: data.cost ?? null,
            };
            setContextUsageBySession((prev) => ({ ...prev, [sid]: nextUsage }));
          } else if (event === "error") {
            const message = typeof data.message === "string" ? data.message : "本轮对话失败";
            updateExchange((turn) => ({ ...turn, error: message }));
          } else if (event === "done") {
            sawDone = true;
            const status: AcpTurn["status"] =
              data.status === "done" || data.status === "error" || data.status === "cancelled"
                ? data.status
                : data.error
                  ? "error"
                  : "done";
            updateExchange((turn) => ({
              ...turn,
              status,
              error: typeof data.error === "string" ? data.error : turn.error,
              stopReason: typeof data.stopReason === "string" ? data.stopReason : turn.stopReason,
              durationMs: typeof data.durationMs === "number" ? data.durationMs : turn.durationMs,
              ...(data.usage !== undefined ? { usage: data.usage } : {}),
            }));
            if (data.contextUsage && typeof data.contextUsage === "object") {
              setContextUsageBySession((prev) => ({ ...prev, [sid]: data.contextUsage as AcpContextUsage }));
            }
          }
        }
        if (!sawDone) {
          updateExchange((turn) =>
            turn.status === "running"
              ? { ...turn, status: "error", error: turn.error || "连接提前结束，未收到完成事件" }
              : turn,
          );
        }
      } catch (err) {
        if ((err as { name?: string })?.name === "AbortError") {
          updateExchange((turn) => (turn.status === "running" ? { ...turn, status: "cancelled" } : turn));
        } else {
          const message = errorMessage(err);
          updateExchange((turn) => ({
            ...turn,
            status: turn.status === "running" ? "error" : turn.status,
            error: turn.error || message,
          }));
        }
      } finally {
        delete controllersRef.current[sid];
        setStreaming((prev) => ({ ...prev, [sid]: false }));
        void refreshSessions();
      }
    } catch (err) {
      setNotice(errorMessage(err));
    }
  };

  const visibleSessions = useMemo(
    () =>
      sessions.filter(
        (s) => s.turnCount > 0 || Boolean(streaming[s.id]) || (turnsBySession[s.id]?.length ?? 0) > 0,
      ),
    [sessions, streaming, turnsBySession],
  );
  const filteredSessions = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return visibleSessions;
    return visibleSessions.filter((s) => {
      const harnessLabel = harnesses.find((h) => h.id === s.harness)?.label ?? s.harness;
      return [s.title, s.cwd, s.harness, harnessLabel].some((value) => String(value ?? "").toLowerCase().includes(q));
    });
  }, [visibleSessions, searchQuery, harnesses]);
  const grouped = useMemo(() => groupByWorkspace(filteredSessions), [filteredSessions]);
  const activePermissions = activeId ? pendingPermissionsBySession[activeId] ?? [] : [];
  const activeContextUsage = activeId ? contextUsageBySession[activeId] ?? null : null;
  const headerHarnessId = selectedHarnessId || harness;
  const headerHarness = harnesses.find((h) => h.id === headerHarnessId) ?? currentHarness;
  const modelOptions = (() => {
    const set = new Set<string>(headerHarness?.models ?? []);
    if (selectedModel) set.add(selectedModel);
    return [...set];
  })();

  const triggerSources = useMemo<ComposerMenuSource[]>(() => {
    const commandItems = (commands: readonly AcpAvailableCommand[]) =>
      commands.map((command) => ({
        id: `cmd-${command.name}`,
        trigger: "/",
        title: `/${command.name}`,
        label: `/${command.name}`,
        description: command.description || "",
        hint: command.input?.hint ? ` ${command.input.hint}` : undefined,
        section: "ACP 命令",
        keywords: [command.name, command.description || ""],
      }));
    const slash: ComposerMenuSource =
      activeCommands.length > 0
        ? {
            trigger: "/",
            maxPerSection: 20,
            items: commandItems(activeCommands),
          }
        : {
            trigger: "/",
            maxPerSection: 20,
            // A fresh session has no commands yet: warm the ACP child on first
            // slash trigger instead of showing an empty menu forever.
            items: async (_query, { signal }) => {
              if (signal.aborted) return [];
              const commands = await loadCommandsForSlash();
              if (signal.aborted) return [];
              return commandItems(commands);
            },
          };
    const mention: ComposerMenuSource = {
      trigger: "@",
      maxPerSection: 40,
      items: async (query, { signal }) => {
        try {
          const sid = activeIdRef.current;
          let files: AcpFileSuggestion[];
          if (sid) {
            files = await listAcpFiles(sid, query, signal);
          } else {
            const cfg = configRef.current;
            const targetCwd = cfg.cwd.trim() || cfg.defaultCwd;
            if (!targetCwd) return [];
            files = await listAcpDraftFiles(targetCwd, query, signal);
          }
          return files
            .filter((file) => file.kind === "file")
            .map((file) => ({
              id: `file-${file.kind}-${file.path}`,
              trigger: "@",
              title: file.path,
              label: `@${file.path}`,
              description: "文件",
              section: "工作区文件",
              keywords: [file.name],
            }));
        } catch (err) {
          if (!signal.aborted) setNotice(errorMessage(err));
          return [];
        }
      },
    };
    return [slash, mention];
  }, [activeCommands, loadCommandsForSlash]);

  return (
    <div
      className="mx-auto flex h-[calc(100vh-9.5rem)] min-h-[560px] max-w-[1500px] gap-4"
      data-testid="facet-acp-chat"
    >
      {/* Left rail: workspace-grouped sessions (Orca layout). */}
      <aside className="flex w-72 shrink-0 flex-col rounded-xl border border-border bg-card">
        <div className="space-y-2 border-b border-border p-3">
          <div className="flex items-center justify-between gap-2">
            <div>
              <div className="text-sm font-semibold">ACP 对话</div>
              <div className="text-[11px] text-muted-foreground">多 Harness · 按工作目录</div>
            </div>
            <button
              type="button"
              onClick={() => void refreshSessions()}
              className="rounded-md p-1.5 text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
              title="刷新会话列表"
              aria-label="刷新会话列表"
              data-testid="acp-refresh"
            >
              <RefreshCw className="h-3.5 w-3.5" />
            </button>
          </div>
          <button
            type="button"
            onClick={handleNewConversation}
            className="flex w-full items-center justify-center gap-1.5 rounded-lg bg-primary px-3 py-2 text-xs font-medium text-primary-foreground transition-opacity hover:opacity-90"
            data-testid="acp-new-session"
          >
            <Plus className="h-3.5 w-3.5" />
            新建对话
          </button>
          <div className="relative">
            <Search className="pointer-events-none absolute left-2 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground" aria-hidden />
            <input
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="搜索会话、工作目录…"
              className="h-8 w-full rounded-md border border-border bg-background pl-7 pr-7 text-xs text-foreground outline-none placeholder:text-muted-foreground focus:ring-2 focus:ring-ring"
              data-testid="acp-session-search"
              aria-label="搜索会话"
            />
            {searchQuery ? (
              <button
                type="button"
                onClick={() => setSearchQuery("")}
                className="absolute right-1.5 top-1/2 -translate-y-1/2 rounded p-0.5 text-muted-foreground hover:bg-muted hover:text-foreground"
                aria-label="清空搜索"
                data-testid="acp-session-search-clear"
              >
                <X className="h-3 w-3" />
              </button>
            ) : null}
          </div>
        </div>

        <div className="flex-1 space-y-3 overflow-auto p-2" data-testid="acp-session-list">
          {loading && (
            <div className="flex items-center gap-2 px-2 py-3 text-xs text-muted-foreground">
              <Loader2 className="h-3.5 w-3.5 animate-spin" /> 加载会话…
            </div>
          )}
          {!loading && grouped.length === 0 && (
            <div className="px-2 py-3 text-xs leading-relaxed text-muted-foreground" data-testid="acp-session-empty">
              {searchQuery.trim() ? "没有匹配的会话。" : "还没有会话。选择右侧的 Harness 与工作目录，发送第一条消息即可开始。"}
            </div>
          )}
          {grouped.map((group) => (
            <div key={group.cwd} className="space-y-1">
              <div
                className="flex items-center gap-1.5 px-2 pt-1 text-[11px] font-medium text-muted-foreground"
                title={group.cwd}
              >
                <Folder className="h-3 w-3 shrink-0" aria-hidden />
                <span className="truncate">{shortPath(group.cwd, home)}</span>
              </div>
              {group.items.map((s) => {
                const isActive = s.id === activeId;
                const isRunning = Boolean(streaming[s.id]) || s.running;
                const hLabel = harnesses.find((h) => h.id === s.harness)?.label ?? s.harness;
                return (
                  <div
                    key={s.id}
                    role="button"
                    tabIndex={0}
                    onClick={() => void openSession(s.id)}
                    onKeyDown={(e) => {
                      if (e.target !== e.currentTarget) return;
                      if (e.key === "Enter" || e.key === " ") {
                        e.preventDefault();
                        void openSession(s.id);
                      }
                    }}
                    className={`group flex cursor-pointer items-start gap-2 rounded-lg px-2 py-1.5 text-left outline-none transition-colors focus-visible:ring-2 focus-visible:ring-ring ${
                      isActive ? "bg-primary/10 text-foreground" : "text-muted-foreground hover:bg-muted/60 hover:text-foreground"
                    }`}
                    data-testid={`acp-session-item-${s.id}`}
                    data-active={isActive ? "true" : "false"}
                  >
                    <MessageSquarePlus className="mt-0.5 h-3.5 w-3.5 shrink-0 opacity-70" aria-hidden />
                    <div className="min-w-0 flex-1">
                      {editingSessionId === s.id ? (
                        <input
                          value={editTitle}
                          onChange={(e) => setEditTitle(e.target.value)}
                          onClick={(e) => e.stopPropagation()}
                          onKeyDown={(e) => {
                            if (e.key === "Enter") {
                              e.preventDefault();
                              skipRenameBlurRef.current = true;
                              void handleRenameSession(s.id, editTitle);
                            } else if (e.key === "Escape") {
                              e.preventDefault();
                              skipRenameBlurRef.current = true;
                              setEditingSessionId(null);
                              setEditTitle("");
                            }
                          }}
                          onBlur={() => {
                            // Enter/Escape already settled the edit; avoid a duplicate or cancelled save.
                            if (skipRenameBlurRef.current) {
                              skipRenameBlurRef.current = false;
                              return;
                            }
                            // Save on blur only when there is a pending title edit.
                            if (editingSessionId === s.id) void handleRenameSession(s.id, editTitle);
                          }}
                          className="h-6 w-full rounded border border-border bg-background px-1.5 text-xs text-foreground outline-none focus:ring-2 focus:ring-ring"
                          data-testid="acp-rename-input"
                          aria-label="会话标题"
                          autoFocus
                        />
                      ) : (
                        <div className="flex items-center gap-1.5">
                          <span className="truncate text-xs font-medium" title={s.title || "新对话"}>{s.title || "新对话"}</span>
                          {isRunning && (
                            <span className="inline-flex shrink-0 items-center gap-1 rounded-full bg-primary/15 px-1.5 py-0.5 text-[10px] text-primary">
                              <Loader2 className="h-2.5 w-2.5 animate-spin" /> 运行
                            </span>
                          )}
                        </div>
                      )}
                      <div className="mt-0.5 flex items-center gap-1.5 text-[10px] opacity-75">
                        <span className="truncate">{hLabel}</span>
                        <span>·</span>
                        <span className="shrink-0">{formatUpdated(s.updatedAt)}</span>
                        {typeof s.turnCount === "number" && (
                          <>
                            <span>·</span>
                            <span className="shrink-0">{s.turnCount} 轮</span>
                          </>
                        )}
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        setEditingSessionId(s.id);
                        setEditTitle(s.title || "");
                      }}
                      className="shrink-0 rounded p-1 text-muted-foreground opacity-50 transition-opacity hover:bg-muted hover:text-foreground focus-visible:opacity-100 group-focus-within:opacity-100 group-hover:opacity-100"
                      title="重命名会话"
                      aria-label="重命名会话"
                      data-testid={`acp-rename-session-${s.id}`}
                    >
                      <Pencil className="h-3 w-3" />
                    </button>
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        if (isRunning && !window.confirm(`会话「${s.title || "新对话"}」正在生成，删除会立即停止本轮生成。确定删除？`)) return;
                        if (!isRunning && !window.confirm(`确定删除会话「${s.title || "新对话"}」？消息和附件会一并删除，且不可恢复。`)) return;
                        void handleDelete(s.id);
                      }}
                      className="shrink-0 rounded p-1 text-muted-foreground opacity-50 transition-opacity hover:bg-destructive/10 hover:text-destructive focus-visible:opacity-100 group-focus-within:opacity-100 group-hover:opacity-100"
                      title="删除会话"
                      aria-label="删除会话"
                    >
                      <Trash2 className="h-3 w-3" />
                    </button>
                  </div>
                );
              })}
            </div>
          ))}
        </div>

        <div className="space-y-1 border-t border-border p-2 text-[11px] text-muted-foreground">
          {onOpenClassic && (
            <button
              type="button"
              onClick={onOpenClassic}
              className="w-full rounded-md px-2 py-1.5 text-left transition-colors hover:bg-muted hover:text-foreground"
              data-testid="acp-open-classic"
            >
              切换到壹座多智能体对话（dsh）→
            </button>
          )}
          <div className="px-2 pb-0.5 opacity-75">会话记录保存在本机 facet 数据目录</div>
        </div>
      </aside>

      {/* Main conversation panel. */}
      <section className="flex min-w-0 flex-1 flex-col rounded-xl border border-border bg-card">
        <header className="space-y-2 border-b border-border p-3">
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-[11px] font-medium text-muted-foreground">Harness</span>
            <select
              className="h-8 rounded-md border border-border bg-background px-2 text-xs text-foreground outline-none focus:ring-2 focus:ring-ring"
              value={headerHarnessId}
              onChange={(e) => handleHarnessChange(e.target.value)}
              data-testid="acp-harness-select"
              aria-label="选择 Harness"
            >
              {harnesses.map((h) => (
                <option key={h.id} value={h.id} disabled={!h.installed}>
                  {h.label}（{h.installed ? h.id : "未安装"}）
                </option>
              ))}
            </select>

            <span className="ml-1 text-[11px] font-medium text-muted-foreground">模型</span>
            <select
              className="h-8 max-w-[240px] rounded-md border border-border bg-background px-2 text-xs text-foreground outline-none focus:ring-2 focus:ring-ring"
              value={selectedModel}
              onChange={(e) => handleModelChange(e.target.value)}
              data-testid="acp-model-select"
              aria-label="选择模型"
            >
              <option value="">默认模型</option>
              {modelOptions.map((m) => (
                <option key={m} value={m}>
                  {m}
                </option>
              ))}
            </select>

            <span
              className="ml-auto inline-flex items-center gap-1.5 rounded-full border border-border px-2 py-0.5 text-[11px] text-muted-foreground"
              data-testid="acp-status-badge"
            >
              <span
                className={`h-1.5 w-1.5 rounded-full ${
                  activeStreaming ? "animate-pulse bg-primary" : activeSession ? "bg-emerald-500" : "bg-muted-foreground/50"
                }`}
              />
              {activeStreaming
                ? "流式回复中"
                : activeSession
                  ? `${harnesses.find((h) => h.id === activeSession.harness)?.label ?? activeSession.harness} · 已连接`
                  : "新对话"}
            </span>
            {activeContextUsage && (activeContextUsage.used !== null || activeContextUsage.size !== null) ? (
              <span
                className="inline-flex items-center gap-1 rounded-full border border-border px-2 py-0.5 text-[11px] tabular-nums text-muted-foreground"
                data-testid="acp-context-usage"
                title="当前会话上下文窗口用量"
              >
                上下文 {formatTokens(activeContextUsage.used)} / {formatTokens(activeContextUsage.size)}
                {formatCost(activeContextUsage.cost)}
              </span>
            ) : null}
          </div>

          <div className="flex items-center gap-2">
            <Folder className="h-3.5 w-3.5 shrink-0 text-muted-foreground" aria-hidden />
            <input
              className="h-8 min-w-0 flex-1 rounded-md border border-border bg-background px-2 font-mono text-xs text-foreground outline-none focus:ring-2 focus:ring-ring"
              value={shownCwd}
              onChange={(e) => handleCwdChange(e.target.value)}
              placeholder="工作目录，例如 ~/repo 或 /path/to/repo"
              data-testid="acp-cwd-input"
              aria-label="工作目录"
              title={activeSession ? `当前会话工作目录：${activeSession.cwd}` : "新会话工作目录"}
            />
            <button
              type="button"
              onClick={handleNewConversation}
              className="inline-flex h-8 shrink-0 items-center gap-1 rounded-md border border-border px-2.5 text-xs text-foreground transition-colors hover:bg-muted"
              title="用当前 Harness / 模型 / 目录开始新对话"
              data-testid="acp-new-with-config"
            >
              <Plus className="h-3.5 w-3.5" />
              新会话
            </button>
            <button
              type="button"
              onClick={toggleWorkspace}
              aria-pressed={workspaceOpen}
              className={`inline-flex h-8 shrink-0 items-center gap-1 rounded-md border px-2.5 text-xs transition-colors ${
                workspaceOpen
                  ? "border-primary/40 bg-primary/10 text-primary"
                  : "border-border text-foreground hover:bg-muted"
              }`}
              title={workspaceOpen ? "收起产出面板" : "打开产出面板：文档 / 看板 / 规则 / 验证 / 记忆（文件 / Git / 终端在底层）"}
              data-testid="acp-workspace-toggle"
            >
              {workspaceOpen ? <PanelRightClose className="h-3.5 w-3.5" /> : <PanelRightOpen className="h-3.5 w-3.5" />}
              产出
            </button>
          </div>
          {activeSession && activeTurns.length > 0 && (
            <div className="text-[11px] text-muted-foreground" data-testid="acp-session-config-hint">
              正在查看历史会话；修改 Harness、模型或工作目录会自动开始新对话，原会话保留在左侧。
            </div>
          )}
        </header>

        <div className="relative flex min-h-0 flex-1">
          <div
            ref={scrollRef}
            onScroll={handleTranscriptScroll}
            className="min-h-0 flex-1 overflow-auto px-4 py-4"
            data-testid="acp-transcript"
          >
            {loading ? (
            <div className="flex h-full items-center justify-center gap-2 text-sm text-muted-foreground">
              <Loader2 className="h-4 w-4 animate-spin" /> 正在连接 Facet ACP 对话…
            </div>
          ) : bootError ? (
            <div className="mx-auto mt-10 max-w-md rounded-lg border border-destructive/40 bg-destructive/5 p-4 text-sm text-destructive" role="alert">
              <div className="font-medium">无法加载 ACP 对话</div>
              <div className="mt-1 text-xs">{bootError}</div>
              <button
                type="button"
                onClick={() => window.location.reload()}
                className="mt-3 rounded-md border border-border px-2.5 py-1.5 text-xs text-foreground hover:bg-muted"
              >
                重试
              </button>
            </div>
          ) : activeTurns.length === 0 ? (
            <div className="flex h-full flex-col items-center justify-center gap-5 text-center" data-testid="acp-welcome">
              <div className="rounded-2xl bg-primary/10 p-3 text-primary">
                <MessageSquarePlus className="h-6 w-6" aria-hidden />
              </div>
              <div className="max-w-lg space-y-1.5">
                <h2 className="text-xl font-semibold tracking-tight">Facet ACP 对话</h2>
                <p className="text-sm leading-relaxed text-muted-foreground">
                  选择一个本机已安装的 ACP Harness 开始对话。流式 Markdown、可折叠思考过程与工具轨迹，
                  每个会话按工作目录保留完整历史。
                </p>
              </div>
              <div className="grid w-full max-w-2xl grid-cols-2 gap-2 sm:grid-cols-4" data-testid="acp-harness-cards">
                {harnesses.map((h) => {
                  const selected = h.id === selectedHarnessId;
                  return (
                    <button
                      key={h.id}
                      type="button"
                      disabled={!h.installed}
                      onClick={() => handleHarnessChange(h.id)}
                      className={`rounded-xl border p-3 text-left transition-colors ${
                        selected
                          ? "border-primary bg-primary/5"
                          : "border-border bg-background hover:border-primary/40 hover:bg-muted/40"
                      } ${!h.installed ? "cursor-not-allowed opacity-45" : ""}`}
                      data-testid={`acp-harness-card-${h.id}`}
                    >
                      <div className="flex items-center justify-between gap-1">
                        <span className="text-xs font-semibold">{h.label}</span>
                        {selected && <span className="h-1.5 w-1.5 rounded-full bg-primary" />}
                      </div>
                      <div className="mt-1 font-mono text-[10px] text-muted-foreground">{h.id}</div>
                      <div className={`mt-2 text-[10px] ${h.installed ? "text-emerald-600" : "text-muted-foreground"}`}>
                        {h.installed ? "已安装 · 可对话" : "未安装"}
                      </div>
                    </button>
                  );
                })}
              </div>
              <div className="text-[11px] text-muted-foreground">
                当前：{shortPath(shownCwd || defaultCwd, home)} · {currentHarness?.label ?? "未选择 Harness"} ·{" "}
                {selectedModel || "默认模型"}
              </div>
            </div>
          ) : (
            <div className="mx-auto max-w-3xl space-y-5">
              {activeTurns.map((turn) => (
                <TurnView
                  key={turn.id}
                  turn={turn}
                  harnessLabel={currentHarness?.label ?? sampleHarnessLabel(activeSession, harnesses) ?? "ACP"}
                  streaming={Boolean(activeId && streaming[activeId])}
                  highlighted={
                    highlightedTurn?.sessionId === activeId && highlightedTurn?.turnId === turn.id
                  }
                />
              ))}
            </div>
          )}
          </div>
          {showJumpToBottom && (
            <button
              type="button"
              onClick={scrollTranscriptToBottom}
              className="absolute bottom-3 right-4 z-10 inline-flex items-center gap-1 rounded-full border border-border bg-card px-2.5 py-1 text-[11px] text-foreground shadow-md transition-colors hover:bg-muted"
              data-testid="acp-jump-to-bottom"
              title="回到底部"
            >
              <ArrowDown className="h-3 w-3" aria-hidden />
              回到底部
            </button>
          )}
        </div>

        {activePermissions.length > 0 && (
          <div className="mx-3 mb-2 space-y-2" data-testid="acp-permission-stack">
            {activePermissions.map((permission) => (
              <div
                key={permission.id}
                className="rounded-xl border border-amber-500/50 bg-amber-500/5 p-3 shadow-sm"
                data-testid="acp-permission-card"
                role="alertdialog"
                aria-label={`工具权限请求：${permission.title}`}
              >
                <div className="flex items-start gap-2">
                  <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0 text-amber-600" aria-hidden />
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="text-xs font-semibold text-foreground">需要你的确认</span>
                      {permission.kind ? (
                        <span className="rounded-full bg-muted px-1.5 py-0.5 font-mono text-[10px] text-muted-foreground">
                          {permission.kind}
                        </span>
                      ) : null}
                    </div>
                    <div className="mt-0.5 break-words text-sm font-medium text-foreground" data-testid="acp-permission-title">
                      {permission.title}
                    </div>
                    {permission.rawInputText ? (
                      <pre className="mt-1.5 max-h-40 overflow-auto whitespace-pre-wrap break-words rounded-md border border-border/70 bg-background/80 px-2 py-1.5 font-mono text-[11px] text-muted-foreground">
                        {permission.rawInputText}
                      </pre>
                    ) : null}
                    <div className="mt-2 flex flex-wrap items-center gap-1.5">
                      {permission.options.map((option) => {
                        const isAllow = String(option.kind ?? "").startsWith("allow");
                        const isReject = String(option.kind ?? "").startsWith("reject") || String(option.kind ?? "").startsWith("deny");
                        const busy = permissionBusyId === permission.id;
                        return (
                          <button
                            key={option.optionId}
                            type="button"
                            disabled={busy}
                            onClick={() => void handleResolvePermission(permission.id, option.optionId)}
                            className={`rounded-md px-2.5 py-1 text-xs font-medium transition-colors disabled:opacity-50 ${
                              isAllow
                                ? "bg-primary text-primary-foreground hover:opacity-90"
                                : isReject
                                  ? "border border-destructive/50 text-destructive hover:bg-destructive/10"
                                  : "border border-border text-foreground hover:bg-muted"
                            }`}
                            data-testid={`acp-permission-option-${option.optionId}`}
                          >
                            {option.name || option.optionId}
                          </button>
                        );
                      })}
                      <button
                        type="button"
                        disabled={permissionBusyId === permission.id}
                        onClick={() => void handleResolvePermission(permission.id, null)}
                        className="ml-auto rounded-md px-2 py-1 text-[11px] text-muted-foreground underline-offset-2 hover:text-foreground hover:underline disabled:opacity-50"
                        data-testid="acp-permission-cancel"
                      >
                        取消本轮
                      </button>
                    </div>
                  </div>
                </div>
              </div>
            ))}
          </div>
        )}

        {notice && (
          <div className="mx-3 mb-2 flex items-start justify-between gap-2 rounded-md border border-destructive/40 bg-destructive/5 px-2.5 py-1.5 text-xs text-destructive" role="alert" data-testid="acp-notice">
            <span className="min-w-0 break-words">{notice}</span>
            <button type="button" onClick={() => setNotice(null)} className="shrink-0 underline opacity-80">
              关闭
            </button>
          </div>
        )}

        <footer className="border-t border-border p-3">
          <ChatComposer
            value={draft}
            onChange={applyDraft}
            onSend={() => void handleSend()}
            onStop={() => void handleCancel()}
            sending={activeStreaming}
            disabled={!headerHarness?.installed || loading || Boolean(bootError)}
            placeholder={
              activeStreaming
                ? "本轮生成中… 可点击停止或切换到其他会话"
                : `给 ${headerHarness?.label ?? "ACP Harness"} 发消息（/ 命令 · @ 文件 · Enter 发送）`
            }
            triggerSources={triggerSources}
            attachments={{
              items: attachments.items,
              onAddFiles: attachments.addFiles,
              onRemove: attachments.remove,
              onRetry: attachments.retry,
            }}
            voice={{
              ...voiceState,
              available: voiceAvailable && voiceState.available !== false,
              onToggle: toggleVoice,
              onDismissError: () => setVoiceState((prev) => ({ ...prev, phase: "idle", error: null })),
            }}
            audioRecording={{
              ...audioRecordingState,
              available: recordingSupported(),
              supported: recordingSupported(),
              onToggle: toggleAudioRecording,
              onDismissError: () => setAudioRecordingState((prev) => ({ ...prev, phase: "idle", error: null })),
            }}
            textareaRef={textareaRef}
            textareaTestId="acp-input"
            footer={
              <span className="truncate">
                {headerHarness?.installed
                  ? `${headerHarness.label}${selectedModel ? ` · ${selectedModel}` : " · 默认模型"}`
                  : "请选择已安装的 Harness"}
                <span className="opacity-70"> · Enter 发送 · Shift+Enter 换行</span>
              </span>
            }
            labels={{
              attach: "添加文件",
              send: "发送",
              stop: "停止",
              voiceRecord: "语音输入",
              voiceStop: "停止录音",
              voiceRequesting: "正在请求麦克风…",
              voiceTranscribing: "正在转写…",
              audioRecord: "录音（作为附件发送）",
              audioStop: "停止录音并上传",
              audioRequesting: "正在请求麦克风…",
              audioUploading: "正在上传录音…",
              uploading: "上传中",
              uploadError: "上传失败",
              removeAttachment: "移除附件",
              retryAttachment: "重试",
              previewImage: "查看大图",
              closePreview: "关闭图片预览",
              menuEmpty: "无匹配项",
              menuLoading: "搜索中…",
              shortcutHint: "↑↓ 选择 · Enter/Tab 插入 · Esc 关闭",
            }}
          />
        </footer>
      </section>

      {workspaceOpen && workspaceCwd ? (
        <WorkspacePanel
          cwd={workspaceCwd}
          onClose={closeWorkspace}
          sessionId={activeId}
          refreshKey={`${activeId ?? ""}:${activeTurns.length}:${activeStreaming ? "streaming" : "idle"}`}
          onContinueOutcome={handleContinueOutcome}
          onOpenOutcomeSource={(sourceSessionId, turnId) => void handleOpenOutcomeSource(sourceSessionId, turnId)}
        />
      ) : null}
    </div>
  );
}

function sampleHarnessLabel(session: AcpSessionSummary | null, harnesses: AcpHarnessInfo[]): string | null {
  if (!session) return null;
  return harnesses.find((h) => h.id === session.harness)?.label ?? session.harness;
}