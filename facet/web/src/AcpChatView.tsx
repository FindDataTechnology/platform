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
  AlertTriangle,
  ArrowDown,
  BookOpen,
  Braces,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Circle,
  Download,
  ExternalLink,
  Folder,
  Gauge,
  LayoutGrid,
  ListTodo,
  Loader2,
  PanelLeftClose,
  PanelLeftOpen,
  PanelRightClose,
  PanelRightOpen,
  Pencil,
  Plus,
  RefreshCw,
  Search,
  Settings2,
  ShieldAlert,
  Sparkles,
  Trash2,
  X,
} from "lucide-react";
import { useTranslation } from "react-i18next";
import { lt, ltFmt } from "./local-i18n";
import { localizeAbilityDescription, localizeAbilityLabel, type LocalizedFieldMap } from "@platform/core/shared/lib/localizedContent";
import {
  listVersionedAbilities,
  shortAbilityDigest,
  type VersionedAbilitySummary,
} from "@platform/core/shared/lib/abilities-client";
import { AcpContextInspector } from "./AcpContextInspector";
import { StreamingMarkdown } from "./StreamingMarkdown";
import { ToolTrail } from "./ToolTrail";
import { WorkspacePanel } from "./WorkspacePanel";
import type { ToolTrailBlock } from "./conversation-model";
import { ChatComposer, ImageLightbox, useComposerAttachments } from "@finddatatechnology/facet-components/chat/primitives";
import type {
  ComposerAttachmentItem,
  ComposerMenuSource,
  ComposerVoiceState,
  ImageLightboxImage,
} from "@finddatatechnology/facet-components/chat/primitives";
import { VoiceRecorder, composeTranscript } from "@platform/core";
import { fetchVoiceStatus, recordingSupported, transcribeAudio } from "@platform/core/shared/lib/voice";
import { createBrowserRecorderAdapter, type BlobLike } from "@platform/core/shared/lib/voice-adapter";
import {
  cancelAcpTurn,
  contextUsageLevel,
  contextUsagePercent,
  createAcpSession,
  deleteAcpSession,
  findAcpConfigOption,
  getAcpSession,
  installAcpHarness,
  listAcpDraftFiles,
  listAcpFiles,
  listAcpHarnesses,
  listAcpPublishedRules,
  listAcpSessions,
  refreshAcpRegistry,
  renameAcpSession,
  resolveAcpPermission,
  streamAcpTurn,
  updateAcpSessionConfig,
  updateAcpSessionContext,
  uploadAcpAttachment,
  warmAcpSession,
  type AcpAgentInfo,
  type AcpAvailableCommand,
  type AcpBlock,
  type AcpConfigOption,
  type AcpContextControls,
  type AcpContextUsage,
  type AcpFileSuggestion,
  type AcpHarnessInfo,
  type AcpModesInfo,
  type AcpPermissionRequest,
  type AcpPlanEntry,
  type AcpRegistryInfo,
  type AcpSessionConfigResponse,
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
  effort: (id: string) => `facet.acpChat.effort.${id}`,
  cwd: "facet.acpChat.cwd",
  session: "facet.acpChat.lastSessionId",
  drafts: "facet.acpChat.drafts.v1",
  abilityRefs: "facet.acpChat.abilityRefs.v1",
  attachmentDrafts: "facet.acpChat.attachmentDrafts.v1",
  workspaceOpen: "facet.acpChat.workspaceOpen",
  sidebarCollapsed: "facet.acpChat.sidebarCollapsed",
  commands: (harnessId: string, cwdValue: string) =>
    `facet.acpChat.commands.v1.${harnessId}.${encodeURIComponent(cwdValue || ".")}`,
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

function readDraftAbilityRefs(): string[] {
  try {
    const raw = readLs(LS.abilityRefs);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    const ids = parsed
      .map((item) => (typeof item === "string" ? item : item && typeof item === "object" ? (item as { id?: unknown }).id : null))
      .filter((id): id is string => typeof id === "string" && Boolean(id.trim()))
      .map((id) => id.trim());
    return Array.from(new Set(ids));
  } catch {
    return [];
  }
}

function writeDraftAbilityRefs(ids: readonly string[]): void {
  writeLs(LS.abilityRefs, ids.length > 0 ? JSON.stringify(ids) : "");
}

function abilityRefKey(refs: readonly string[] | readonly { id?: unknown }[] | null | undefined): string {
  const ids = (refs ?? [])
    .map((ref) => (typeof ref === "string" ? ref : ref && typeof ref === "object" ? ref.id : null))
    .filter((id): id is string => typeof id === "string" && Boolean(id.trim()))
    .map((id) => id.trim());
  return Array.from(new Set(ids)).sort().join(",");
}

// Slash commands are harness/cwd-scoped ACP capabilities learned only after a
// (sometimes slow) session handshake. Cache the last non-empty list so a new
// conversation shows `/` commands immediately instead of waiting on ACP again.
function readCachedCommands(harnessId: string, cwdValue: string): AcpAvailableCommand[] {
  try {
    const raw = readLs(LS.commands(harnessId, cwdValue));
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (item): item is AcpAvailableCommand =>
        Boolean(item) && typeof item === "object" && typeof (item as { name?: unknown }).name === "string",
    );
  } catch {
    return [];
  }
}

function writeCachedCommands(harnessId: string, cwdValue: string, commands: readonly AcpAvailableCommand[]): void {
  if (!harnessId || commands.length === 0) return;
  try {
    const raw = JSON.stringify(commands.slice(0, 200));
    if (raw.length > 200_000) return;
    writeLs(LS.commands(harnessId, cwdValue), raw);
  } catch {
    /* ignore malformed or unserializable command payloads */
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
  return String(err ?? lt("未知错误"));
}

function shortPath(cwd: string, home: string): string {
  let p = cwd;
  if (home && (p === home || p.startsWith(`${home}/`))) p = `~${p.slice(home.length)}`;
  const parts = p.split("/").filter(Boolean);
  if (parts.length <= 3) return p;
  return `…/${parts.slice(-2).join("/")}`;
}

/** Human name for a workspace: its folder basename, falling back to shortPath. */
function workspaceName(cwd: string, home: string): string {
  const cleaned = cwd.replace(/\/+$/, "");
  if (!cleaned) return lt("未设置目录");
  if (home && cleaned === home.replace(/\/+$/, "")) return lt("主目录");
  const base = cleaned.split("/").filter(Boolean).pop();
  return base || shortPath(cleaned, home);
}

function transportLabel(harness: AcpHarnessInfo | null | undefined): string {
  if (!harness) return "";
  if (!harness.installed) {
    if (harness.installState === "needs-install" || harness.installable) return lt("可安装");
    return lt("暂不可用");
  }
  if (harness.transport === "local") return lt("本机 CLI");
  if (harness.transport === "binary") return lt("官方构建");
  if (harness.transport === "npx") return lt("npx 按需启动");
  if (harness.transport === "uvx") return lt("uvx 按需启动");
  return lt("已就绪");
}

function formatUpdated(iso: string): string {
  const t = new Date(iso).getTime();
  if (!Number.isFinite(t)) return "";
  const diff = Math.max(0, Date.now() - t);
  if (diff < 60_000) return lt("刚刚");
  if (diff < 3_600_000) return ltFmt("{{0}} 分钟前", [Math.floor(diff / 60_000)]);
  const d = new Date(t);
  return `${d.getMonth() + 1}/${d.getDate()} ${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
}

function formatTokens(value: number | null | undefined): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return "—";
  if (value >= 1_000_000) return `${(value / 1_000_000).toFixed(value >= 10_000_000 ? 0 : 1)}M`;
  if (value >= 1_000) return `${(value / 1_000).toFixed(value >= 100_000 ? 0 : 1)}k`;
  return String(Math.round(value));
}

function formatConfigChoiceLabel(choice: { value: string; name: string }): string {
  const name = (choice.name || choice.value).trim();
  if (!name || name === choice.value) return choice.value;
  // ACP providers often bake the raw value into the display name already
  // (e.g. name "deepseek-flash (opus)" value "opus"); don't repeat it.
  if (name.toLowerCase().includes(choice.value.toLowerCase())) return name;
  return ltFmt("{{0}}（{{1}}）", [name, choice.value]);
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
  if (input !== null) parts.push(ltFmt("输入 {{0}}", [formatTokens(input)]));
  if (output !== null) parts.push(ltFmt("输出 {{0}}", [formatTokens(output)]));
  if (total !== null) parts.push(ltFmt("合计 {{0}}", [formatTokens(total)]));
  return parts.length > 0 ? ltFmt("本轮 {{0}} tokens", [parts.join(" · ")]) : null;
}

function PlanPanel({ entries }: { entries: AcpPlanEntry[] }) {
  const done = entries.filter((entry) => entry.status === "completed").length;
  return (
    <div className="rounded-xl border border-border bg-muted/20 p-2.5" data-testid="acp-plan-panel">
      <div className="flex items-center gap-1.5 text-xs font-medium">
        <ListTodo className="h-3.5 w-3.5 text-primary" aria-hidden />
        <span>{lt("执行计划")}</span>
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
                    title={ltFmt("{{0}}（点击查看大图）", [attachment.name])}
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
                  <span className="truncate">{lt("附件 ·")} {attachment.name}</span>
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
                  <span className="font-medium">{lt("思考过程")}</span>
                  <span className="tabular-nums text-[11px] opacity-70">{thinking.text.length} {lt("字")}</span>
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
              ? lt("模型仍在处理…")
              : ltFmt("{{0}} 正在启动 / 思考…（首次启动 ACP 可能约需 30 秒）", [harnessLabel])}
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
            {lt("已停止本轮生成")}
          </div>
        )}

        {usageLabel || turn.model || turn.effort || turn.contextMeta ? (
          <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 px-0.5 text-[11px] tabular-nums text-muted-foreground">
            {usageLabel ? (
              <span data-testid="acp-turn-usage">{usageLabel}</span>
            ) : null}
            {turn.model || turn.effort ? (
              <span data-testid="acp-turn-model" title={lt("本轮使用的模型与思考力度")}>
                {[turn.model, turn.effort ? ltFmt("思考 {{0}}", [turn.effort]) : null].filter(Boolean).join(" · ")}
              </span>
            ) : null}
            {(() => {
              const meta = turn.contextMeta;
              if (!meta) return null;
              const bits: string[] = [];
              if ((meta.publishedRules ?? 0) > 0) bits.push(ltFmt("规则 {{0}}", [meta.publishedRules]));
              if ((meta.mentions?.length ?? 0) > 0) bits.push(ltFmt("引用 {{0}}", [meta.mentions?.length]));
              if ((meta.attachments ?? 0) > 0) bits.push(ltFmt("附件 {{0}}", [meta.attachments]));
              if (bits.length === 0) return null;
              return (
                <span data-testid="acp-turn-context" title={lt("本轮注入的上下文内容")}>
                  {lt("上下文：")}{bits.join(" · ")}
                </span>
              );
            })()}
          </div>
        ) : null}
      </div>
      <ImageLightbox image={preview} onClose={() => setPreview(null)} />
    </div>
  );
}

const EMPTY_COMMANDS: AcpAvailableCommand[] = [];

export function AcpChatView({ onOpenClassic }: AcpChatViewProps) {
  const { i18n } = useTranslation();
  const locale = i18n.resolvedLanguage ?? i18n.language ?? "zh-CN";
  const [staticAbilityI18n, setStaticAbilityI18n] = useState<Record<string, LocalizedFieldMap | null>>({});
  const withStaticI18n = <T extends { id: string; i18n?: LocalizedFieldMap | null }>(ability: T): T => {
    if (ability.i18n && Object.keys(ability.i18n).length > 0) return ability;
    const fallback = staticAbilityI18n[ability.id];
    return fallback ? { ...ability, i18n: fallback } : ability;
  };
  useEffect(() => {
    let alive = true;
    fetch("/domains.json")
      .then((r) => (r.ok ? r.json() : null))
      .then((payload) => {
        if (!alive || !payload) return;
        const map: Record<string, LocalizedFieldMap | null> = {};
        for (const entry of payload.abilityCatalog ?? []) {
          if (entry?.id && entry.i18n) map[entry.id] = entry.i18n;
        }
        setStaticAbilityI18n(map);
      })
      .catch(() => { /* legacy registry still renders base fields */ });
    return () => { alive = false; };
  }, []);
  const [harnesses, setHarnesses] = useState<AcpHarnessInfo[]>([]);
  const [registryInfo, setRegistryInfo] = useState<AcpRegistryInfo | null>(null);
  const [home, setHome] = useState("");
  const [defaultCwd, setDefaultCwd] = useState("");
  const [sessions, setSessions] = useState<AcpSessionSummary[]>([]);
  const [turnsBySession, setTurnsBySession] = useState<Record<string, AcpTurn[]>>({});
  const [commandsBySession, setCommandsBySession] = useState<Record<string, AcpAvailableCommand[]>>({});
  const [slashWarming, setSlashWarming] = useState(false);
  const [pendingPermissionsBySession, setPendingPermissionsBySession] = useState<Record<string, AcpPermissionRequest[]>>({});
  const [contextUsageBySession, setContextUsageBySession] = useState<Record<string, AcpContextUsage | null>>({});
  const [configOptionsBySession, setConfigOptionsBySession] = useState<Record<string, AcpConfigOption[]>>({});
  const [agentInfoBySession, setAgentInfoBySession] = useState<Record<string, AcpAgentInfo | null>>({});
  const [modesBySession, setModesBySession] = useState<Record<string, AcpModesInfo | null>>({});
  const [contextControlsBySession, setContextControlsBySession] = useState<Record<string, AcpContextControls>>({});
  const [configBusy, setConfigBusy] = useState(false);
  const [contextPanelOpen, setContextPanelOpen] = useState(false);
  // 使用面默认只呈现对话本身；Harness / 模型 / 思考力度 / 工作目录属于执行设置，按需展开。
  const [advancedOpen, setAdvancedOpen] = useState(false);

  // Escape closes the context panel — important when it presents as an overlay
  // sheet on narrow screens, where there is no persistent side rail to dismiss.
  useEffect(() => {
    if (!contextPanelOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setContextPanelOpen(false);
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [contextPanelOpen]);
  const [contextPanelMode, setContextPanelMode] = useState<"settings" | "inspector">("settings");
  const [contextSaving, setContextSaving] = useState(false);
  const [publishedRulesCount, setPublishedRulesCount] = useState<number | null>(null);
  const [permissionBusyId, setPermissionBusyId] = useState<string | null>(null);
  const [searchQuery, setSearchQuery] = useState("");
  const [editingSessionId, setEditingSessionId] = useState<string | null>(null);
  const [editTitle, setEditTitle] = useState("");
  const skipRenameBlurRef = useRef(false);
  // Narrow viewports (phones, narrow split windows) default to the 56px
  // session rail: an expanded 268px sidebar leaves the conversation column
  // too narrow to read or type in. Desktop still honors the saved preference;
  // the rail toggle remains available to expand on narrow screens on demand.
  const [sidebarCollapsed, setSidebarCollapsed] = useState<boolean>(() => {
    if (typeof window !== "undefined" && typeof window.matchMedia === "function") {
      if (window.matchMedia("(max-width: 767px)").matches) return true;
    }
    return readLs(LS.sidebarCollapsed) === "1";
  });
  const [collapsedGroups, setCollapsedGroups] = useState<Record<string, boolean>>({});
  const [harnessManagerOpen, setHarnessManagerOpen] = useState(false);
  const [abilityManagerOpen, setAbilityManagerOpen] = useState(false);
  const [abilityCatalog, setAbilityCatalog] = useState<VersionedAbilitySummary[]>([]);
  const [abilityCatalogLoading, setAbilityCatalogLoading] = useState(true);
  const [abilityCatalogError, setAbilityCatalogError] = useState<string | null>(null);
  const [draftAbilityRefs, setDraftAbilityRefs] = useState<string[]>(readDraftAbilityRefs);
  const [harnessQuery, setHarnessQuery] = useState("");
  const [harnessFilter, setHarnessFilter] = useState<"ready" | "all">("all");
  const [installingHarnessId, setInstallingHarnessId] = useState<string | null>(null);
  const [registryRefreshing, setRegistryRefreshing] = useState(false);
  const [workspaceOpen, setWorkspaceOpen] = useState<boolean>(() => {
    const stored = readLs(LS.workspaceOpen);
    if (stored === "1") return true;
    if (stored === "0") return false;
    // Outcomes/files/git/terminal stay one click away as a slide-over sheet;
    // they no longer occupy a third column by default.
    return false;
  });
  const [activeId, setActiveId] = useState<string | null>(null);
  const [harness, setHarness] = useState("");
  const [model, setModel] = useState("");
  const [effort, setEffort] = useState("");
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
  const configRef = useRef({ harness, cwd, defaultCwd, model, effort, harnesses, abilityRefs: draftAbilityRefs });
  configRef.current = { harness, cwd, defaultCwd, model, effort, harnesses, abilityRefs: draftAbilityRefs };
  const ensureSessionRef = useRef<() => Promise<string>>(async () => {
    throw new Error(lt("ACP 对话尚未初始化"));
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

  const loadAbilityCatalog = useCallback(async () => {
    setAbilityCatalogLoading(true);
    try {
      const abilities = await listVersionedAbilities();
      setAbilityCatalog(abilities);
      setAbilityCatalogError(null);
    } catch (err) {
      setAbilityCatalogError(errorMessage(err));
    } finally {
      setAbilityCatalogLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadAbilityCatalog();
  }, [loadAbilityCatalog]);

  const toggleDraftAbility = (id: string) => {
    setDraftAbilityRefs((prev) => {
      const next = prev.includes(id) ? prev.filter((item) => item !== id) : [...prev, id];
      writeDraftAbilityRefs(next);
      return next;
    });
  };

  const activeAbilityMount = activeSession?.abilityMount ?? null;
  const activeBoundAbilityIds = activeSession
    ? abilityRefKey(activeSession.abilityRefs).split(",").filter(Boolean)
    : draftAbilityRefs;
  const activeAbilityCount =
    activeSession && activeAbilityMount?.abilities?.length
      ? activeAbilityMount.abilities.length
      : activeBoundAbilityIds.length;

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
    const cfg = configRef.current;
    const targetHarness = cfg.harness;
    const targetCwd = cfg.cwd.trim() || cfg.defaultCwd;
    const localHit = readCachedCommands(targetHarness, targetCwd);
    let sid = activeIdRef.current;
    // A brand-new draft can already answer `/` from the cached capabilities of
    // this harness/cwd — no need to create a session or start ACP just to list.
    if (!sid && localHit.length > 0) return localHit;
    if (!sid) {
      try {
        sid = await ensureSessionRef.current();
      } catch {
        return localHit;
      }
    }
    const cached = commandsBySessionRef.current[sid];
    if (cached && cached.length > 0) return cached;
    if (commandsReadyRef.current.has(sid)) return cached ?? [];
    if (localHit.length > 0) {
      commandsReadyRef.current.add(sid);
      commandsBySessionRef.current = { ...commandsBySessionRef.current, [sid]: localHit };
      setCommandsBySession((prev) => ({ ...prev, [sid]: localHit }));
      return localHit;
    }
    let pending = warmCommandsPromiseRef.current.get(sid);
    if (!pending) {
      pending = (async () => {
        setSlashWarming(true);
        try {
          const res = await warmAcpSession(sid);
          const commands = Array.isArray(res.availableCommands) ? res.availableCommands : [];
          commandsReadyRef.current.add(sid);
          commandsBySessionRef.current = { ...commandsBySessionRef.current, [sid]: commands };
          setCommandsBySession((prev) => ({ ...prev, [sid]: commands }));
          if (commands.length > 0) writeCachedCommands(targetHarness, targetCwd, commands);
          applySessionConfigRef.current?.(sid, {
            agentInfo: res.agentInfo,
            configOptions: res.configOptions,
            modes: res.modes,
            model: res.model,
            effort: res.effort,
            ...(res.configWarning ? { configWarning: res.configWarning } : {}),
          });
          return commands;
        } catch (err) {
          setNotice(ltFmt("加载 / 命令失败：{{0}}", [errorMessage(err)]));
          return [];
        } finally {
          warmCommandsPromiseRef.current.delete(sid);
          setSlashWarming(false);
        }
      })();
      warmCommandsPromiseRef.current.set(sid, pending);
    }
    return await pending;
  }, []);

  const applySessionConfig = useCallback((sid: string, meta: Partial<AcpSessionConfigResponse>) => {
    if (Array.isArray(meta.configOptions)) {
      setConfigOptionsBySession((prev) => ({ ...prev, [sid]: meta.configOptions as AcpConfigOption[] }));
    }
    if (meta.agentInfo !== undefined) {
      setAgentInfoBySession((prev) => ({ ...prev, [sid]: meta.agentInfo ?? null }));
    }
    if (meta.modes !== undefined) {
      setModesBySession((prev) => ({ ...prev, [sid]: meta.modes ?? null }));
    }
    if (meta.configWarning) setNotice(meta.configWarning);
    if (meta.model !== undefined || meta.effort !== undefined || meta.agentInfo !== undefined) {
      setSessions((prev) =>
        prev.map((session) =>
          session.id === sid
            ? {
                ...session,
                ...(meta.model !== undefined ? { model: meta.model ?? null } : {}),
                ...(meta.effort !== undefined ? { effort: meta.effort ?? null } : {}),
                ...(meta.agentInfo !== undefined ? { agentInfo: meta.agentInfo ?? null } : {}),
              }
            : session,
        ),
      );
      if (activeIdRef.current === sid) {
        if (meta.model !== undefined) setModel(meta.model ?? "");
        if (meta.effort !== undefined) setEffort(meta.effort ?? "");
      }
    }
  }, []);
  const applySessionConfigRef = useRef(applySessionConfig);
  applySessionConfigRef.current = applySessionConfig;

  const hydrateSessionDetail = useCallback((detail: {
    id: string;
    model?: string | null;
    effort?: string | null;
    agentInfo?: AcpAgentInfo | null;
    configOptions?: AcpConfigOption[];
    modes?: AcpModesInfo | null;
    contextControls?: AcpContextControls | null;
    contextUsage?: AcpContextUsage | null;
  }) => {
    setContextUsageBySession((prev) => ({ ...prev, [detail.id]: detail.contextUsage ?? null }));
    setConfigOptionsBySession((prev) => ({ ...prev, [detail.id]: detail.configOptions ?? [] }));
    setAgentInfoBySession((prev) => ({ ...prev, [detail.id]: detail.agentInfo ?? null }));
    setModesBySession((prev) => ({ ...prev, [detail.id]: detail.modes ?? null }));
    setContextControlsBySession((prev) => ({
      ...prev,
      [detail.id]: detail.contextControls ?? { injectPublishedRules: true },
    }));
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
              ? lt("没有麦克风权限，请在浏览器中允许后重试")
              : failure?.message || lt("语音输入失败");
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
          ? { ok: false, reason: lt("录音过大（最大 20MB）") }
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
              ? lt("没有麦克风权限，请在浏览器中允许后重试")
              : failure?.message || lt("录音失败");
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
        setRegistryInfo(h.registry ?? null);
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
        setModel(readLs(LS.model(pick)) || "");
        setEffort(readLs(LS.effort(pick)) || "");
        setCwd(readLs(LS.cwd) || h.defaultCwd || "");

        const lastId = readLs(LS.session);
        let restoredKey = "__new__";
        if (lastId && s.some((x) => x.id === lastId)) {
          try {
            const detail = await getAcpSession(lastId);
            if (!alive) return;
            const commands = detail.availableCommands ?? [];
            if (commands.length > 0) {
              commandsReadyRef.current.add(detail.id);
              writeCachedCommands(detail.harness, detail.cwd, commands);
            }
            hydrateSessionDetail(detail);
            setSessions((prev) =>
              prev.map((session) =>
                session.id === detail.id
                  ? {
                      ...session,
                      abilityRefs: detail.abilityRefs ?? session.abilityRefs,
                      packId: detail.packId ?? session.packId,
                      abilityMount: detail.abilityMount ?? session.abilityMount,
                    }
                  : session,
              ),
            );
            setTurnsBySession((prev) => ({ ...prev, [detail.id]: detail.turns }));
            setCommandsBySession((prev) => ({ ...prev, [detail.id]: commands }));
            setPendingPermissionsBySession((prev) => ({ ...prev, [detail.id]: detail.pendingPermissions ?? [] }));
            activeIdRef.current = detail.id;
            setActiveId(detail.id);
            restoredKey = detail.id;
            setHarness(detail.harness);
            setModel(detail.model || "");
            setEffort(detail.effort || "");
            setCwd(detail.cwd);
            applySessionConfig(detail.id, {
              agentInfo: detail.agentInfo ?? null,
              model: detail.model ?? null,
              effort: detail.effort ?? null,
            });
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
  }, [restoreAttachments, applySessionConfig, hydrateSessionDetail]);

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
        if (commands.length > 0) {
          commandsReadyRef.current.add(sid);
          writeCachedCommands(detail.harness, detail.cwd, commands);
        }
        setCommandsBySession((prev) => ({ ...prev, [sid]: commands }));
        setPendingPermissionsBySession((prev) => ({ ...prev, [sid]: detail.pendingPermissions ?? [] }));
        setContextUsageBySession((prev) => ({ ...prev, [sid]: detail.contextUsage ?? prev[sid] ?? null }));
        hydrateSessionDetail(detail);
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
  }, [activeId, activeSession?.running, activeStreaming, refreshSessions, hydrateSessionDetail]);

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

  const applyConfigResponse = (sid: string, res: Partial<AcpSessionConfigResponse>) => {
    if (Array.isArray(res.configOptions)) {
      setConfigOptionsBySession((prev) => ({ ...prev, [sid]: res.configOptions as AcpConfigOption[] }));
    }
    if (res.agentInfo !== undefined) setAgentInfoBySession((prev) => ({ ...prev, [sid]: res.agentInfo ?? null }));
    if (res.modes !== undefined) setModesBySession((prev) => ({ ...prev, [sid]: res.modes ?? null }));
    setSessions((prev) =>
      prev.map((session) =>
        session.id === sid
          ? {
              ...session,
              ...(res.model !== undefined ? { model: res.model ?? null } : {}),
              ...(res.effort !== undefined ? { effort: res.effort ?? null } : {}),
              ...(res.agentInfo !== undefined ? { agentInfo: res.agentInfo ?? null } : {}),
            }
          : session,
      ),
    );
    if (res.model !== undefined) setModel(res.model ?? "");
    if (res.effort !== undefined) setEffort(res.effort ?? "");
    if (res.configWarning) setNotice(res.configWarning);
  };

  const handleHarnessChange = (id: string) => {
    setHarness(id);
    writeLs(LS.harness, id);
    setModel(readLs(LS.model(id)) || "");
    setEffort(readLs(LS.effort(id)) || "");
    setContextPanelOpen(false);
    if (activeIdRef.current) clearToDraft();
  };

  const reloadHarnessInventory = async () => {
    const next = await listAcpHarnesses();
    setHarnesses(next.harnesses);
    setRegistryInfo(next.registry ?? null);
    return next.harnesses;
  };

  const handleToggleSidebar = () => {
    setSidebarCollapsed((prev) => {
      const next = !prev;
      writeLs(LS.sidebarCollapsed, next ? "1" : "0");
      return next;
    });
  };

  const handleInstallHarness = async (id: string) => {
    if (installingHarnessId) return;
    setInstallingHarnessId(id);
    setNotice(null);
    try {
      const result = await installAcpHarness(id);
      const next = await reloadHarnessInventory();
      const ready = next.find((item) => item.id === id);
      if (ready?.installed) {
        handleHarnessChange(id);
        setHarnessManagerOpen(false);
        if (result.checksumVerified === false) {
          setNotice(
            ltFmt("{{0}} 已安装并已选为当前 Harness；官方未发布 sha256，已记录本地校验值 {{1}}…", [ready.label, String(result.sha256 ?? "").slice(0, 12)]),
          );
        }
      } else {
        setNotice(ltFmt("{{0}} 安装完成，但当前环境仍未检测到可启动入口", [id]));
      }
    } catch (err) {
      setNotice(ltFmt("安装 {{0}} 失败：{{1}}", [id, errorMessage(err)]));
    } finally {
      setInstallingHarnessId(null);
    }
  };

  const handleRefreshRegistry = async () => {
    if (registryRefreshing) return;
    setRegistryRefreshing(true);
    setNotice(null);
    try {
      const res = await refreshAcpRegistry();
      await reloadHarnessInventory();
      const count = res.registry?.count ?? 0;
      setNotice(ltFmt("ACP Registry 已刷新：{{0}} 个 Harness（已就绪的会立即出现在选择器中）", [count]));
    } catch (err) {
      setNotice(ltFmt("刷新 ACP Registry 失败：{{0}}", [errorMessage(err)]));
    } finally {
      setRegistryRefreshing(false);
    }
  };

  const handleModelChange = async (value: string) => {
    const sid = activeIdRef.current;
    const hid = activeSession?.harness ?? harness;
    if (!sid) {
      setModel(value);
      writeLs(LS.model(hid), value);
      return;
    }
    const options = configOptionsBySession[sid]?.length
      ? configOptionsBySession[sid]
      : harnesses.find((h) => h.id === hid)?.configOptions ?? [];
    const option = findAcpConfigOption(options, "model");
    if (!option) {
      setNotice(lt("当前 Harness 尚未上报可切换的模型选项：请先完成一次握手，或点「新会话」使用所选模型"));
      return;
    }
    if (!value) {
      setNotice(lt("请选择当前 Harness 上报的模型选项"));
      return;
    }
    setConfigBusy(true);
    setNotice(null);
    try {
      const res = await updateAcpSessionConfig(sid, { configId: option.id, value });
      applyConfigResponse(sid, res);
      writeLs(LS.model(hid), value);
    } catch (err) {
      setNotice(ltFmt("切换模型失败：{{0}}", [errorMessage(err)]));
    } finally {
      setConfigBusy(false);
    }
  };

  const handleEffortChange = async (value: string) => {
    const sid = activeIdRef.current;
    const hid = activeSession?.harness ?? harness;
    if (!sid) {
      setEffort(value);
      writeLs(LS.effort(hid), value);
      return;
    }
    const options = configOptionsBySession[sid]?.length
      ? configOptionsBySession[sid]
      : harnesses.find((h) => h.id === hid)?.configOptions ?? [];
    const option = findAcpConfigOption(options, "thought_level");
    if (!option) {
      setNotice(lt("当前 Harness 尚未上报可切换的思考力度选项"));
      return;
    }
    setConfigBusy(true);
    setNotice(null);
    try {
      const res = await updateAcpSessionConfig(sid, { configId: option.id, value });
      applyConfigResponse(sid, res);
      writeLs(LS.effort(hid), value);
    } catch (err) {
      setNotice(ltFmt("切换思考力度失败：{{0}}", [errorMessage(err)]));
    } finally {
      setConfigBusy(false);
    }
  };

  const handleCwdChange = (value: string) => {
    setCwd(value);
    writeLs(LS.cwd, value);
    if (activeIdRef.current) clearToDraft();
  };

  const handleNewConversation = () => {
    writeLs(LS.cwd, cwd);
    writeLs(LS.model(harness), model);
    writeLs(LS.effort(harness), effort);
    setContextPanelOpen(false);
    clearToDraft();
    focusComposer();
  };

  const handleToggleInjectRules = async (next: boolean) => {
    const sid = activeIdRef.current;
    if (!sid) return;
    const prev = contextControlsBySession[sid] ?? { injectPublishedRules: true };
    // Optimistic: the checkbox is controlled, so flip state before the round-trip
    // to keep the toggle responsive; revert if the server rejects it.
    setContextControlsBySession((map) => ({ ...map, [sid]: { ...prev, injectPublishedRules: next } }));
    setContextSaving(true);
    try {
      const res = await updateAcpSessionContext(sid, { injectPublishedRules: next });
      setContextControlsBySession((map) => ({ ...map, [sid]: res.contextControls }));
    } catch (err) {
      setContextControlsBySession((map) => ({ ...map, [sid]: prev }));
      setNotice(ltFmt("更新规则注入失败：{{0}}", [errorMessage(err)]));
    } finally {
      setContextSaving(false);
    }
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
        const message = lt("请先选择本机已安装的 ACP harness");
        setNotice(message);
        throw new Error(message);
      }
      const targetCwd = cfg.cwd.trim() || cfg.defaultCwd;
      if (!targetCwd) {
        const message = lt("请填写工作目录");
        setNotice(message);
        throw new Error(message);
      }
      const targetModel = cfg.model.trim() || null;
      const targetEffort = cfg.effort.trim() || null;
      const targetAbilityIds = Array.isArray(cfg.abilityRefs) ? cfg.abilityRefs : [];
      const targetAbilityKey = abilityRefKey(targetAbilityIds);
      // Reuse an empty session created by an earlier warm/upload for the same
      // config instead of accumulating hidden 0-turn sessions in the data dir.
      const reusable = sessionsRef.current.find(
        (s) =>
          s.turnCount === 0 &&
          !s.running &&
          s.harness === cfg.harness &&
          s.cwd === targetCwd &&
          (s.model ?? null) === targetModel &&
          (s.effort ?? null) === targetEffort &&
          abilityRefKey(s.abilityRefs) === targetAbilityKey,
      );
      const created =
        reusable ??
        (await createAcpSession({
          harness: cfg.harness,
          cwd: targetCwd,
          model: targetModel,
          effort: targetEffort,
          ...(targetAbilityIds.length > 0 ? { abilityRefs: targetAbilityIds.map((id) => ({ id })) } : {}),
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
      setAgentInfoBySession((prev) => (created.id in prev ? prev : { ...prev, [created.id]: created.agentInfo ?? null }));
      setConfigOptionsBySession((prev) => (created.id in prev ? prev : { ...prev, [created.id]: [] }));
      setContextControlsBySession((prev) =>
        created.id in prev ? prev : { ...prev, [created.id]: { injectPublishedRules: true } },
      );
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
      if (commands.length > 0) {
        commandsReadyRef.current.add(id);
        writeCachedCommands(detail.harness, detail.cwd, commands);
      }
      hydrateSessionDetail(detail);
      setSessions((prev) =>
        prev.map((session) =>
          session.id === detail.id
            ? {
                ...session,
                abilityRefs: detail.abilityRefs ?? session.abilityRefs,
                packId: detail.packId ?? session.packId,
                abilityMount: detail.abilityMount ?? session.abilityMount,
              }
            : session,
        ),
      );
      setTurnsBySession((prev) => ({ ...prev, [detail.id]: detail.turns }));
      setCommandsBySession((prev) => ({ ...prev, [detail.id]: commands }));
      setPendingPermissionsBySession((prev) => ({ ...prev, [detail.id]: detail.pendingPermissions ?? [] }));
      activeIdRef.current = detail.id;
      setActiveId(detail.id);
      if (detail.running) setStreaming((prev) => ({ ...prev, [detail.id]: true }));
      setHarness(detail.harness);
      setModel(detail.model || "");
      setEffort(detail.effort || "");
      setCwd(detail.cwd);
      applySessionConfig(detail.id, {
        agentInfo: detail.agentInfo ?? null,
        model: detail.model ?? null,
        effort: detail.effort ?? null,
      });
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
      setConfigOptionsBySession((prev) => {
        const next = { ...prev };
        delete next[id];
        return next;
      });
      setAgentInfoBySession((prev) => {
        const next = { ...prev };
        delete next[id];
        return next;
      });
      setModesBySession((prev) => {
        const next = { ...prev };
        delete next[id];
        return next;
      });
      setContextControlsBySession((prev) => {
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
      if (next) setContextPanelOpen(false);
      return next;
    });
  };

  const closeWorkspace = () => {
    setWorkspaceOpen(false);
    writeLs(LS.workspaceOpen, "0");
  };

  const handleSend = async (override?: { text: string; keepDraft?: boolean }) => {
    const customText = typeof override?.text === "string" ? override.text.trim() : "";
    const keepDraft = override?.keepDraft === true || Boolean(customText);
    const text = customText || draft.trim();
    const readyAttachments = customText
      ? []
      : attachments.attached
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
    if (!customText && attachments.uploading) return;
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
      if (!keepDraft) {
        draftRef.current = "";
        draftsByKeyRef.current[sid] = "";
        draftsByKeyRef.current.__new__ = "";
        writeDraftMap(draftsByKeyRef.current);
        delete attachmentDraftsRef.current[sid];
        delete attachmentDraftsRef.current.__new__;
        writeAttachmentDraftMap(attachmentDraftsRef.current);
        setDraft("");
        attachments.clear();
      }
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
            const sessionMeta = sessionsRef.current.find((s) => s.id === sid);
            if (sessionMeta && commands.length > 0) writeCachedCommands(sessionMeta.harness, sessionMeta.cwd, commands);
            continue;
          }
          if (event === "delta" || event === "thinking") {
            const piece = typeof data.text === "string" ? data.text : "";
            const blockId = typeof data.blockId === "string" ? data.blockId : "";
            const kind = event === "thinking" ? "thinking" : "text";
            updateExchange((turn) => appendTextBlock(turn, kind, blockId, piece));
          } else if (event === "meta") {
            applySessionConfigRef.current?.(sid, {
              agentInfo: (data.agentInfo as AcpAgentInfo | null) ?? null,
              configOptions: Array.isArray(data.configOptions) ? (data.configOptions as AcpConfigOption[]) : undefined,
              modes: (data.modes as AcpModesInfo | null) ?? null,
              model: typeof data.model === "string" ? data.model : data.model === null ? null : undefined,
              effort: typeof data.effort === "string" ? data.effort : data.effort === null ? null : undefined,
              configWarning: typeof data.configWarning === "string" ? data.configWarning : undefined,
            });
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
            const message = typeof data.message === "string" ? data.message : lt("本轮对话失败");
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
              model: typeof data.model === "string" ? data.model : turn.model,
              effort: typeof data.effort === "string" ? data.effort : turn.effort,
              contextMeta:
                data.contextMeta && typeof data.contextMeta === "object"
                  ? (data.contextMeta as AcpTurn["contextMeta"])
                  : turn.contextMeta,
              ...(data.usage !== undefined ? { usage: data.usage } : {}),
            }));
            if (data.contextUsage && typeof data.contextUsage === "object") {
              setContextUsageBySession((prev) => ({ ...prev, [sid]: data.contextUsage as AcpContextUsage }));
            }
            if (data.model !== undefined || data.effort !== undefined) {
              applySessionConfigRef.current?.(sid, {
                ...(data.model !== undefined ? { model: data.model as string | null } : {}),
                ...(data.effort !== undefined ? { effort: data.effort as string | null } : {}),
              });
            }
            if (typeof data.configWarning === "string" && data.configWarning) setNotice(data.configWarning);
          }
        }
        if (!sawDone) {
          updateExchange((turn) =>
            turn.status === "running"
              ? { ...turn, status: "error", error: turn.error || lt("连接提前结束，未收到完成事件") }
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
      return [s.title, s.cwd, s.harness, harnessLabel, s.model, s.effort, s.agentInfo?.name, s.agentInfo?.version].some((value) =>
        String(value ?? "").toLowerCase().includes(q),
      );
    });
  }, [visibleSessions, searchQuery, harnesses]);
  const grouped = useMemo(() => groupByWorkspace(filteredSessions), [filteredSessions]);
  const activePermissions = activeId ? pendingPermissionsBySession[activeId] ?? [] : [];
  const activeContextUsage = activeId ? contextUsageBySession[activeId] ?? null : null;
  const headerHarnessId = selectedHarnessId || harness;
  const headerHarness = harnesses.find((h) => h.id === headerHarnessId) ?? currentHarness;
  const activeConfigOptions = (() => {
    if (activeId) {
      const own = configOptionsBySession[activeId];
      if (own && own.length > 0) return own;
    }
    return headerHarness?.configOptions ?? [];
  })();
  const activeAgentInfo = (activeId ? agentInfoBySession[activeId] : null) ?? headerHarness?.agentInfo ?? null;
  const activeModes = activeId ? modesBySession[activeId] ?? null : null;
  const modelOption = findAcpConfigOption(activeConfigOptions, "model");
  const effortOption = findAcpConfigOption(activeConfigOptions, "thought_level");
  const selectedEffort = activeSession ? activeSession.effort ?? "" : effort;
  const modelChoices = (() => {
    if (modelOption?.options?.length) {
      const list = modelOption.options.map((item) => ({ value: item.value, name: item.name, description: item.description }));
      // ACP may report a currentValue outside the selectable list (e.g. a
      // custom/legacy model); keep the honest current value visible instead
      // of letting the <select> fall back to the placeholder.
      const current = modelOption.currentValue || selectedModel;
      if (current && !list.some((item) => item.value === current)) {
        list.unshift({ value: current, name: ltFmt("{{0}}（当前）", [current]), description: lt("当前 ACP 上报值，不在可选列表") });
      }
      return list;
    }
    const list = [...(headerHarness?.models ?? [])];
    if (selectedModel && !list.includes(selectedModel)) list.unshift(selectedModel);
    return list.map((value) => ({ value, name: value, description: undefined as string | undefined }));
  })();
  const effortChoices = (() => {
    if (!effortOption) return [];
    const list = effortOption.options.map((item) => ({ value: item.value, name: item.name, description: item.description }));
    const current = effortOption.currentValue || selectedEffort;
    if (current && !list.some((item) => item.value === current)) {
      list.unshift({ value: current, name: ltFmt("{{0}}（当前）", [current]), description: lt("当前 ACP 上报值，不在可选列表") });
    }
    return list;
  })();
  const activeContextControls = activeId
    ? contextControlsBySession[activeId] ?? { injectPublishedRules: true }
    : { injectPublishedRules: true };
  const contextPercent = contextUsagePercent(activeContextUsage);
  const contextLevel = contextUsageLevel(activeContextUsage);
  const compactCommand = activeCommands.find((command) => command.name === "compact") ?? null;

  useEffect(() => {
    const target = activeSession?.cwd || cwd.trim() || defaultCwd;
    if (!target) {
      setPublishedRulesCount(null);
      return;
    }
    let cancelled = false;
    listAcpPublishedRules(target)
      .then((res) => {
        if (!cancelled) setPublishedRulesCount(Array.isArray(res.rules) ? res.rules.length : 0);
      })
      .catch(() => {
        if (!cancelled) setPublishedRulesCount(null);
      });
    return () => {
      cancelled = true;
    };
  }, [activeSession?.cwd, cwd, defaultCwd]);

  const triggerSources = useMemo<ComposerMenuSource[]>(() => {
    const commandItems = (commands: readonly AcpAvailableCommand[]) =>
      commands.map((command) => ({
        id: `cmd-${command.name}`,
        trigger: "/",
        title: `/${command.name}`,
        label: `/${command.name}`,
        description: command.description || "",
        hint: command.input?.hint ? ` ${command.input.hint}` : undefined,
        section: lt("ACP 命令"),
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
              description: lt("文件"),
              section: lt("工作区文件"),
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

  const readyHarnesses = harnesses.filter((item) => item.installed);
  const selectableHarnesses = (() => {
    const list = [...readyHarnesses];
    if (headerHarnessId && !list.some((item) => item.id === headerHarnessId)) {
      const current = harnesses.find((item) => item.id === headerHarnessId);
      if (current) list.unshift(current);
    }
    return list;
  })();
  const managerHarnesses = (() => {
    const q = harnessQuery.trim().toLowerCase();
    return harnesses
      .filter((item) => harnessFilter === "all" || item.installed)
      .filter((item) => {
        if (!q) return true;
        return [item.label, item.id, item.description, item.registryVersion, item.repository, item.website]
          .some((value) => String(value ?? "").toLowerCase().includes(q));
      })
      .sort((a, b) => {
        if (a.installed !== b.installed) return a.installed ? -1 : 1;
        return String(a.label).localeCompare(String(b.label), "en");
      });
  })();
  const featuredHarnesses = (() => {
    const out: AcpHarnessInfo[] = [];
    const seen = new Set<string>();
    for (const id of ["claude-code", "codex", "opencode", "doubao"]) {
      const match = harnesses.find((item) => item.id === id && item.installed);
      if (match) {
        out.push(match);
        seen.add(match.id);
      }
    }
    for (const item of readyHarnesses) {
      if (out.length >= 4) break;
      if (!seen.has(item.id)) {
        out.push(item);
        seen.add(item.id);
      }
    }
    return out;
  })();
  const activeSessionTitle = activeSession?.title || lt("新对话");
  const shownWorkspaceName = workspaceName(shownCwd || defaultCwd, home);
  const contextBarWidth = contextPercent === null ? 0 : Math.max(2, Math.min(100, contextPercent));

  return (
    <div
      className="relative flex h-full min-h-0 w-full overflow-hidden bg-background"
      data-testid="facet-acp-chat"
    >
      {/* Left rail: collapsible, workspace-grouped conversations. */}
      {sidebarCollapsed ? (
        <aside className="flex w-14 shrink-0 flex-col items-center gap-2 border-r border-border bg-muted/20 py-3">
          <button
            type="button"
            onClick={handleToggleSidebar}
            className="grid h-9 w-9 place-items-center rounded-lg text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
            title={lt("展开会话列表")}
            aria-label={lt("展开会话列表")}
            data-testid="acp-sidebar-toggle"
          >
            <PanelLeftOpen className="h-4 w-4" />
          </button>
          <button
            type="button"
            onClick={handleNewConversation}
            className="grid h-9 w-9 place-items-center rounded-lg bg-primary text-primary-foreground transition-opacity hover:opacity-90"
            title={lt("新建对话")}
            aria-label={lt("新建对话")}
            data-testid="acp-new-session"
          >
            <Plus className="h-4 w-4" />
          </button>
          <div className="my-1 h-px w-6 bg-border" />
          <button
            type="button"
            onClick={() => setHarnessManagerOpen(true)}
            className="grid h-9 w-9 place-items-center rounded-lg text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
            title={ltFmt("浏览全部 {{0}} 个 Harness", [harnesses.length])}
            aria-label={lt("浏览全部 Harness")}
            data-testid="acp-harness-manage"
          >
            <LayoutGrid className="h-4 w-4" />
          </button>
          <div className="mt-auto">
            <button
              type="button"
              onClick={handleToggleSidebar}
              className="grid h-9 w-9 place-items-center rounded-lg text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
              title={lt("展开会话列表")}
              aria-label={lt("展开会话列表")}
            >
              <Search className="h-4 w-4" />
            </button>
          </div>
        </aside>
      ) : (
        <aside className="flex w-[268px] shrink-0 flex-col border-r border-border bg-muted/20" data-testid="acp-sidebar">
          <div className="flex items-center justify-between gap-2 px-3 pb-2 pt-3">
            <div className="min-w-0">
              <div className="text-sm font-semibold tracking-tight">{lt("对话")}</div>
              <div className="text-[10px] text-muted-foreground">{lt("对话记录")}</div>
            </div>
            <div className="flex items-center gap-0.5">
              <button
                type="button"
                onClick={() => void refreshSessions()}
                className="grid h-7 w-7 place-items-center rounded-md text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
                title={lt("刷新会话列表")}
                aria-label={lt("刷新会话列表")}
                data-testid="acp-refresh"
              >
                <RefreshCw className="h-3.5 w-3.5" />
              </button>
              <button
                type="button"
                onClick={handleToggleSidebar}
                className="grid h-7 w-7 place-items-center rounded-md text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
                title={lt("收起会话列表")}
                aria-label={lt("收起会话列表")}
                data-testid="acp-sidebar-toggle"
              >
                <PanelLeftClose className="h-3.5 w-3.5" />
              </button>
            </div>
          </div>

          <div className="space-y-2 px-3 pb-2">
            <button
              type="button"
              onClick={handleNewConversation}
              className="flex h-9 w-full items-center justify-center gap-1.5 rounded-lg bg-primary px-3 text-xs font-medium text-primary-foreground transition-opacity hover:opacity-90"
              data-testid="acp-new-session"
            >
              <Plus className="h-3.5 w-3.5" />
              {lt("新建对话")}
            </button>
            <div className="relative">
              <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground" aria-hidden />
              <input
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder={lt("搜索会话、工作区…")}
                className="h-8 w-full rounded-lg border border-border/80 bg-background pl-8 pr-8 text-xs text-foreground outline-none placeholder:text-muted-foreground focus:ring-2 focus:ring-ring"
                data-testid="acp-session-search"
                aria-label={lt("搜索会话")}
              />
              {searchQuery ? (
                <button
                  type="button"
                  onClick={() => setSearchQuery("")}
                  className="absolute right-0.5 top-1/2 -translate-y-1/2 rounded p-2 text-muted-foreground hover:bg-muted hover:text-foreground"
                  aria-label={lt("清空搜索")}
                  data-testid="acp-session-search-clear"
                >
                  <X className="h-3 w-3" />
                </button>
              ) : null}
            </div>
          </div>

          <div className="flex-1 space-y-2 overflow-auto px-2 pb-2" data-testid="acp-session-list">
            {loading && (
              <div className="flex items-center gap-2 px-2 py-3 text-xs text-muted-foreground">
                <Loader2 className="h-3.5 w-3.5 animate-spin" /> {lt("加载会话…")}
              </div>
            )}
            {!loading && grouped.length === 0 && (
              <div className="px-2 py-4 text-xs leading-relaxed text-muted-foreground" data-testid="acp-session-empty">
                {searchQuery.trim() ? lt("没有匹配的会话。") : lt("还没有会话。发送第一条消息开始对话。")}
              </div>
            )}
            {grouped.map((group) => {
              const collapsed = Boolean(collapsedGroups[group.cwd]);
              return (
                <div key={group.cwd} className="space-y-0.5">
                  <button
                    type="button"
                    onClick={() =>
                      setCollapsedGroups((prev) => ({ ...prev, [group.cwd]: !prev[group.cwd] }))
                    }
                    className="flex w-full items-center gap-1.5 rounded-md px-2 py-1.5 text-left text-[11px] font-medium text-muted-foreground transition-colors hover:bg-muted/60 hover:text-foreground"
                    title={group.cwd}
                    aria-expanded={!collapsed}
                  >
                    {collapsed ? (
                      <ChevronRight className="h-3 w-3 shrink-0" aria-hidden />
                    ) : (
                      <ChevronDown className="h-3 w-3 shrink-0" aria-hidden />
                    )}
                    <Folder className="h-3 w-3 shrink-0" aria-hidden />
                    <span className="min-w-0 flex-1 truncate">{workspaceName(group.cwd, home)}</span>
                    <span className="shrink-0 rounded-full bg-muted px-1.5 py-0.5 text-[10px] tabular-nums">
                      {group.items.length}
                    </span>
                  </button>
                  {!collapsed &&
                    group.items.map((s) => {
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
                          className={`group relative flex cursor-pointer items-start gap-2 rounded-lg px-2 py-2 text-left outline-none transition-colors focus-visible:ring-2 focus-visible:ring-ring ${
                            isActive
                              ? "bg-background text-foreground shadow-[inset_0_0_0_1px_hsl(var(--border))]"
                              : "text-muted-foreground hover:bg-muted/60 hover:text-foreground"
                          }`}
                          data-testid={`acp-session-item-${s.id}`}
                          data-active={isActive ? "true" : "false"}
                        >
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
                                  if (skipRenameBlurRef.current) {
                                    skipRenameBlurRef.current = false;
                                    return;
                                  }
                                  if (editingSessionId === s.id) void handleRenameSession(s.id, editTitle);
                                }}
                                className="h-6 w-full rounded border border-border bg-background px-1.5 text-xs text-foreground outline-none focus:ring-2 focus:ring-ring"
                                data-testid="acp-rename-input"
                                aria-label={lt("会话标题")}
                                autoFocus
                              />
                            ) : (
                              <div className="flex items-center gap-1.5">
                                <span className="truncate text-xs font-medium" title={s.title || lt("新对话")}>
                                  {s.title || lt("新对话")}
                                </span>
                                {isRunning && (
                                  <span className="inline-flex shrink-0 items-center gap-1 rounded-full bg-primary/15 px-1.5 py-0.5 text-[10px] text-primary">
                                    <Loader2 className="h-2.5 w-2.5 animate-spin" /> {lt("运行")}
                                  </span>
                                )}
                              </div>
                            )}
                            <div className="mt-1 flex items-center gap-1.5 text-[10px] text-muted-foreground">
                              <span className="truncate">{hLabel}</span>
                              <span>·</span>
                              <span className="shrink-0">{formatUpdated(s.updatedAt)}</span>
                              {typeof s.turnCount === "number" && (
                                <>
                                  <span>·</span>
                                  <span className="shrink-0">{s.turnCount} {lt("轮")}</span>
                                </>
                              )}
                            </div>
                            {s.model || s.effort ? (
                              <div
                                className="mt-0.5 flex flex-wrap items-center gap-1 text-[10px] text-muted-foreground"
                                data-testid={`acp-session-meta-${s.id}`}
                              >
                                {s.model ? (
                                  <span className="max-w-full truncate rounded bg-muted px-1 py-0.5" title={ltFmt("模型：{{0}}", [s.model])}>
                                    {s.model}
                                  </span>
                                ) : null}
                                {s.effort ? (
                                  <span className="shrink-0 rounded bg-muted px-1 py-0.5" title={ltFmt("思考力度：{{0}}", [s.effort])}>
                                    {lt("思考")} {s.effort}
                                  </span>
                                ) : null}
                              </div>
                            ) : null}
                          </div>
                          <div className="flex shrink-0 items-center gap-0.5 opacity-70 sm:opacity-0 sm:transition-opacity sm:group-focus-within:opacity-100 sm:group-hover:opacity-100">
                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                setEditingSessionId(s.id);
                                setEditTitle(s.title || "");
                              }}
                              className="rounded p-2 text-muted-foreground hover:bg-muted hover:text-foreground"
                              title={lt("重命名会话")}
                              aria-label={lt("重命名会话")}
                              data-testid={`acp-rename-session-${s.id}`}
                            >
                              <Pencil className="h-3 w-3" />
                            </button>
                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                if (isRunning && !window.confirm(ltFmt("会话「{{0}}」正在生成，删除会立即停止本轮生成。确定删除？", [s.title || lt("新对话")]))) return;
                                if (!isRunning && !window.confirm(ltFmt("确定删除会话「{{0}}」？消息和附件会一并删除，且不可恢复。", [s.title || lt("新对话")]))) return;
                                void handleDelete(s.id);
                              }}
                              className="rounded p-2 text-muted-foreground hover:bg-destructive/10 hover:text-destructive"
                              title={lt("删除会话")}
                              aria-label={lt("删除会话")}
                            >
                              <Trash2 className="h-3 w-3" />
                            </button>
                          </div>
                        </div>
                      );
                    })}
                </div>
              );
            })}
          </div>

          {advancedOpen && (
            <div className="space-y-1 border-t border-border/70 p-2 text-[11px] text-muted-foreground" data-testid="acp-advanced-sidebar">
              {onOpenClassic && (
                <button
                  type="button"
                  onClick={onOpenClassic}
                  className="w-full rounded-md px-2 py-1.5 text-left transition-colors hover:bg-muted hover:text-foreground"
                  data-testid="acp-open-classic"
                >
                  {lt("经典多智能体对话（dsh）→")}
                </button>
              )}
              <div className="px-2 pb-0.5 text-[10px] opacity-70">{lt("会话保存在本机 facet 数据目录")}</div>
            </div>
          )}
        </aside>
      )}

      {/* Main conversation column. */}
      <section className="flex min-w-0 flex-1 flex-col bg-card/30">
        <header className="flex min-h-12 shrink-0 flex-wrap items-center gap-1.5 border-b border-border bg-card px-3 py-1.5 md:h-12 md:flex-nowrap md:py-0">
          {advancedOpen && (
            <div className="flex min-w-0 max-w-full items-center gap-1">
              <select
                className="h-8 min-w-0 max-w-[168px] rounded-lg border border-border bg-background px-2.5 text-xs font-medium text-foreground outline-none focus:ring-2 focus:ring-ring"
                value={headerHarnessId}
                onChange={(e) => handleHarnessChange(e.target.value)}
                data-testid="acp-harness-select"
                aria-label={lt("选择 Harness")}
                title={lt("选择 Harness（全部可用与可安装见右侧按钮）")}
              >
                {!selectableHarnesses.some((h) => h.id === headerHarnessId) && headerHarnessId ? (
                  <option value={headerHarnessId} disabled>
                    {headerHarness?.label ?? headerHarnessId}
                  </option>
                ) : null}
                {selectableHarnesses.map((h) => (
                  <option key={h.id} value={h.id}>
                    {h.label}
                  </option>
                ))}
              </select>
              <button
                type="button"
                onClick={() => setHarnessManagerOpen(true)}
                className="grid h-8 w-8 shrink-0 place-items-center rounded-lg border border-border text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
                title={ltFmt("浏览全部 {{0}} 个 Harness（含 ACP Registry）", [harnesses.length])}
                aria-label={lt("浏览全部 Harness")}
                data-testid="acp-harness-manage"
              >
                <LayoutGrid className="h-3.5 w-3.5" />
              </button>
              {activeAgentInfo ? (
                <span
                  className="hidden max-w-[150px] items-center gap-1 truncate rounded-full bg-muted px-2 py-0.5 text-[10px] text-muted-foreground lg:inline-flex"
                  data-testid="acp-harness-version"
                  title={[activeAgentInfo.name, activeAgentInfo.title, activeAgentInfo.version].filter(Boolean).join(" · ")}
                >
                  {activeAgentInfo.title || activeAgentInfo.name || headerHarnessId}
                  {activeAgentInfo.version ? ` v${activeAgentInfo.version}` : ""}
                </span>
              ) : null}
              <span className="mx-1 hidden h-4 w-px bg-border md:block" />
              <select
                className="h-8 min-w-0 max-w-[188px] rounded-lg border border-transparent bg-transparent px-2 text-xs font-medium text-foreground outline-none transition-colors hover:bg-muted focus:ring-2 focus:ring-ring disabled:opacity-60"
                value={selectedModel}
                onChange={(e) => void handleModelChange(e.target.value)}
                disabled={configBusy}
                data-testid="acp-model-select"
                aria-label={lt("选择模型")}
                title={
                  modelOption
                    ? ltFmt("{{0}}：来自 Harness ACP 握手{{1}}", [modelOption.name || modelOption.id, modelOption.currentValue ? ltFmt("（当前 {{0}}）", [modelOption.currentValue]) : ""])
                    : lt("当前 Harness 尚未上报模型配置；已有缓存提示则来自历史握手")
                }
              >
                <option value="">{modelOption ? lt("默认（Harness 当前值）") : lt("默认模型")}</option>
                {modelChoices.map((choice) => (
                  <option key={choice.value} value={choice.value} title={choice.description}>
                    {formatConfigChoiceLabel(choice)}
                  </option>
                ))}
              </select>
              {effortOption ? (
                <select
                  className="h-8 min-w-0 max-w-[132px] rounded-lg border border-transparent bg-transparent px-2 text-xs text-muted-foreground outline-none transition-colors hover:bg-muted hover:text-foreground focus:ring-2 focus:ring-ring disabled:opacity-60"
                  value={selectedEffort}
                  onChange={(e) => void handleEffortChange(e.target.value)}
                  disabled={configBusy}
                  data-testid="acp-effort-select"
                  aria-label={lt("选择思考力度")}
                  title={ltFmt("{{0}}：来自 Harness ACP 握手", [effortOption.name || lt("思考力度")])}
                >
                  <option value="">{lt("默认")}</option>
                  {effortChoices.map((choice) => (
                    <option key={choice.value} value={choice.value} title={choice.description}>
                      {formatConfigChoiceLabel(choice)}
                    </option>
                  ))}
                </select>
              ) : null}
            </div>
          )}

          <div className="ml-auto flex shrink-0 items-center gap-1.5">
            <button
              type="button"
              onClick={() => setAdvancedOpen((v) => !v)}
              aria-expanded={advancedOpen}
              className={`inline-flex h-8 items-center gap-1.5 rounded-lg border px-2.5 text-[11px] font-medium transition-colors ${
                advancedOpen
                  ? "border-primary/40 bg-primary/10 text-primary"
                  : "border-border text-muted-foreground hover:bg-muted hover:text-foreground"
              }`}
              title={lt("展开 Harness、模型、思考力度与工作目录等执行设置")}
              data-testid="acp-advanced-toggle"
            >
              <Settings2 className="h-3.5 w-3.5" aria-hidden />
              {lt("执行设置")}
            </button>
            <button
              type="button"
              onClick={() => setAbilityManagerOpen(true)}
              className={`inline-flex h-8 items-center gap-1.5 rounded-lg border px-2.5 text-[11px] font-medium transition-colors ${
                activeAbilityCount > 0
                  ? "border-primary/40 bg-primary/10 text-primary"
                  : "border-border text-muted-foreground hover:bg-muted hover:text-foreground"
              }`}
              title={
                activeSession
                  ? lt("查看当前会话绑定的版本化能力与最近挂载快照")
                  : lt("为新会话绑定版本化能力（stable 通道，运行时自动刷新）")
              }
              data-testid="acp-ability-manager-toggle"
            >
              <BookOpen className="h-3.5 w-3.5" aria-hidden />
              {activeAbilityCount > 0 ? ltFmt("能力 {{0}}", [activeAbilityCount]) : lt("能力")}
            </button>
            <span
              className="hidden items-center gap-1.5 rounded-full border border-border px-2 py-0.5 text-[10px] text-muted-foreground xl:inline-flex"
              data-testid="acp-status-badge"
            >
              <span
                className={`h-1.5 w-1.5 rounded-full ${
                  activeStreaming ? "animate-pulse bg-primary" : activeSession ? "bg-emerald-500" : "bg-muted-foreground/50"
                }`}
              />
              {activeStreaming
                ? lt("流式回复中")
                : activeSession
                  ? ltFmt("{{0}} · 已连接", [harnesses.find((h) => h.id === activeSession.harness)?.label ?? activeSession.harness])
                  : lt("新对话")}
            </span>
            <button
              type="button"
              onClick={() => {
                setWorkspaceOpen(false);
                writeLs(LS.workspaceOpen, "0");
                if (contextPanelOpen && contextPanelMode === "settings") {
                  setContextPanelOpen(false);
                } else {
                  setContextPanelMode("settings");
                  setContextPanelOpen(true);
                }
              }}
              aria-expanded={contextPanelOpen && contextPanelMode === "settings"}
              className={`inline-flex h-8 items-center gap-1.5 rounded-lg border px-2.5 text-[11px] font-medium tabular-nums transition-colors ${
                contextLevel === "danger"
                  ? "border-destructive/60 bg-destructive/10 text-destructive"
                  : contextLevel === "warn"
                    ? "border-amber-500/60 bg-amber-500/10 text-amber-700 dark:text-amber-400"
                    : "border-border text-muted-foreground hover:bg-muted hover:text-foreground"
              }`}
              data-testid="acp-context-toggle"
              title={lt("会话设置：上下文用量、已发布规则注入、压缩与新开上下文")}
            >
              <Gauge className="h-3.5 w-3.5" aria-hidden />
              {lt("上下文")}{" "}
              {contextPercent !== null
                ? `${contextPercent}%`
                : activeContextUsage
                  ? `${formatTokens(activeContextUsage.used)} / ${formatTokens(activeContextUsage.size)}`
                  : "—"}
              {contextLevel === "danger" || contextLevel === "warn" ? (
                <AlertTriangle className="h-3 w-3" aria-hidden />
              ) : null}
              <span
                className="hidden text-[10px] font-normal tabular-nums opacity-70 2xl:inline"
                data-testid="acp-context-usage"
              >
                {activeContextUsage
                  ? `${formatTokens(activeContextUsage.used)} / ${formatTokens(activeContextUsage.size)}${formatCost(activeContextUsage.cost)}`
                  : ""}
              </span>
            </button>
            <button
              type="button"
              onClick={() => {
                setWorkspaceOpen(false);
                writeLs(LS.workspaceOpen, "0");
                if (contextPanelOpen && contextPanelMode === "inspector") {
                  setContextPanelOpen(false);
                } else {
                  setContextPanelMode("inspector");
                  setContextPanelOpen(true);
                }
              }}
              aria-expanded={contextPanelOpen && contextPanelMode === "inspector"}
              className={`inline-flex h-8 items-center gap-1.5 rounded-lg border px-2.5 text-[11px] font-medium transition-colors ${
                contextPanelOpen && contextPanelMode === "inspector"
                  ? "border-primary/40 bg-primary/10 text-primary"
                  : "border-border text-muted-foreground hover:bg-muted hover:text-foreground"
              }`}
              data-testid="acp-context-inspector-toggle"
              title={lt("Context 检查器：查看 Facet 实际发给 Harness 的 Prompt、逐轮上下文、Harness 申报能力与 Token 用量（含智能体可读 JSON/Markdown）")}
            >
              <Braces className="h-3.5 w-3.5" aria-hidden />
              Context
            </button>
            <button
              type="button"
              onClick={toggleWorkspace}
              aria-pressed={workspaceOpen}
              className={`inline-flex h-8 items-center gap-1.5 rounded-lg border px-2.5 text-[11px] font-medium transition-colors ${
                workspaceOpen
                  ? "border-primary/40 bg-primary/10 text-primary"
                  : "border-border text-muted-foreground hover:bg-muted hover:text-foreground"
              }`}
              title={workspaceOpen ? lt("收起产出面板") : lt("打开产出面板：文档 / 看板 / 规则 / 验证 / 记忆（文件 / Git / 终端在底层）")}
              data-testid="acp-workspace-toggle"
            >
              {workspaceOpen ? <PanelRightClose className="h-3.5 w-3.5" /> : <PanelRightOpen className="h-3.5 w-3.5" />}
              {lt("产出")}
            </button>
          </div>
        </header>

        {advancedOpen && (
          <div className="flex h-9 shrink-0 items-center gap-2 border-b border-border/70 bg-card/70 px-3">
            <Folder className="h-3.5 w-3.5 shrink-0 text-muted-foreground" aria-hidden />
            <input
              className="h-7 min-w-0 flex-1 truncate border-0 bg-transparent px-0.5 font-mono text-[11px] text-muted-foreground outline-none placeholder:text-muted-foreground/70 focus:text-foreground"
              value={shownCwd}
              onChange={(e) => handleCwdChange(e.target.value)}
              placeholder={lt("工作目录，例如 ~/repo 或 /path/to/repo")}
              data-testid="acp-cwd-input"
              aria-label={lt("工作目录")}
              title={activeSession ? ltFmt("当前会话工作目录：{{0}}", [activeSession.cwd]) : lt("新会话工作目录")}
            />
            <span className="hidden max-w-[220px] truncate text-[11px] text-muted-foreground md:inline" title={activeSessionTitle}>
              {activeSession ? activeSessionTitle : ""}
            </span>
            <button
              type="button"
              onClick={handleNewConversation}
              className="inline-flex h-7 shrink-0 items-center gap-1 rounded-md border border-border/80 bg-background px-2 text-[11px] text-foreground transition-colors hover:bg-muted"
              title={lt("保留当前 Harness / 模型 / 思考力度 / 工作目录，开始新对话")}
              data-testid="acp-new-with-config"
            >
              <Plus className="h-3 w-3" />
              {lt("新会话")}
            </button>
          </div>
        )}


        <div className="relative flex min-h-0 flex-1">
          <div className="flex min-w-0 flex-1 flex-col">
            <div className="relative min-h-0 flex-1">
              <div
                ref={scrollRef}
                onScroll={handleTranscriptScroll}
                className="h-full min-h-0 overflow-auto px-5 py-6"
                data-testid="acp-transcript"
              >
                {loading ? (
                  <div className="flex h-full items-center justify-center gap-2 text-sm text-muted-foreground">
                    <Loader2 className="h-4 w-4 animate-spin" /> {lt("正在连接 Facet ACP 对话…")}
                  </div>
                ) : bootError ? (
                  <div className="mx-auto mt-10 max-w-md rounded-xl border border-destructive/40 bg-destructive/5 p-4 text-sm text-destructive" role="alert">
                    <div className="font-medium">{lt("无法加载 ACP 对话")}</div>
                    <div className="mt-1 text-xs">{bootError}</div>
                    <button
                      type="button"
                      onClick={() => window.location.reload()}
                      className="mt-3 rounded-md border border-border px-2.5 py-1.5 text-xs text-foreground hover:bg-muted"
                    >
                      {lt("重试")}
                    </button>
                  </div>
                ) : activeTurns.length === 0 ? (
                  <div className="mx-auto flex h-full max-w-2xl flex-col items-center justify-center gap-6 text-center" data-testid="acp-welcome">
                    <div className="grid h-12 w-12 place-items-center rounded-2xl bg-primary/10 text-primary shadow-inner">
                      <Sparkles className="h-5 w-5" aria-hidden />
                    </div>
                    <div className="space-y-2">
                      <h2 className="text-2xl font-semibold tracking-tight">{lt("开始一段新对话")}</h2>
                      <p className="mx-auto max-w-md text-sm leading-relaxed text-muted-foreground">
                        {lt("描述你要完成的事。回复、工具轨迹与产出会保留在当前会话中，随时可以回来继续。")}
                      </p>
                    </div>
                    {advancedOpen && (
                      <div
                        className="flex flex-wrap items-center justify-center gap-1.5 text-[11px] text-muted-foreground"
                        data-testid="acp-welcome-current"
                      >
                        <span className="inline-flex max-w-[260px] items-center gap-1 rounded-full border border-border bg-background px-2.5 py-1" title={shownCwd || defaultCwd}>
                          <Folder className="h-3 w-3 shrink-0" aria-hidden />
                          <span className="truncate">{shownWorkspaceName}</span>
                        </span>
                        <span className="rounded-full border border-border bg-background px-2.5 py-1">
                          {currentHarness?.label ?? lt("未选择 Harness")}
                        </span>
                        <span className="rounded-full border border-border bg-background px-2.5 py-1">
                          {selectedModel || lt("默认模型")}
                        </span>
                        {selectedEffort ? (
                          <span className="rounded-full border border-border bg-background px-2.5 py-1">
                            {lt("思考")} {selectedEffort}
                          </span>
                        ) : null}
                      </div>
                    )}

                    <div
                      className="flex flex-wrap items-center justify-center gap-1.5 text-[11px] text-muted-foreground"
                      data-testid="acp-welcome-abilities"
                    >
                      <button
                        type="button"
                        onClick={() => setAbilityManagerOpen(true)}
                        className="inline-flex items-center gap-1 rounded-full border border-dashed border-border bg-background px-2.5 py-1 text-primary transition-colors hover:bg-primary/5"
                        data-testid="acp-ability-pick-welcome"
                      >
                        <BookOpen className="h-3 w-3" aria-hidden />
                        {activeSession ? lt("查看已绑定能力") : lt("绑定能力")}
                      </button>
                      {activeBoundAbilityIds.length > 0 ? (
                        activeBoundAbilityIds.map((id) => {
                          const meta = abilityCatalog.find((a) => a.id === id);
                          const mounted = activeAbilityMount?.abilities?.find((a) => a.id === id);
                          const version = mounted?.version || meta?.stableVersion || meta?.latestVersion;
                          return (
                            <span
                              key={id}
                              className="inline-flex items-center gap-1 rounded-full border border-primary/30 bg-primary/5 px-2.5 py-1 text-foreground"
                              data-testid={`acp-welcome-ability-${id}`}
                            >
                              {meta ? localizeAbilityLabel(withStaticI18n(meta), locale) : id}
                              {version ? <span className="font-mono text-[10px] text-muted-foreground">v{version}</span> : null}
                            </span>
                          );
                        })
                      ) : (
                        <span className="opacity-75">{lt("未绑定能力（普通对话）；绑定后每轮自动解析并挂载能力契约")}</span>
                      )}
                    </div>
                    {advancedOpen && (
                      <div className="flex flex-wrap items-center justify-center gap-2" data-testid="acp-harness-cards">
                        {featuredHarnesses.map((h) => {
                          const selected = h.id === selectedHarnessId;
                          return (
                            <button
                              key={h.id}
                              type="button"
                              onClick={() => handleHarnessChange(h.id)}
                              className={`inline-flex items-center gap-2 rounded-xl border px-3 py-2 text-left text-xs transition-colors ${
                                selected
                                  ? "border-primary/60 bg-primary/5 text-foreground"
                                  : "border-border bg-background text-muted-foreground hover:border-primary/40 hover:text-foreground"
                              }`}
                              data-testid={`acp-harness-card-${h.id}`}
                            >
                              <span className="font-medium">{h.label}</span>
                              <span className="font-mono text-[10px] opacity-70">
                                {h.version ? `v${h.version}` : transportLabel(h)}
                              </span>
                              {selected ? <Check className="h-3 w-3 text-primary" aria-hidden /> : null}
                            </button>
                          );
                        })}
                        <button
                          type="button"
                          onClick={() => setHarnessManagerOpen(true)}
                          className="inline-flex items-center gap-1.5 rounded-xl border border-dashed border-border px-3 py-2 text-xs font-medium text-primary transition-colors hover:bg-primary/5"
                          data-testid="acp-harness-browse"
                        >
                          <LayoutGrid className="h-3.5 w-3.5" aria-hidden />
                          {lt("全部")} {harnesses.length} {lt("个 Harness")}
                          {registryInfo?.count ? (
                            <span className="font-normal text-muted-foreground">· ACP Registry {registryInfo.count}</span>
                          ) : null}
                        </button>
                      </div>
                    )}

                    <div className="text-[11px] text-muted-foreground/80">
                      {lt("当前目录已发布")} {publishedRulesCount === null ? "—" : ltFmt("{{0}} 条", [publishedRulesCount])}{lt("规则，下一轮自动注入")}
                    </div>
                  </div>
                ) : (
                  <div className="mx-auto max-w-3xl space-y-6">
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
                  title={lt("回到底部")}
                >
                  <ArrowDown className="h-3 w-3" aria-hidden />
                  {lt("回到底部")}
                </button>
              )}
            </div>

            {activePermissions.length > 0 && (
              <div className="mx-auto mb-2 w-full max-w-3xl space-y-2 px-5" data-testid="acp-permission-stack">
                {activePermissions.map((permission) => (
                  <div
                    key={permission.id}
                    className="rounded-xl border border-amber-500/50 bg-amber-500/5 p-3 shadow-sm"
                    data-testid="acp-permission-card"
                    role="alertdialog"
                    aria-label={ltFmt("工具权限请求：{{0}}", [permission.title])}
                  >
                    <div className="flex items-start gap-2">
                      <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0 text-amber-600" aria-hidden />
                      <div className="min-w-0 flex-1">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span className="text-xs font-semibold text-foreground">{lt("需要你的确认")}</span>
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
                            {lt("取消本轮")}
                          </button>
                        </div>
                      </div>
                    </div>
                  </div>
                ))}
              </div>
            )}

            {notice && (
              <div className="mx-auto mb-2 flex w-full max-w-3xl items-start justify-between gap-2 rounded-lg border border-destructive/40 bg-destructive/5 px-3 py-1.5 text-xs text-destructive" role="alert" data-testid="acp-notice">
                <span className="min-w-0 break-words">{notice}</span>
                <button type="button" onClick={() => setNotice(null)} className="shrink-0 underline opacity-80">
                  {lt("关闭")}
                </button>
              </div>
            )}

            <footer className="shrink-0 border-t border-border/70 bg-card px-4 py-3">
              <div className="mx-auto w-full max-w-3xl">
                <ChatComposer
                  value={draft}
                  onChange={applyDraft}
                  onSend={() => void handleSend()}
                  onStop={() => void handleCancel()}
                  sending={activeStreaming}
                  disabled={!headerHarness?.installed || loading || Boolean(bootError)}
                  placeholder={
                    activeStreaming
                      ? lt("本轮生成中… 可点击停止或切换到其他会话")
                      : ltFmt("给 {{0}} 发消息（/ 命令 · @ 文件）", [headerHarness?.label ?? "ACP Harness"])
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
                        ? ltFmt("{{0}}{{1}}{{2}}{{3}}", [headerHarness.label, selectedModel ? ` · ${selectedModel}` : lt(" · 默认模型"), effortOption ? ltFmt(" · 思考 {{0}}", [selectedEffort || lt("默认")]) : "", activeAgentInfo?.version ? ` · v${activeAgentInfo.version}` : ""])
                        : lt("请选择已安装的 Harness")}
                      <span className="hidden opacity-70 sm:inline"> {lt("· Enter 发送 · Shift+Enter 换行")}</span>
                    </span>
                  }
                  labels={{
                    attach: lt("添加文件"),
                    send: lt("发送"),
                    stop: lt("停止"),
                    voiceRecord: lt("语音输入"),
                    voiceStop: lt("停止录音"),
                    voiceRequesting: lt("正在请求麦克风…"),
                    voiceTranscribing: lt("正在转写…"),
                    audioRecord: lt("录音（作为附件发送）"),
                    audioStop: lt("停止录音并上传"),
                    audioRequesting: lt("正在请求麦克风…"),
                    audioUploading: lt("正在上传录音…"),
                    uploading: lt("上传中"),
                    uploadError: lt("上传失败"),
                    removeAttachment: lt("移除附件"),
                    retryAttachment: lt("重试"),
                    previewImage: lt("查看大图"),
                    closePreview: lt("关闭图片预览"),
                    menuEmpty: lt("无匹配项"),
                    menuLoading: slashWarming ? lt("正在启动 ACP 会话，首次握手可能需要几十秒…") : lt("搜索中…"),
                    shortcutHint: lt("↑↓ 选择 · Enter/Tab 插入 · Esc 关闭"),
                  }}
                />
              </div>
            </footer>
          </div>

          {contextPanelOpen ? (
            <aside
              className={`flex shrink-0 flex-col overflow-hidden border-l border-border bg-card max-lg:absolute max-lg:inset-2 max-lg:z-30 max-lg:w-auto max-lg:max-w-none max-lg:rounded-xl max-lg:border max-lg:shadow-2xl ${
                contextPanelMode === "inspector" ? "w-[520px] max-w-[48vw]" : "w-[336px]"
              }`}
              data-testid="acp-context-panel"
              data-panel-mode={contextPanelMode}
            >
              <div className="flex items-center justify-between gap-2 border-b border-border px-3 py-2.5">
                <div className="flex items-center gap-1 rounded-lg border border-border bg-muted/40 p-0.5 text-[11px]">
                  <button
                    type="button"
                    onClick={() => setContextPanelMode("settings")}
                    className={`inline-flex h-7 items-center gap-1 rounded-md px-2 transition-colors ${
                      contextPanelMode === "settings"
                        ? "bg-background text-foreground shadow-sm"
                        : "text-muted-foreground hover:text-foreground"
                    }`}
                    data-testid="acp-context-tab-settings"
                  >
                    <Settings2 className="h-3.5 w-3.5" aria-hidden />
                    {lt("会话设置")}
                  </button>
                  <button
                    type="button"
                    onClick={() => setContextPanelMode("inspector")}
                    className={`inline-flex h-7 items-center gap-1 rounded-md px-2 transition-colors ${
                      contextPanelMode === "inspector"
                        ? "bg-background text-foreground shadow-sm"
                        : "text-muted-foreground hover:text-foreground"
                    }`}
                    data-testid="acp-context-tab-inspector"
                  >
                    <Braces className="h-3.5 w-3.5" aria-hidden />
                    {lt("Context 检查器")}
                  </button>
                </div>
                <button
                  type="button"
                  onClick={() => setContextPanelOpen(false)}
                  className="inline-flex h-7 w-7 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
                  aria-label={lt("关闭上下文面板")}
                  data-testid="acp-context-panel-close"
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              </div>
              {contextPanelMode === "inspector" ? (
                <AcpContextInspector
                  sessionId={activeId}
                  sessionTitle={activeSessionTitle}
                  refreshKey={`${activeId ?? ""}:${activeId ? turnsBySession[activeId]?.length ?? 0 : 0}:${activeStreaming ? "run" : "idle"}`}
                  onNotice={setNotice}
                />
              ) : (
              <div className="flex-1 space-y-4 overflow-auto p-4 text-xs">
                <div className="space-y-2 rounded-xl border border-border bg-background p-3" data-testid="acp-context-usage-detail">
                  <div className="flex items-baseline justify-between gap-2">
                    <span className="font-medium text-foreground">{lt("上下文用量")}</span>
                    <span
                      className={`text-lg font-semibold tabular-nums ${
                        contextLevel === "danger"
                          ? "text-destructive"
                          : contextLevel === "warn"
                            ? "text-amber-700 dark:text-amber-400"
                            : "text-foreground"
                      }`}
                    >
                      {contextPercent !== null ? `${contextPercent}%` : lt("未上报")}
                    </span>
                  </div>
                  <div className="h-1.5 w-full overflow-hidden rounded-full bg-muted">
                    <div
                      className={`h-full rounded-full transition-all ${
                        contextLevel === "danger"
                          ? "bg-destructive"
                          : contextLevel === "warn"
                            ? "bg-amber-500"
                            : "bg-primary"
                      }`}
                      style={{ width: `${contextBarWidth}%` }}
                    />
                  </div>
                  <div className="flex flex-wrap items-center gap-x-3 gap-y-1 tabular-nums text-muted-foreground">
                    <span>
                      Token {formatTokens(activeContextUsage?.used)} / {formatTokens(activeContextUsage?.size)}
                    </span>
                    {activeContextUsage?.cost ? <span>{lt("费用")} {formatCost(activeContextUsage.cost)}</span> : null}
                  </div>
                  {contextLevel === "danger" ? (
                    <div className="flex items-start gap-1.5 rounded-lg bg-destructive/5 px-2 py-1.5 text-destructive" role="alert" data-testid="acp-context-warning">
                      <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden />
                      {lt("上下文已接近上限（≥90%），建议压缩上下文或保留配置新开上下文。")}
                    </div>
                  ) : contextLevel === "warn" ? (
                    <div className="flex items-start gap-1.5 rounded-lg bg-amber-500/10 px-2 py-1.5 text-amber-700 dark:text-amber-400" data-testid="acp-context-warning">
                      <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden />
                      {lt("上下文用量偏高（≥75%），建议准备压缩或新开上下文。")}
                    </div>
                  ) : contextPercent === null ? (
                    <div className="text-muted-foreground">{lt("当前 Harness 尚未上报 context window 用量；发送一轮后才会出现真实数值。")}</div>
                  ) : (
                    <div className="text-muted-foreground">{lt("上下文用量正常。")}</div>
                  )}
                </div>

                <div className="rounded-xl border border-border bg-background p-3">
                  <div className="flex items-start justify-between gap-3">
                    <div className="min-w-0 flex-1 space-y-0.5">
                      <div className="font-medium text-foreground">{lt("注入已发布规则")}</div>
                      <div className="text-[11px] leading-relaxed text-muted-foreground">
                        {lt("下一轮开始前生效；当前工作目录已发布")} {publishedRulesCount === null ? lt("未知") : ltFmt("{{0}} 条", [publishedRulesCount])}{lt("规则，关闭后仅本会话不再自动注入。")}
                      </div>
                    </div>
                    <label className="-my-1 inline-flex min-h-7 shrink-0 cursor-pointer items-center gap-1.5 text-[11px] text-muted-foreground">
                      <input
                        type="checkbox"
                        className="h-4 w-4 accent-primary"
                        checked={activeContextControls.injectPublishedRules}
                        disabled={!activeId || contextSaving}
                        onChange={(e) => void handleToggleInjectRules(e.target.checked)}
                        data-testid="acp-context-inject-rules"
                      />
                      {activeContextControls.injectPublishedRules ? lt("已开启") : lt("已关闭")}
                    </label>
                  </div>
                </div>

                <div className="space-y-2 rounded-xl border border-border bg-background p-3">
                  <div className="font-medium text-foreground">{lt("上下文操作")}</div>
                  <div className="flex flex-col gap-2">
                    {compactCommand && activeId ? (
                      <button
                        type="button"
                        onClick={() => void handleSend({ text: `/${compactCommand.name}`, keepDraft: true })}
                        disabled={activeStreaming || configBusy}
                        className="inline-flex h-8 items-center justify-center gap-1.5 rounded-lg border border-border px-2.5 text-xs text-foreground transition-colors hover:bg-muted disabled:opacity-50"
                        data-testid="acp-context-compact"
                        title={lt("发送 Harness ACP 声明的 /compact 命令（不伪造客户端压缩），不会清空当前草稿与附件")}
                      >
                        {activeStreaming ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : null}
                        {lt("压缩上下文（/")}{compactCommand.name}{lt("）")}
                      </button>
                    ) : null}
                    <button
                      type="button"
                      onClick={() => {
                        setContextPanelOpen(false);
                        handleNewConversation();
                      }}
                      className="inline-flex h-8 items-center justify-center gap-1.5 rounded-lg border border-border px-2.5 text-xs text-foreground transition-colors hover:bg-muted"
                      data-testid="acp-context-new"
                      title={lt("保留当前 Harness / 模型 / 思考力度 / 工作目录，开始新会话（清理上下文）")}
                    >
                      <Plus className="h-3.5 w-3.5" />
                      {lt("保留配置新开上下文")}
                    </button>
                  </div>
                  <div className="text-[11px] leading-relaxed text-muted-foreground" data-testid="acp-context-actions-hint">
                    {compactCommand
                      ? activeId
                        ? ltFmt("压缩由 Harness 自身执行（/{{0}}{{1}}）。", [compactCommand.name, compactCommand.description ? ltFmt("：{{0}}", [compactCommand.description]) : ""])
                        : lt("选择或创建会话后可执行 Harness 声明的压缩命令。")
                      : lt("当前 Harness 未声明 compact 命令，无法伪造客户端压缩；可保留配置新开上下文。")}
                  </div>
                </div>

                {activeModes?.availableModes?.length ? (
                  <div className="rounded-xl border border-border bg-background p-3">
                    <div className="mb-2 font-medium text-foreground">{lt("会话模式")}</div>
                    <div className="flex flex-wrap items-center gap-1.5 text-[11px] text-muted-foreground">
                      {activeModes.availableModes.map((mode) => (
                        <span
                          key={mode.id}
                          className={`rounded-full border px-2 py-0.5 ${
                            mode.id === activeModes.currentModeId
                              ? "border-primary/50 bg-primary/10 text-primary"
                              : "border-border"
                          }`}
                        >
                          {mode.name || mode.id}
                        </span>
                      ))}
                    </div>
                  </div>
                ) : null}

                <div className="space-y-1.5 rounded-xl border border-border bg-background p-3">
                  <div className="font-medium text-foreground">{lt("当前 Harness")}</div>
                  <div className="flex items-center justify-between gap-2">
                    <span className="truncate">{headerHarness?.label ?? headerHarnessId}</span>
                    <span className="shrink-0 rounded-full bg-muted px-2 py-0.5 text-[10px] text-muted-foreground">
                      {transportLabel(headerHarness)}
                    </span>
                  </div>
                  <div className="font-mono text-[10px] text-muted-foreground">
                    {headerHarnessId}
                    {activeAgentInfo?.version ? ` · v${activeAgentInfo.version}` : headerHarness?.registryVersion ? ` · v${headerHarness.registryVersion}` : ""}
                  </div>
                  {headerHarness?.description ? (
                    <div className="text-[11px] leading-relaxed text-muted-foreground">{headerHarness.description}</div>
                  ) : null}
                  {headerHarness?.repository ? (
                    <a
                      href={headerHarness.repository}
                      target="_blank"
                      rel="noreferrer"
                      className="inline-flex items-center gap-1 text-[11px] text-primary hover:underline"
                    >
                      {lt("查看仓库")} <ExternalLink className="h-3 w-3" aria-hidden />
                    </a>
                  ) : null}
                </div>

                <button
                  type="button"
                  onClick={() => setContextPanelMode("inspector")}
                  className="flex w-full items-center justify-between gap-2 rounded-xl border border-dashed border-border bg-background p-3 text-left text-[11px] text-foreground transition-colors hover:bg-muted/50"
                  data-testid="acp-context-open-inspector"
                  title={lt("查看 Facet 实际发给 Harness 的 Prompt、逐轮上下文与智能体可读导出")}
                >
                  <span className="inline-flex items-center gap-1.5">
                    <Braces className="h-3.5 w-3.5 text-primary" aria-hidden />
                    {lt("打开 Context 检查器")}
                    <span className="text-muted-foreground">{lt("（Prompt / Timeline / Harness / Token）")}</span>
                  </span>
                  <ChevronRight className="h-3.5 w-3.5 shrink-0 text-muted-foreground" aria-hidden />
                </button>
              </div>
              )}
            </aside>
          ) : null}
        </div>
      </section>

      {/* Harness manager sheet: all curated + ACP Registry harnesses, install on demand. */}
      {abilityManagerOpen ? (
        <div
          className="absolute inset-0 z-40 flex justify-end bg-black/25"
          onClick={() => setAbilityManagerOpen(false)}
          data-testid="acp-ability-manager-backdrop"
        >
          <aside
            className="flex h-full w-[540px] max-w-[94vw] flex-col border-l border-border bg-card shadow-2xl"
            onClick={(e) => e.stopPropagation()}
            data-testid="acp-ability-manager"
          >
            <div className="flex items-start justify-between gap-3 border-b border-border px-4 py-3">
              <div>
                <div className="flex items-center gap-2 text-sm font-semibold">
                  <BookOpen className="h-4 w-4 text-primary" aria-hidden />
                  {activeSession ? lt("会话绑定的能力") : lt("为新会话绑定能力")}
                </div>
                <div className="mt-0.5 text-[11px] text-muted-foreground">
                  {activeSession
                    ? lt("新会话创建时绑定 abilityRefs，每轮自动解析 stable 通道并刷新快照")
                    : lt("选定后写入新建会话的 abilityRefs；运行时每轮自动解析并刷新到最新 stable 版本")}
                </div>
              </div>
              <div className="flex shrink-0 items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => void loadAbilityCatalog()}
                  disabled={abilityCatalogLoading}
                  className="inline-flex h-8 items-center gap-1 rounded-lg border border-border px-2.5 text-[11px] text-muted-foreground transition-colors hover:bg-muted hover:text-foreground disabled:opacity-50"
                  title={lt("刷新版本化能力目录")}
                  data-testid="acp-ability-refresh"
                >
                  {abilityCatalogLoading ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <RefreshCw className="h-3.5 w-3.5" />}
                  {lt("刷新目录")}
                </button>
                <button
                  type="button"
                  onClick={() => setAbilityManagerOpen(false)}
                  className="grid h-8 w-8 place-items-center rounded-lg text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
                  aria-label={lt("关闭能力管理")}
                  data-testid="acp-ability-manager-close"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>
            </div>
            <div className="min-h-0 flex-1 space-y-3 overflow-auto p-4">
              {activeSession ? (
                activeBoundAbilityIds.length > 0 ? (
                  <>
                    <div className="rounded-lg border border-border bg-muted/20 p-3 text-[11px] text-muted-foreground" data-testid="acp-ability-mount-summary">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="font-medium text-foreground">{lt("绑定引用")}</span>
                        {activeBoundAbilityIds.map((id) => (
                          <span key={id} className="rounded bg-background px-1.5 py-0.5 font-mono text-[10px] text-foreground">
                            {id}
                          </span>
                        ))}
                      </div>
                      {activeAbilityMount ? (
                        <div className="mt-2 space-y-1 font-mono text-[10px]">
                          <div>
                            {lt("挂载 ID")}：{activeAbilityMount.mountId || "—"} · digest {shortAbilityDigest(activeAbilityMount.digest, 16) || "—"}
                          </div>
                          {activeAbilityMount.refreshedAt ? <div>{lt("最近刷新")}：{activeAbilityMount.refreshedAt}</div> : null}
                          {activeAbilityMount.resolvedAt ? <div>{lt("最近解析")}：{activeAbilityMount.resolvedAt}</div> : null}
                        </div>
                      ) : (
                        <div className="mt-2 text-[10px]">{lt("尚未发送消息：首轮将解析绑定并生成挂载快照")}</div>
                      )}
                    </div>
                    {(activeAbilityMount?.abilities ?? []).map((mounted) => (
                      <div
                        key={`${mounted.id}:${mounted.version}`}
                        className="rounded-lg border border-border p-3 text-xs"
                        data-testid={`acp-ability-mounted-${mounted.id}`}
                      >
                        <div className="flex items-center gap-2">
                          <span className="font-semibold text-foreground">{mounted.id}</span>
                          <span className="rounded border border-border px-1.5 py-0.5 font-mono text-[10px] text-muted-foreground">
                            v{mounted.version || "—"}
                          </span>
                          <span className="ml-auto font-mono text-[10px] text-muted-foreground" title={mounted.digest || ""}>
                            {shortAbilityDigest(mounted.digest, 16)}
                          </span>
                        </div>
                      </div>
                    ))}
                    {activeAbilityMount?.abilities?.length ? null : (
                      <div className="space-y-2">
                        {activeBoundAbilityIds.map((id) => {
                          const meta = abilityCatalog.find((a) => a.id === id);
                          return (
                            <div key={id} className="rounded-lg border border-border p-3 text-xs">
                              <div className="flex items-center gap-2">
                                <span className="font-semibold text-foreground">{meta ? localizeAbilityLabel(withStaticI18n(meta), locale) : id}</span>
                                <span className="font-mono text-[10px] text-muted-foreground">{id}</span>
                              </div>
                              {meta && localizeAbilityDescription(withStaticI18n(meta), locale) ? <p className="mt-1 text-[11px] text-muted-foreground">{localizeAbilityDescription(withStaticI18n(meta), locale)}</p> : null}
                            </div>
                          );
                        })}
                      </div>
                    )}
                  </>
                ) : (
                  <p className="rounded-lg border border-dashed border-border p-4 text-xs text-muted-foreground" data-testid="acp-ability-active-empty">
                    {lt("当前会话未绑定版本化能力。点击“新建对话”后可为新会话绑定。")}
                  </p>
                )
              ) : abilityCatalogError ? (
                <div className="rounded-lg border border-destructive/40 bg-destructive/5 p-3 text-xs text-destructive" data-testid="acp-ability-error">
                  {ltFmt("加载能力目录失败：{{0}}", [abilityCatalogError])}
                </div>
              ) : abilityCatalogLoading && abilityCatalog.length === 0 ? (
                <div className="flex items-center gap-2 p-3 text-xs text-muted-foreground">
                  <Loader2 className="h-3.5 w-3.5 animate-spin" /> {lt("正在加载能力目录…")}
                </div>
              ) : abilityCatalog.length === 0 ? (
                <p className="rounded-lg border border-dashed border-border p-4 text-xs text-muted-foreground" data-testid="acp-ability-empty">
                  {lt("尚未发布任何版本化能力。可在能力目录或通过 POST /api/abilities 发布。")}
                </p>
              ) : (
                abilityCatalog
                  .filter((ability) => !ability.deprecated)
                  .map((ability) => {
                    const checked = draftAbilityRefs.includes(ability.id);
                    return (
                      <button
                        key={ability.id}
                        type="button"
                        onClick={() => toggleDraftAbility(ability.id)}
                        aria-pressed={checked}
                        className={`w-full rounded-lg border p-3 text-left transition-colors ${
                          checked ? "border-primary/60 bg-primary/5" : "border-border hover:bg-muted/40"
                        }`}
                        data-testid={`acp-ability-option-${ability.id}`}
                      >
                        <div className="flex items-center gap-2">
                          <span
                            className={`grid h-4 w-4 shrink-0 place-items-center rounded border ${
                              checked ? "border-primary bg-primary text-primary-foreground" : "border-border"
                            }`}
                          >
                            {checked ? <Check className="h-3 w-3" aria-hidden /> : null}
                          </span>
                          <span className="text-sm font-semibold text-foreground">{localizeAbilityLabel(withStaticI18n(ability), locale)}</span>
                          <span className="font-mono text-[10px] text-muted-foreground">{ability.id}</span>
                          <span className="ml-auto rounded border border-border px-1.5 py-0.5 font-mono text-[10px] text-muted-foreground">
                            {ability.stableVersion ? `stable v${ability.stableVersion}` : `latest v${ability.latestVersion}`}
                          </span>
                        </div>
                        {localizeAbilityDescription(withStaticI18n(ability), locale) ? (
                          <p className="mt-1 pl-6 text-[11px] leading-5 text-muted-foreground">{localizeAbilityDescription(withStaticI18n(ability), locale)}</p>
                        ) : null}
                        <div className="mt-1 flex flex-wrap items-center gap-2 pl-6 font-mono text-[10px] text-muted-foreground">
                          {ability.domain ? <span>{ability.domain}</span> : null}
                          {ability.owner ? <span>· {ability.owner}</span> : null}
                          <span title={ability.digest}>· {shortAbilityDigest(ability.digest, 16)}</span>
                        </div>
                      </button>
                    );
                  })
              )}
            </div>
            {activeSession ? null : (
              <div className="border-t border-border px-4 py-3 text-[11px] text-muted-foreground" data-testid="acp-ability-selected-summary">
                {draftAbilityRefs.length > 0
                  ? ltFmt("已选 {{0}} 个能力，将在发送首条消息创建会话时绑定", [draftAbilityRefs.length])
                  : lt("未选择能力；将创建普通对话")}
              </div>
            )}
          </aside>
        </div>
      ) : null}

      {harnessManagerOpen ? (
        <div
          className="absolute inset-0 z-40 flex justify-end bg-black/25"
          onClick={() => setHarnessManagerOpen(false)}
          data-testid="acp-harness-manager-backdrop"
        >
          <aside
            className="flex h-full w-[560px] max-w-[94vw] flex-col border-l border-border bg-card shadow-2xl"
            onClick={(e) => e.stopPropagation()}
            data-testid="acp-harness-manager"
          >
            <div className="flex items-start justify-between gap-3 border-b border-border px-4 py-3">
              <div>
                <div className="flex items-center gap-2 text-sm font-semibold">
                  <LayoutGrid className="h-4 w-4 text-primary" aria-hidden />
                  {lt("选择 Harness")}
                </div>
                <div className="mt-0.5 text-[11px] text-muted-foreground">
                  {readyHarnesses.length} {lt("个已就绪 · 共")} {harnesses.length} {lt("个（含 ACP Registry）")}
                  {registryInfo?.updatedAt ? ltFmt(" · 目录更新于 {{0}}", [formatUpdated(registryInfo.updatedAt)]) : ""}
                </div>
              </div>
              <div className="flex shrink-0 items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => void handleRefreshRegistry()}
                  disabled={registryRefreshing}
                  className="inline-flex h-8 items-center gap-1 rounded-lg border border-border px-2.5 text-[11px] text-muted-foreground transition-colors hover:bg-muted hover:text-foreground disabled:opacity-50"
                  title={lt("从官方 ACP Registry 拉取最新目录与版本")}
                  data-testid="acp-harness-refresh"
                >
                  {registryRefreshing ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <RefreshCw className="h-3.5 w-3.5" />}
                  {lt("刷新目录")}
                </button>
                <button
                  type="button"
                  onClick={() => setHarnessManagerOpen(false)}
                  className="grid h-8 w-8 place-items-center rounded-lg text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
                  aria-label={lt("关闭 Harness 选择")}
                  data-testid="acp-harness-manager-close"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>
            </div>
            <div className="flex items-center gap-2 border-b border-border px-4 py-2.5">
              <div className="relative min-w-0 flex-1">
                <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground" aria-hidden />
                <input
                  value={harnessQuery}
                  onChange={(e) => setHarnessQuery(e.target.value)}
                  placeholder={lt("搜索名称、id、描述…")}
                  className="h-8 w-full rounded-lg border border-border bg-background pl-8 pr-7 text-xs outline-none placeholder:text-muted-foreground focus:ring-2 focus:ring-ring"
                  data-testid="acp-harness-search"
                  aria-label={lt("搜索 Harness")}
                />
                {harnessQuery ? (
                  <button
                    type="button"
                    onClick={() => setHarnessQuery("")}
                    className="absolute right-0.5 top-1/2 -translate-y-1/2 rounded p-2 text-muted-foreground hover:bg-muted hover:text-foreground"
                    aria-label={lt("清空 Harness 搜索")}
                  >
                    <X className="h-3 w-3" />
                  </button>
                ) : null}
              </div>
              <div className="flex shrink-0 rounded-lg bg-muted p-0.5 text-[11px]">
                <button
                  type="button"
                  onClick={() => setHarnessFilter("all")}
                  className={`rounded-md px-2.5 py-1 transition-colors ${
                    harnessFilter === "all" ? "bg-background font-medium text-foreground shadow-sm" : "text-muted-foreground"
                  }`}
                  data-testid="acp-harness-filter-all"
                >
                  {lt("全部")} {harnesses.length}
                </button>
                <button
                  type="button"
                  onClick={() => setHarnessFilter("ready")}
                  className={`rounded-md px-2.5 py-1 transition-colors ${
                    harnessFilter === "ready" ? "bg-background font-medium text-foreground shadow-sm" : "text-muted-foreground"
                  }`}
                  data-testid="acp-harness-filter-ready"
                >
                  {lt("已就绪")} {readyHarnesses.length}
                </button>
              </div>
            </div>
            <div className="min-h-0 flex-1 overflow-auto" data-testid="acp-harness-list">
              {managerHarnesses.length === 0 ? (
                <div className="px-4 py-10 text-center text-xs text-muted-foreground">{lt("没有匹配的 Harness。")}</div>
              ) : (
                <div className="divide-y divide-border/70">
                  {managerHarnesses.map((h) => {
                    const selected = h.id === selectedHarnessId;
                    const installing = installingHarnessId === h.id;
                    return (
                      <div
                        key={h.id}
                        className={`flex items-start gap-3 px-4 py-3 transition-colors ${selected ? "bg-primary/5" : ""}`}
                        data-testid={`acp-harness-row-${h.id}`}
                      >
                        <div
                          className={`mt-0.5 grid h-8 w-8 shrink-0 place-items-center rounded-lg border text-[11px] font-semibold ${
                            h.installed
                              ? "border-primary/30 bg-primary/10 text-primary"
                              : "border-border bg-muted/50 text-muted-foreground"
                          }`}
                        >
                          {(h.label || h.id).slice(0, 1).toUpperCase()}
                        </div>
                        <div className="min-w-0 flex-1">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <span className="text-xs font-semibold text-foreground">{h.label}</span>
                            <span className="font-mono text-[10px] text-muted-foreground">{h.id}</span>
                            {h.version ? (
                              <span className="rounded-full bg-muted px-1.5 py-0.5 text-[10px] text-muted-foreground">
                                v{h.version}
                              </span>
                            ) : null}
                            <span
                              className={`rounded-full px-1.5 py-0.5 text-[10px] ${
                                h.installed
                                  ? "bg-emerald-500/10 text-emerald-700 dark:text-emerald-400"
                                  : h.installable
                                    ? "bg-amber-500/10 text-amber-700 dark:text-amber-400"
                                    : "bg-muted text-muted-foreground"
                              }`}
                            >
                              {transportLabel(h)}
                            </span>
                            {selected ? (
                              <span className="inline-flex items-center gap-0.5 text-[10px] text-primary">
                                <Check className="h-3 w-3" aria-hidden /> {lt("当前")}
                              </span>
                            ) : null}
                          </div>
                          {h.description ? (
                            <div className="mt-1 line-clamp-2 text-[11px] leading-relaxed text-muted-foreground">
                              {h.description}
                            </div>
                          ) : null}
                          <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-[10px] text-muted-foreground">
                            <span>{h.source === "acp-registry" ? "ACP Registry" : "Curated"}</span>
                            {h.modelOptions?.length ? <span>· {h.modelOptions.length} {lt("个模型")}</span> : null}
                            {h.modelOptions?.some((opt) => /thought_level|effort/i.test(`${opt.category ?? ""} ${opt.id ?? ""}`)) ? (
                              <span>{lt("· 支持思考档位")}</span>
                            ) : null}
                            {h.repository ? (
                              <a
                                href={h.repository}
                                target="_blank"
                                rel="noreferrer"
                                className="inline-flex items-center gap-0.5 text-primary hover:underline"
                                onClick={(e) => e.stopPropagation()}
                              >
                                {lt("仓库")} <ExternalLink className="h-2.5 w-2.5" aria-hidden />
                              </a>
                            ) : null}
                            {!h.installed && h.installReason ? <span>· {h.installReason}</span> : null}
                          </div>
                        </div>
                        <div className="shrink-0 pt-0.5">
                          {h.installed ? (
                            <button
                              type="button"
                              onClick={() => {
                                handleHarnessChange(h.id);
                                setHarnessManagerOpen(false);
                              }}
                              className={`inline-flex h-8 items-center gap-1 rounded-lg px-3 text-xs font-medium transition-colors ${
                                selected
                                  ? "border border-primary/40 bg-primary/10 text-primary"
                                  : "bg-primary text-primary-foreground hover:opacity-90"
                              }`}
                              data-testid={`acp-harness-use-${h.id}`}
                            >
                              {selected ? lt("当前") : lt("使用")}
                            </button>
                          ) : h.installable ? (
                            <button
                              type="button"
                              onClick={() => void handleInstallHarness(h.id)}
                              disabled={Boolean(installingHarnessId)}
                              className="inline-flex h-8 items-center gap-1 rounded-lg border border-border px-3 text-xs font-medium text-foreground transition-colors hover:bg-muted disabled:opacity-50"
                              data-testid={`acp-harness-install-${h.id}`}
                            >
                              {installing ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Download className="h-3.5 w-3.5" />}
                              {installing ? lt("安装中") : lt("安装")}
                            </button>
                          ) : (
                            <button
                              type="button"
                              disabled
                              className="inline-flex h-8 items-center rounded-lg border border-border px-3 text-xs text-muted-foreground opacity-60"
                              title={h.installReason ?? lt("当前平台暂不可用")}
                            >
                              {lt("不可用")}
                            </button>
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
            <div className="border-t border-border py-2.5 pl-4 pr-16 text-[11px] leading-relaxed text-muted-foreground">
              {lt("目录来自官方 ACP Registry（离线时使用内置快照）。二进制 Harness 首次安装会下载对应平台构建并校验 sha256；npx / uvx 条目在首次启动时按需拉取。")}
            </div>
          </aside>
        </div>
      ) : null}

      {workspaceOpen && workspaceCwd ? (
        <div className="absolute bottom-3 right-3 top-[88px] z-30 flex shadow-2xl">
          <WorkspacePanel
            cwd={workspaceCwd}
            onClose={closeWorkspace}
            sessionId={activeId}
            refreshKey={`${activeId ?? ""}:${activeTurns.length}:${activeStreaming ? "streaming" : "idle"}`}
            onContinueOutcome={handleContinueOutcome}
            onOpenOutcomeSource={(sourceSessionId, turnId) => void handleOpenOutcomeSource(sourceSessionId, turnId)}
          />
        </div>
      ) : null}
    </div>
  );
}

function sampleHarnessLabel(session: AcpSessionSummary | null, harnesses: AcpHarnessInfo[]): string | null {
  if (!session) return null;
  return harnesses.find((h) => h.id === session.harness)?.label ?? session.harness;
}
