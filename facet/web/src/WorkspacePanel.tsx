// ── Facet workspace panel — file tree/editor, Git, command terminal ───────────
//
// Right-side drawer of #/chat, aligned with Orca's workspace surface. Every API
// call carries the active cwd; the backend resolves paths inside that root and
// streams terminal output over the same SSE framing as ACP turns.

import { type KeyboardEvent as ReactKeyboardEvent, type PointerEvent as ReactPointerEvent, Suspense, lazy, useCallback, useEffect, useRef, useState } from "react";
import {
  ArrowLeft,
  ArrowUpRight,
  Brain,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  CircleAlert,
  CircleDollarSign,
  ClipboardCheck,
  Clock3,
  Code2,
  Copy,
  Eye,
  File,
  FilePlus,
  FileText,
  Folder,
  FolderOpen,
  FolderPlus,
  Gauge,
  GitBranch,
  History,
  ImageIcon,
  LayoutDashboard,
  Loader2,
  Minus,
  Pencil,
  Play,
  Plus,
  RefreshCw,
  Save,
  Search,
  ShieldCheck,
  Sparkles,
  Terminal,
  Trash2,
  X,
  XCircle,
} from "lucide-react";
import { lt, ltFmt } from "./local-i18n";
import {
  type AcpOutcomeDisplayStatus,
  buildOutcomeContinuePrompt,
  buildOutcomesDigest,
  buildRuleReviewLedger,
  formatOutcomeCosts,
  isRuleOutcomePublished,
  outcomeDisplayStatus,
  cancelAcpExec,
  checkoutAcpGitBranch,
  commitAcpGit,
  createAcpWorkspaceEntry,
  deleteAcpWorkspaceEntry,
  getAcpGitCommit,
  getAcpGitDiff,
  getAcpGitStatus,
  getAcpWorkspaceTree,
  listAcpGitBranches,
  listAcpGitCommits,
  publishAcpRule,
  readAcpWorkspaceFile,
  renameAcpWorkspaceEntry,
  reviewAcpRuleChange,
  revokeAcpRule,
  saveAcpWorkspaceFile,
  stageAcpGitPaths,
  getAcpOutcomes,
  streamAcpExec,
  type AcpGitBranch,
  type AcpGitCommit,
  type AcpGitDiffResponse,
  type AcpGitFile,
  type AcpGitShowResponse,
  type AcpGitStatus,
  type AcpOutcome,
  type AcpOutcomeKind,
  type AcpOutcomesResponse,
  type AcpWorkspaceFileInfo,
  type AcpWorkspaceTreeEntry,
} from "./lib/acp-chat-client";
import { StreamingMarkdown } from "./StreamingMarkdown";
import { buildDiffRows } from "./ToolTrail";
import { editorLanguageForPath } from "./workspace-editor-language";
// 重依赖（prismjs / @xterm/xterm）不在 AcpChatView 的同步依赖图里：只有真的打开文件页 / 终端页才拉对应 chunk。
const WorkspaceCodeEditor = lazy(() => import("./WorkspaceCodeEditor").then((m) => ({ default: m.WorkspaceCodeEditor })));
const WorkspaceTerminal = lazy(() => import("./WorkspaceTerminal").then((m) => ({ default: m.WorkspaceTerminal })));

export interface WorkspacePanelProps {
  cwd: string;
  onClose: () => void;
  sessionId: string | null;
  refreshKey?: string | number;
  onContinueOutcome?: (prompt: string, target?: "new" | "current") => void;
  onOpenOutcomeSource?: (sessionId: string, turnId: string) => void;
}

type WorkspaceTab = "outcomes" | "files" | "git" | "terminal";
type OutcomesScope = "session" | "workspace";

const OUTCOME_KIND_ORDER: AcpOutcomeKind[] = [
  "document",
  "dashboard",
  "rule",
  "rule_change",
  "verification",
  "memory",
  "code",
  "asset",
];

const OUTCOME_DETAIL_KINDS: AcpOutcomeKind[] = ["code", "asset"];

type OutcomeViewerKind = "document" | "dashboard" | "rule" | "memory";

interface OutcomeViewerState {
  kind: OutcomeViewerKind;
  outcome: AcpOutcome;
  loading: boolean;
  loaded: boolean;
  error: string | null;
  text: string;
  mime?: string;
  language?: string;
}

interface OutcomeRunnerState {
  outcomeId: string;
  title: string;
  command: string;
  recordedEvidence: string;
  recordedOutput: string;
  recordedOutputTruncated: boolean;
  status: "running" | "done" | "failed" | "error";
  runId: string | null;
  output: string;
  exitCode: number | null;
  durationMs: number | null;
  error: string | null;
}

const OUTCOME_KIND_META: Record<
  AcpOutcomeKind,
  { label: string; icon: typeof FileText; iconWrap: string; chip: string }
> = {
  document: { label: "文档", icon: FileText, iconWrap: "bg-sky-500/10 text-sky-700", chip: "border-sky-500/25 bg-sky-500/5" },
  dashboard: {
    label: "看板",
    icon: LayoutDashboard,
    iconWrap: "bg-violet-500/10 text-violet-700",
    chip: "border-violet-500/25 bg-violet-500/5",
  },
  rule: { label: "规则", icon: ShieldCheck, iconWrap: "bg-amber-500/10 text-amber-700", chip: "border-amber-500/25 bg-amber-500/5" },
  rule_change: {
    label: "规则变更",
    icon: ShieldCheck,
    iconWrap: "bg-amber-500/10 text-amber-700",
    chip: "border-amber-500/25 bg-amber-500/5",
  },
  verification: {
    label: "验证",
    icon: ClipboardCheck,
    iconWrap: "bg-emerald-500/10 text-emerald-700",
    chip: "border-emerald-500/25 bg-emerald-500/5",
  },
  memory: { label: "记忆", icon: Brain, iconWrap: "bg-cyan-500/10 text-cyan-700", chip: "border-cyan-500/25 bg-cyan-500/5" },
  code: { label: "代码", icon: Code2, iconWrap: "bg-slate-500/10 text-slate-700", chip: "border-slate-500/25 bg-slate-500/5" },
  asset: { label: "资产", icon: ImageIcon, iconWrap: "bg-pink-500/10 text-pink-700", chip: "border-pink-500/25 bg-pink-500/5" },
};

const OUTCOME_STATUS_META: Record<AcpOutcomeDisplayStatus, { label: string; className: string }> = {
  produced: { label: "已产出", className: "bg-emerald-500/10 text-emerald-700" },
  verified: { label: "已验证", className: "bg-emerald-500/10 text-emerald-700" },
  failed: { label: "验证失败", className: "bg-destructive/10 text-destructive" },
  recorded: { label: "已记录", className: "bg-sky-500/10 text-sky-700" },
  pending_confirmation: { label: "待确认", className: "bg-amber-500/12 text-amber-700" },
  confirmed: { label: "已确认（待发布）", className: "bg-emerald-500/10 text-emerald-700" },
  rejected: { label: "已驳回", className: "bg-destructive/10 text-destructive" },
  published: { label: "已发布（生效中）", className: "bg-emerald-600/15 text-emerald-900" },
};

function formatDurationMs(value: number | null | undefined): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return lt("未记录");
  if (value < 1000) return `${Math.max(0, Math.round(value))} ms`;
  const seconds = value / 1000;
  if (seconds < 60) return ltFmt("{{0}} 秒", [seconds.toFixed(seconds < 10 ? 1 : 0)]);
  const minutes = Math.floor(seconds / 60);
  const rest = Math.round(seconds % 60);
  if (minutes < 60) return ltFmt("{{0}} 分 {{1}} 秒", [minutes, rest]);
  const hours = Math.floor(minutes / 60);
  return ltFmt("{{0}} 小时 {{1}} 分", [hours, minutes % 60]);
}

function formatTokenCount(value: number | null): string {
  if (value === null || !Number.isFinite(value)) return lt("未记录");
  if (value >= 1_000_000) return `${(value / 1_000_000).toFixed(1)}M`;
  if (value >= 10_000) return `${(value / 1000).toFixed(1)}k`;
  return value.toLocaleString("zh-CN");
}

function formatCostValue(amount: number, currency: string): string {
  const fixed = amount >= 1 ? amount.toFixed(2) : amount.toFixed(4).replace(/0+$/, "").replace(/\.$/, "");
  const symbol = currency.toUpperCase() === "USD" ? "$" : "";
  return `${symbol}${fixed}${currency.toUpperCase() === "USD" ? "" : ` ${currency.toUpperCase()}`}`;
}

const OUTCOME_LAST_SEEN_STORAGE_KEY = "facet.acpOutcomes.lastSeen.v1";

type OutcomeTodoKind = "rule_pending" | "verification_failed" | "missing_file" | "modified_file";

const OUTCOME_TODO_ORDER: OutcomeTodoKind[] = [
  "rule_pending",
  "verification_failed",
  "missing_file",
  "modified_file",
];

const OUTCOME_TODO_META: Record<
  OutcomeTodoKind,
  { label: string; className: string; activeClassName: string }
> = {
  rule_pending: {
    label: "待确认规则",
    className: "border-amber-500/35 bg-amber-500/5 text-amber-800",
    activeClassName: "border-amber-600 bg-amber-500/15 font-medium text-amber-900",
  },
  verification_failed: {
    label: "失败验证",
    className: "border-destructive/35 bg-destructive/5 text-destructive",
    activeClassName: "border-destructive bg-destructive/15 font-medium text-destructive",
  },
  missing_file: {
    label: "文件缺失",
    className: "border-orange-500/35 bg-orange-500/5 text-orange-800",
    activeClassName: "border-orange-600 bg-orange-500/15 font-medium text-orange-900",
  },
  modified_file: {
    label: "已外部修改",
    className: "border-sky-500/35 bg-sky-500/5 text-sky-800",
    activeClassName: "border-sky-600 bg-sky-500/15 font-medium text-sky-900",
  },
};

function outcomeTodoKinds(outcome: AcpOutcome): OutcomeTodoKind[] {
  const kinds: OutcomeTodoKind[] = [];
  if (
    (outcome.kind === "rule" || outcome.kind === "rule_change") &&
    outcome.status === "pending_confirmation"
  ) {
    kinds.push("rule_pending");
  }
  if (outcome.kind === "verification" && outcome.status === "failed") {
    kinds.push("verification_failed");
  }
  if (outcome.path && outcome.freshness?.state === "missing") kinds.push("missing_file");
  if (outcome.path && outcome.freshness?.state === "modified") kinds.push("modified_file");
  return kinds;
}

function readOutcomeLastSeen(): Record<string, string> {
  try {
    const raw = localStorage.getItem(OUTCOME_LAST_SEEN_STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
    const result: Record<string, string> = {};
    for (const [key, value] of Object.entries(parsed)) {
      if (typeof value === "string" && value) result[key] = value;
    }
    return result;
  } catch {
    return {};
  }
}

function saveOutcomeLastSeen(scopeKey: string, generatedAt: string) {
  if (!scopeKey || !generatedAt) return;
  try {
    const current = readOutcomeLastSeen();
    current[scopeKey] = generatedAt;
    localStorage.setItem(OUTCOME_LAST_SEEN_STORAGE_KEY, JSON.stringify(current));
  } catch {
    /* localStorage unavailable */
  }
}

async function copyTextToClipboard(text: string): Promise<boolean> {
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    /* fall back below */
  }
  try {
    const textarea = document.createElement("textarea");
    textarea.value = text;
    textarea.setAttribute("readonly", "");
    textarea.style.position = "fixed";
    textarea.style.opacity = "0";
    document.body.appendChild(textarea);
    textarea.select();
    const ok = document.execCommand("copy");
    document.body.removeChild(textarea);
    return ok;
  } catch {
    return false;
  }
}

function formatOutcomeTime(iso: string): string {
  if (!iso) return lt("未记录时间");
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return formatCommitDate(iso);
}

interface NewEntryDraft {
  kind: "file" | "dir";
  parent: string;
}

function errorText(err: unknown): string {
  if (err && typeof err === "object" && "message" in err) return String((err as { message?: unknown }).message ?? err);
  return String(err);
}

function errorCode(err: unknown): string | null {
  if (err && typeof err === "object" && "code" in err) {
    const code = (err as { code?: unknown }).code;
    return typeof code === "string" ? code : null;
  }
  return null;
}

function formatBytes(size: number): string {
  if (!Number.isFinite(size)) return "";
  if (size < 1024) return `${size} B`;
  if (size < 1024 * 1024) return `${(size / 1024).toFixed(1)} KB`;
  return `${(size / 1024 / 1024).toFixed(1)} MB`;
}

function workspaceParentPath(rel: string): string {
  const idx = rel.lastIndexOf("/");
  return idx >= 0 ? rel.slice(0, idx) : "";
}

const WORKSPACE_WIDTH_STORAGE_KEY = "facet.acpChat.workspaceWidth";
const WORKSPACE_WIDTH_MIN = 320;
const WORKSPACE_WIDTH_MAX = 720;
const WORKSPACE_WIDTH_DEFAULT = 380;

type PendingLeave =
  | { action: "back" }
  | { action: "close" }
  | { action: "open"; filePath: string; originCwd: string };

function readStoredWorkspaceWidth(): number {
  try {
    const raw = localStorage.getItem(WORKSPACE_WIDTH_STORAGE_KEY);
    const value = raw === null ? Number.NaN : Number(raw);
    if (Number.isFinite(value)) return Math.min(WORKSPACE_WIDTH_MAX, Math.max(WORKSPACE_WIDTH_MIN, Math.round(value)));
  } catch {
    /* localStorage unavailable */
  }
  return WORKSPACE_WIDTH_DEFAULT;
}

function clampWorkspaceWidth(value: number): number {
  return Math.min(WORKSPACE_WIDTH_MAX, Math.max(WORKSPACE_WIDTH_MIN, Math.round(value)));
}

function formatCommitDate(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

function formatCommitRefs(refs: string): string[] {
  return String(refs ?? "")
    .split(",")
    .map((part) => part.trim())
    .filter(Boolean)
    .slice(0, 4);
}

const GIT_STATUS_LABEL: Record<string, string> = {
  M: "M",
  A: "A",
  D: "D",
  R: "R",
  C: "C",
  U: "U",
  "??": "?",
  "!!": "!",
};

function gitFileBadge(file: AcpGitFile): string {
  const code = file.index.trim() || file.worktree.trim() || "?";
  return GIT_STATUS_LABEL[code] ?? code;
}

function gitFileColor(file: AcpGitFile): string {
  const code = gitFileBadge(file);
  if (code === "M") return "text-amber-600";
  if (code === "A" || code === "?") return "text-emerald-600";
  if (code === "D") return "text-destructive";
  if (code === "R" || code === "C") return "text-sky-600";
  if (code === "U") return "text-destructive";
  return "text-muted-foreground";
}

function DiffLines({ text }: { text: string }) {
  const rows: Array<{ id: number; line: string }> = [];
  let offset = 0;
  for (const line of text.split("\n")) {
    rows.push({ id: offset, line });
    offset += line.length + 1;
  }
  return (
    <pre className="overflow-auto whitespace-pre-wrap break-words rounded-md border border-border/70 bg-background/80 p-2 font-mono text-[11px] leading-relaxed">
      {rows.map((row) => {
        const isAdd = row.line.startsWith("+") && !row.line.startsWith("+++");
        const isDel = row.line.startsWith("-") && !row.line.startsWith("---");
        const isMeta = row.line.startsWith("@@") || row.line.startsWith("diff --git");
        return (
          <div
            key={row.id}
            className={
              isAdd
                ? "bg-emerald-500/10 text-emerald-700"
                : isDel
                  ? "bg-destructive/10 text-destructive"
                  : isMeta
                    ? "text-primary/80"
                    : "text-muted-foreground"
            }
          >
            {row.line || " "}
          </div>
        );
      })}
    </pre>
  );
}

export function WorkspacePanel({
  cwd,
  onClose,
  sessionId,
  refreshKey,
  onContinueOutcome,
  onOpenOutcomeSource,
}: WorkspacePanelProps) {
  const [tab, setTab] = useState<WorkspaceTab>("outcomes");
  const [notice, setNotice] = useState<string | null>(null);
  const [panelWidth, setPanelWidth] = useState(readStoredWorkspaceWidth);

  // ── Outcomes state ──────────────────────────────────────────────────────
  const [outcomeScope, setOutcomeScope] = useState<OutcomesScope>(() => (sessionId ? "session" : "workspace"));
  const [outcomesData, setOutcomesData] = useState<AcpOutcomesResponse | null>(null);
  const [outcomesLoading, setOutcomesLoading] = useState(false);
  const [outcomesError, setOutcomesError] = useState<string | null>(null);
  const [outcomesRefreshTick, setOutcomesRefreshTick] = useState(0);
  const [outcomeExpanded, setOutcomeExpanded] = useState<Set<string>>(() => new Set());
  const [outcomeKindFilter, setOutcomeKindFilter] = useState<AcpOutcomeKind | "all">("all");
  const [outcomeSearch, setOutcomeSearch] = useState("");
  const [digestState, setDigestState] = useState<"idle" | "copied" | "failed">("idle");
  const digestTimerRef = useRef<number | null>(null);
  const [outcomeTodoFilter, setOutcomeTodoFilter] = useState<OutcomeTodoKind | "all">("all");
  const [outcomeBaseline, setOutcomeBaseline] = useState<string | null>(null);
  const outcomeBaselineRef = useRef<{ key: string; baseline: string | null }>({ key: "", baseline: null });
  const [outcomeReviewNote, setOutcomeReviewNote] = useState("");
  const [ruleLedgerState, setRuleLedgerState] = useState<"idle" | "copied" | "failed">("idle");
  const ruleLedgerTimerRef = useRef<number | null>(null);
  const [detailsExpanded, setDetailsExpanded] = useState(false);
  const [outcomeViewer, setOutcomeViewer] = useState<OutcomeViewerState | null>(null);
  const [outcomeRunner, setOutcomeRunner] = useState<OutcomeRunnerState | null>(null);
  const [ruleReviewBusy, setRuleReviewBusy] = useState<string | null>(null);
  const [ruleReviewError, setRuleReviewError] = useState<string | null>(null);
  const [rulePublishBusy, setRulePublishBusy] = useState<string | null>(null);
  const [rulePublishError, setRulePublishError] = useState<string | null>(null);
  const [rulePublishErrorTarget, setRulePublishErrorTarget] = useState<string | null>(null);

  // ── Files state ─────────────────────────────────────────────────────────
  const [rootEntries, setRootEntries] = useState<AcpWorkspaceTreeEntry[]>([]);
  const [children, setChildren] = useState<Record<string, AcpWorkspaceTreeEntry[]>>({});
  const [expanded, setExpanded] = useState<Set<string>>(() => new Set());
  const [treeLoading, setTreeLoading] = useState(false);
  const [treeError, setTreeError] = useState<string | null>(null);
  const [selectedDir, setSelectedDir] = useState("");
  const [newEntry, setNewEntry] = useState<NewEntryDraft | null>(null);
  const [newEntryName, setNewEntryName] = useState("");
  const [entryBusy, setEntryBusy] = useState(false);
  const [renamingPath, setRenamingPath] = useState<string | null>(null);
  const [renameValue, setRenameValue] = useState("");
  const [deletingPath, setDeletingPath] = useState<string | null>(null);
  const [openFile, setOpenFile] = useState<AcpWorkspaceFileInfo | null>(null);
  const [fileCwd, setFileCwd] = useState(cwd);
  const [editorText, setEditorText] = useState("");
  const [fileLoading, setFileLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [fileConflict, setFileConflict] = useState(false);
  const [pendingLeave, setPendingLeave] = useState<PendingLeave | null>(null);

  // ── Git state ───────────────────────────────────────────────────────────
  const [git, setGit] = useState<AcpGitStatus | null>(null);
  const [gitLoading, setGitLoading] = useState(false);
  const [gitBusy, setGitBusy] = useState<string | null>(null);
  const [gitDiff, setGitDiff] = useState<{ path: string; data: AcpGitDiffResponse } | null>(null);
  const [diffLoading, setDiffLoading] = useState<string | null>(null);
  const [commitMessage, setCommitMessage] = useState("");
  const [branchMenuOpen, setBranchMenuOpen] = useState(false);
  const [branches, setBranches] = useState<AcpGitBranch[]>([]);
  const [branchesLoading, setBranchesLoading] = useState(false);
  const [newBranchName, setNewBranchName] = useState("");
  const [branchBusy, setBranchBusy] = useState(false);
  const [gitView, setGitView] = useState<"changes" | "history">("changes");
  const [commits, setCommits] = useState<AcpGitCommit[]>([]);
  const [commitsLoading, setCommitsLoading] = useState(false);
  const [commitError, setCommitError] = useState<string | null>(null);
  const [selectedCommitHash, setSelectedCommitHash] = useState<string | null>(null);
  const [commitDetail, setCommitDetail] = useState<AcpGitShowResponse | null>(null);
  const [commitDetailLoading, setCommitDetailLoading] = useState(false);

  // ── Terminal state ──────────────────────────────────────────────────────
  const [terminalVisited, setTerminalVisited] = useState(false);

  // ── Load file tree for the current cwd ──────────────────────────────────
  const currentCwdRef = useRef(cwd);
  currentCwdRef.current = cwd;
  const openFileRef = useRef<AcpWorkspaceFileInfo | null>(null);
  openFileRef.current = openFile;
  const editorTextRef = useRef("");
  editorTextRef.current = editorText;
  const resizeCleanupRef = useRef<(() => void) | null>(null);
  const viewerRequestRef = useRef(0);
  const verificationAbortRef = useRef<AbortController | null>(null);
  const verificationRunIdRef = useRef<string | null>(null);
  const stopVerificationRun = useCallback(() => {
    verificationAbortRef.current?.abort();
    verificationAbortRef.current = null;
    const runId = verificationRunIdRef.current;
    verificationRunIdRef.current = null;
    if (runId) void cancelAcpExec(runId).catch(() => {});
  }, []);
  useEffect(() => () => stopVerificationRun(), [stopVerificationRun]);

  useEffect(() => {
    try {
      localStorage.setItem(WORKSPACE_WIDTH_STORAGE_KEY, String(panelWidth));
    } catch {
      /* localStorage unavailable */
    }
  }, [panelWidth]);

  useEffect(() => {
    return () => {
      resizeCleanupRef.current?.();
      resizeCleanupRef.current = null;
      if (digestTimerRef.current !== null) window.clearTimeout(digestTimerRef.current);
      if (ruleLedgerTimerRef.current !== null) window.clearTimeout(ruleLedgerTimerRef.current);
    };
  }, []);
  const loadTree = useCallback(
    async (dirPath: string) => {
      if (!cwd.trim()) return;
      const originCwd = cwd;
      if (!dirPath) setTreeLoading(true);
      try {
        const result = await getAcpWorkspaceTree(originCwd, dirPath);
        if (currentCwdRef.current !== originCwd) return;
        if (dirPath === "") {
          setRootEntries(result.entries);
          setTreeError(null);
        } else {
          setChildren((prev) => ({ ...prev, [dirPath]: result.entries }));
        }
      } catch (err) {
        if (currentCwdRef.current !== originCwd) return;
        if (dirPath === "") setTreeError(errorText(err));
        else setNotice(errorText(err));
      } finally {
        if (!dirPath && currentCwdRef.current === originCwd) setTreeLoading(false);
      }
    },
    [cwd],
  );

  const refreshTreeDirs = useCallback(
    async (dirs: string[]) => {
      const unique = [...new Set(dirs)];
      await Promise.all(unique.map((dir) => loadTree(dir)));
    },
    [loadTree],
  );

  // Reset everything when the workspace directory changes.
  useEffect(() => {
    setOpenFile(null);
    setRootEntries([]);
    setTreeError(null);
    setFileCwd(cwd);
    setEditorText("");
    setFileConflict(false);
    setChildren({});
    setExpanded(new Set());
    setSelectedDir("");
    setNewEntry(null);
    setNewEntryName("");
    setRenamingPath(null);
    setRenameValue("");
    setDeletingPath(null);
    setGit(null);
    setGitDiff(null);
    setDiffLoading(null);
    setCommitMessage("");
    setPendingLeave(null);
    setBranchMenuOpen(false);
    setBranches([]);
    setBranchesLoading(false);
    setNewBranchName("");
    setBranchBusy(false);
    setGitView("changes");
    setCommits([]);
    setCommitsLoading(false);
    setCommitError(null);
    setSelectedCommitHash(null);
    setCommitDetail(null);
    setCommitDetailLoading(false);
    setTerminalVisited(false);
    setNotice(null);
    setOutcomesData(null);
    setOutcomesError(null);
    setOutcomesLoading(false);
    setOutcomeExpanded(new Set());
    setOutcomeKindFilter("all");
    setOutcomeSearch("");
    setOutcomeTodoFilter("all");
    setOutcomeBaseline(null);
    outcomeBaselineRef.current = { key: "", baseline: null };
    setOutcomeReviewNote("");
    setDigestState("idle");
    setRuleLedgerState("idle");
    setDetailsExpanded(false);
    setOutcomeViewer(null);
    setOutcomeRunner(null);
    setRuleReviewError(null);
    setRulePublishError(null);
    setRulePublishErrorTarget(null);
    setRulePublishBusy(null);
    viewerRequestRef.current += 1;
    stopVerificationRun();
    void loadTree("");
  }, [cwd, loadTree, stopVerificationRun]);

  // Switching sessions defaults back to "this conversation"; the user can
  // still opt into the continuous workspace scope afterwards.
  useEffect(() => {
    setOutcomeScope(sessionId ? "session" : "workspace");
    setOutcomesData(null);
    setOutcomesError(null);
    setOutcomeExpanded(new Set());
    setOutcomeKindFilter("all");
    setOutcomeSearch("");
    setOutcomeTodoFilter("all");
    setOutcomeBaseline(null);
    outcomeBaselineRef.current = { key: "", baseline: null };
    setOutcomeReviewNote("");
    setDigestState("idle");
    setRuleLedgerState("idle");
    setDetailsExpanded(false);
    setOutcomeViewer(null);
    setOutcomeRunner(null);
    setRuleReviewError(null);
    setRulePublishError(null);
    setRulePublishErrorTarget(null);
    setRulePublishBusy(null);
    viewerRequestRef.current += 1;
    stopVerificationRun();
  }, [sessionId, stopVerificationRun]);

  const outcomesRequestKey = `${cwd}\u0000${sessionId ?? ""}\u0000${outcomeScope}\u0000${refreshKey ?? ""}\u0000${outcomesRefreshTick}`;
  useEffect(() => {
    if (tab !== "outcomes" || !cwd.trim()) return;
    const alive = { current: true };
    const controller = new AbortController();
    setOutcomesLoading(true);
    setOutcomesError(null);
    const request = outcomeScope === "session" && sessionId ? { sessionId } : { cwd };
    void outcomesRequestKey;
    getAcpOutcomes(request, controller.signal)
      .then((data) => {
        if (!alive.current) return;
        const scopeKey = outcomeScope === "session" && sessionId ? `session:${sessionId}` : `workspace:${cwd}`;
        if (outcomeBaselineRef.current.key !== scopeKey) {
          const stored = readOutcomeLastSeen();
          const baseline = typeof stored[scopeKey] === "string" ? stored[scopeKey] : null;
          outcomeBaselineRef.current = { key: scopeKey, baseline };
          setOutcomeBaseline(baseline);
        }
        saveOutcomeLastSeen(scopeKey, data.generatedAt);
        setOutcomesData(data);
      })
      .catch((err) => {
        if (!alive.current || controller.signal.aborted) return;
        setOutcomesError(errorText(err));
      })
      .finally(() => {
        if (alive.current) setOutcomesLoading(false);
      });
    return () => {
      alive.current = false;
      controller.abort();
    };
  }, [tab, cwd, sessionId, outcomeScope, outcomesRequestKey]);

  useEffect(() => {
    if (tab === "terminal") setTerminalVisited(true);
  }, [tab]);

  // ── Tree interactions ───────────────────────────────────────────────────
  const handleToggleDir = (dirPath: string) => {
    setExpanded((prev) => {
      const next = new Set(prev);
      if (next.has(dirPath)) {
        next.delete(dirPath);
      } else {
        next.add(dirPath);
        if (!children[dirPath]) void loadTree(dirPath);
      }
      return next;
    });
  };

  const isEditorDirty = () => {
    const current = openFileRef.current;
    return current?.kind === "text" && editorTextRef.current !== (current.text ?? "");
  };

  const handleOpenFile = async (filePath: string, originCwd = cwd, force = false) => {
    if (!force && isEditorDirty() && openFileRef.current?.path !== filePath) {
      setPendingLeave({ action: "open", filePath, originCwd });
      return;
    }
    setFileLoading(true);
    setNotice(null);
    setFileConflict(false);
    try {
      const info = await readAcpWorkspaceFile(originCwd, filePath);
      setOpenFile(info);
      setFileCwd(originCwd);
      setEditorText(info.kind === "text" ? (info.text ?? "") : "");
      if (originCwd === cwd) setSelectedDir(workspaceParentPath(filePath));
    } catch (err) {
      setNotice(errorText(err));
    } finally {
      setFileLoading(false);
    }
  };

  const leaveEditor = () => {
    setOpenFile(null);
    setNotice(null);
    setFileConflict(false);
  };

  const handleEditorBack = () => {
    if (isEditorDirty()) {
      setPendingLeave({ action: "back" });
      return;
    }
    leaveEditor();
  };

  const handleRequestClose = () => {
    if (isEditorDirty()) {
      setPendingLeave({ action: "close" });
      return;
    }
    onClose();
  };

  const cancelPendingLeave = () => {
    setPendingLeave(null);
    requestAnimationFrame(() => {
      document.querySelector<HTMLTextAreaElement>('[data-testid="acp-file-editor"]')?.focus();
    });
  };

  const confirmPendingLeave = () => {
    const pending = pendingLeave;
    setPendingLeave(null);
    if (!pending) return;
    if (pending.action === "open") {
      void handleOpenFile(pending.filePath, pending.originCwd, true);
      return;
    }
    leaveEditor();
    if (pending.action === "close") onClose();
  };

  const handleReloadFile = async () => {
    if (!openFile) return;
    await handleOpenFile(openFile.path, fileCwd, true);
  };

  const handleSaveFile = async () => {
    if (!openFile || openFile.kind !== "text" || saving) return;
    if (editorText === (openFile.text ?? "")) return;
    setSaving(true);
    setNotice(null);
    try {
      const saved = await saveAcpWorkspaceFile(fileCwd, openFile.path, editorText, openFile.mtimeMs);
      setOpenFile({ ...openFile, text: editorText, size: saved.size, mtimeMs: saved.mtimeMs });
      setFileConflict(false);
    } catch (err) {
      if (errorCode(err) === "FILE_CHANGED") setFileConflict(true);
      setNotice(errorText(err));
    } finally {
      setSaving(false);
    }
  };

  // ── File tree mutations: create file/dir, rename, delete ─────────────────
  const handleStartCreate = (kind: "file" | "dir") => {
    setNewEntry({ kind, parent: selectedDir });
    setNewEntryName("");
    setRenamingPath(null);
    setDeletingPath(null);
    setNotice(null);
  };

  const handleSubmitCreate = async () => {
    if (!newEntry || entryBusy) return;
    const draft = newEntry;
    const name = newEntryName.trim().replace(/^\/+|\/+$/g, "");
    if (!name) {
      setNotice(lt("请输入文件或目录名称"));
      return;
    }
    if (name.split("/").some((segment) => !segment || segment === "." || segment === "..")) {
      setNotice(lt("名称无效"));
      return;
    }
    const rel = draft.parent ? `${draft.parent}/${name}` : name;
    setEntryBusy(true);
    setNotice(null);
    try {
      const created = await createAcpWorkspaceEntry(cwd, rel, draft.kind);
      const createdPath = created.path || rel;
      setNewEntry(null);
      setNewEntryName("");
      const refreshDirs = draft.parent ? ["", draft.parent] : [""];
      await refreshTreeDirs(refreshDirs);
      if (draft.kind === "dir") {
        setSelectedDir(createdPath);
        setExpanded((prev) => new Set(prev).add(createdPath));
        void loadTree(createdPath);
      } else {
        setSelectedDir(draft.parent);
        await handleOpenFile(createdPath);
      }
    } catch (err) {
      setNotice(errorText(err));
    } finally {
      setEntryBusy(false);
    }
  };

  const handleBeginRename = (entry: AcpWorkspaceTreeEntry) => {
    setRenamingPath(entry.path);
    setRenameValue(entry.name);
    setDeletingPath(null);
    setNewEntry(null);
    setNotice(null);
  };

  const handleSubmitRename = async (entry: AcpWorkspaceTreeEntry) => {
    if (entryBusy) return;
    const value = renameValue.trim();
    if (!value) {
      setNotice(lt("请输入新名称"));
      return;
    }
    if (value === "." || value === ".." || value.includes("/")) {
      setNotice(lt("名称不能包含 /"));
      return;
    }
    if (value === entry.name) {
      setRenamingPath(null);
      return;
    }
    const parent = workspaceParentPath(entry.path);
    const target = parent ? `${parent}/${value}` : value;
    setEntryBusy(true);
    setNotice(null);
    try {
      const renamed = await renameAcpWorkspaceEntry(cwd, entry.path, target);
      const newPath = renamed.to || target;
      setRenamingPath(null);
      setRenameValue("");
      const prefix = `${entry.path}/`;
      if (entry.kind === "dir") {
        setExpanded((prev) => new Set([...prev].filter((p) => p !== entry.path && !p.startsWith(prefix))));
        setChildren((prev) =>
          Object.fromEntries(Object.entries(prev).filter(([key]) => key !== entry.path && !key.startsWith(prefix))),
        );
        if (selectedDir === entry.path || selectedDir.startsWith(prefix)) {
          setSelectedDir(`${newPath}${selectedDir.slice(entry.path.length)}`);
        }
      } else if (selectedDir === entry.path) {
        setSelectedDir(parent);
      }
      if (openFile && (openFile.path === entry.path || openFile.path.startsWith(prefix))) {
        if (entry.kind === "file") {
          await handleOpenFile(newPath, fileCwd);
        } else {
          setOpenFile(null);
        }
      }
      await refreshTreeDirs(["", parent]);
    } catch (err) {
      setNotice(errorText(err));
    } finally {
      setEntryBusy(false);
    }
  };

  const handleDeleteEntry = async (entry: AcpWorkspaceTreeEntry) => {
    if (entryBusy) return;
    setEntryBusy(true);
    setNotice(null);
    try {
      await deleteAcpWorkspaceEntry(cwd, entry.path);
      const prefix = `${entry.path}/`;
      setDeletingPath(null);
      setExpanded((prev) => new Set([...prev].filter((p) => p !== entry.path && !p.startsWith(prefix))));
      setChildren((prev) =>
        Object.fromEntries(Object.entries(prev).filter(([key]) => key !== entry.path && !key.startsWith(prefix))),
      );
      if (openFile && (openFile.path === entry.path || openFile.path.startsWith(prefix))) setOpenFile(null);
      const parent = workspaceParentPath(entry.path);
      if (selectedDir === entry.path || selectedDir.startsWith(prefix)) setSelectedDir(parent);
      await refreshTreeDirs(["", parent]);
    } catch (err) {
      setNotice(errorText(err));
    } finally {
      setEntryBusy(false);
    }
  };

  // ── Git interactions ────────────────────────────────────────────────────
  const loadBranches = useCallback(async () => {
    if (!cwd.trim()) return;
    setBranchesLoading(true);
    try {
      const result = await listAcpGitBranches(cwd);
      setBranches(Array.isArray(result.branches) ? result.branches : []);
    } catch (err) {
      setNotice(errorText(err));
    } finally {
      setBranchesLoading(false);
    }
  }, [cwd]);

  const loadGit = useCallback(async () => {
    if (!cwd.trim()) return;
    setGitLoading(true);
    try {
      const status = await getAcpGitStatus(cwd);
      setGit(status);
      if (status.isRepo) void loadBranches();
    } catch (err) {
      setNotice(errorText(err));
    } finally {
      setGitLoading(false);
    }
  }, [cwd, loadBranches]);

  useEffect(() => {
    if (tab === "git" && !git && !gitLoading) void loadGit();
  }, [tab, git, gitLoading, loadGit]);

  const loadCommits = useCallback(async () => {
    if (!cwd.trim()) return;
    const originCwd = cwd;
    setCommitsLoading(true);
    setCommitError(null);
    try {
      const result = await listAcpGitCommits(originCwd, 30);
      if (currentCwdRef.current !== originCwd) return;
      setCommits(Array.isArray(result.commits) ? result.commits : []);
    } catch (err) {
      if (currentCwdRef.current !== originCwd) return;
      setCommitError(errorText(err));
    } finally {
      if (currentCwdRef.current === originCwd) setCommitsLoading(false);
    }
  }, [cwd]);

  useEffect(() => {
    if (tab === "git" && gitView === "history" && git?.isRepo) void loadCommits();
  }, [tab, gitView, git?.isRepo, loadCommits]);

  const handleOpenCommit = async (hash: string) => {
    if (selectedCommitHash === hash) {
      setSelectedCommitHash(null);
      setCommitDetail(null);
      return;
    }
    setSelectedCommitHash(hash);
    setCommitDetail(null);
    setCommitDetailLoading(true);
    setCommitError(null);
    const originCwd = cwd;
    try {
      const detail = await getAcpGitCommit(originCwd, hash);
      if (currentCwdRef.current !== originCwd) return;
      setCommitDetail(detail);
    } catch (err) {
      if (currentCwdRef.current !== originCwd) return;
      setCommitError(errorText(err));
    } finally {
      if (currentCwdRef.current === originCwd) setCommitDetailLoading(false);
    }
  };

  const handleRefreshGit = () => {
    void loadGit();
    if (gitView === "history") void loadCommits();
  };

  const handleResizePointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.button !== 0) return;
    event.preventDefault();
    resizeCleanupRef.current?.();
    const startX = event.clientX;
    const startWidth = panelWidth;
    const onMove = (ev: PointerEvent) => {
      setPanelWidth(clampWorkspaceWidth(startWidth + startX - ev.clientX));
    };
    const cleanup = () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", cleanup);
      window.removeEventListener("pointercancel", cleanup);
      document.body.style.cursor = "";
      document.body.style.userSelect = "";
      if (resizeCleanupRef.current === cleanup) resizeCleanupRef.current = null;
    };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", cleanup);
    window.addEventListener("pointercancel", cleanup);
    document.body.style.cursor = "col-resize";
    document.body.style.userSelect = "none";
    resizeCleanupRef.current = cleanup;
  };

  const handleResizeKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (event.key === "ArrowLeft") {
      event.preventDefault();
      setPanelWidth((width) => clampWorkspaceWidth(width + 16));
    } else if (event.key === "ArrowRight") {
      event.preventDefault();
      setPanelWidth((width) => clampWorkspaceWidth(width - 16));
    } else if (event.key === "Home") {
      event.preventDefault();
      setPanelWidth(WORKSPACE_WIDTH_DEFAULT);
    }
  };

  const handleOpenGitDiff = async (file: AcpGitFile) => {
    if (gitDiff?.path === file.path) {
      setGitDiff(null);
      return;
    }
    setDiffLoading(file.path);
    setNotice(null);
    try {
      const data = await getAcpGitDiff(cwd, file.path);
      setGitDiff({ path: file.path, data });
    } catch (err) {
      setNotice(errorText(err));
    } finally {
      setDiffLoading(null);
    }
  };

  const handleStage = async (file: AcpGitFile, action: "stage" | "unstage") => {
    setGitBusy(file.path);
    setNotice(null);
    try {
      const result = await stageAcpGitPaths(cwd, [file.path], action);
      setGit(result.status);
      if (gitDiff?.path === file.path) {
        try {
          const refreshed = await getAcpGitDiff(cwd, file.path);
          setGitDiff({ path: file.path, data: refreshed });
        } catch {
          setGitDiff(null);
        }
      }
    } catch (err) {
      setNotice(errorText(err));
    } finally {
      setGitBusy(null);
    }
  };

  const handleStageAll = async () => {
    const files = git?.files ?? [];
    if (files.length === 0) return;
    setGitBusy("__all__");
    setNotice(null);
    try {
      const result = await stageAcpGitPaths(
        cwd,
        files.map((file) => file.path),
        "stage",
      );
      setGit(result.status);
      setGitDiff(null);
    } catch (err) {
      setNotice(errorText(err));
    } finally {
      setGitBusy(null);
    }
  };

  const handleCommit = async () => {
    const message = commitMessage.trim();
    if (!message) {
      setNotice(lt("请填写提交信息"));
      return;
    }
    setGitBusy("__commit__");
    setNotice(null);
    try {
      const result = await commitAcpGit(cwd, message);
      setGit(result.status);
      setCommitMessage("");
      setGitDiff(null);
      void loadBranches();
      void loadCommits();
      setSelectedCommitHash(null);
      setCommitDetail(null);
      setNotice(ltFmt("已提交 {{0}} · {{1}}", [result.commit.hash, result.commit.subject]));
    } catch (err) {
      setNotice(errorText(err));
    } finally {
      setGitBusy(null);
    }
  };

  const handleToggleBranchMenu = async () => {
    const next = !branchMenuOpen;
    setBranchMenuOpen(next);
    if (next && branches.length === 0) void loadBranches();
  };

  const handleCheckoutBranch = async (branch: string, create = false) => {
    if (!branch.trim() || branchBusy) return;
    if (isEditorDirty()) {
      setNotice(lt("当前文件有未保存修改，请先保存或返回放弃后再切换分支"));
      return;
    }
    setBranchBusy(true);
    setNotice(null);
    try {
      const result = await checkoutAcpGitBranch(cwd, branch.trim(), create);
      setGit(result.status);
      setBranchMenuOpen(false);
      setNewBranchName("");
      setGitDiff(null);
      setCommitMessage("");
      setOpenFile(null);
      setSelectedDir("");
      setChildren({});
      setExpanded(new Set());
      void loadTree("");
      void loadBranches();
      void loadCommits();
      setSelectedCommitHash(null);
      setCommitDetail(null);
      setNotice(create ? ltFmt("已创建并切换到分支 {{0}}", [result.branch]) : ltFmt("已切换到分支 {{0}}", [result.branch]));
    } catch (err) {
      setNotice(errorText(err));
    } finally {
      setBranchBusy(false);
    }
  };

  const renderTreeEntries = (entries: AcpWorkspaceTreeEntry[], depth: number) =>
    entries.map((entry) => {
      const isDir = entry.kind === "dir";
      const isExpanded = expanded.has(entry.path);
      const rowPadding = { paddingLeft: `${6 + depth * 12}px` };
      const icon = isDir ? (
        isExpanded ? (
          <FolderOpen className="h-3.5 w-3.5 shrink-0 text-amber-600" aria-hidden />
        ) : (
          <Folder className="h-3.5 w-3.5 shrink-0 text-amber-600" aria-hidden />
        )
      ) : (
        <FileText className="h-3.5 w-3.5 shrink-0 text-muted-foreground" aria-hidden />
      );
      return (
        <div key={entry.path} data-testid="acp-workspace-tree-node" data-path={entry.path}>
          {renamingPath === entry.path ? (
            <div className="flex items-center gap-1 rounded bg-muted/50 py-0.5 pr-1" style={rowPadding}>
              {icon}
              <input
                autoFocus
                value={renameValue}
                onChange={(e) => setRenameValue(e.target.value)}
                onFocus={(e) => e.currentTarget.select()}
                onKeyDown={(e) => {
                  if (e.key === "Enter") {
                    e.preventDefault();
                    void handleSubmitRename(entry);
                  } else if (e.key === "Escape") {
                    e.preventDefault();
                    setRenamingPath(null);
                    setRenameValue("");
                  }
                }}
                disabled={entryBusy}
                className="min-w-0 flex-1 rounded border border-border bg-background px-1 py-0.5 text-xs text-foreground outline-none focus:ring-1 focus:ring-ring"
                data-testid="acp-entry-rename-input"
                aria-label={ltFmt("重命名 {{0}}", [entry.path])}
              />
              <button
                type="button"
                onClick={() => void handleSubmitRename(entry)}
                disabled={entryBusy}
                className="rounded p-0.5 text-emerald-600 hover:bg-background disabled:opacity-40"
                title={lt("确认重命名")}
                aria-label={lt("确认重命名")}
                data-testid="acp-entry-rename-confirm"
              >
                {entryBusy ? <Loader2 className="h-3 w-3 animate-spin" /> : <Check className="h-3 w-3" />}
              </button>
              <button
                type="button"
                onClick={() => {
                  setRenamingPath(null);
                  setRenameValue("");
                }}
                disabled={entryBusy}
                className="rounded p-0.5 text-muted-foreground hover:bg-background hover:text-foreground disabled:opacity-40"
                title={lt("取消重命名")}
                aria-label={lt("取消重命名")}
                data-testid="acp-entry-rename-cancel"
              >
                <X className="h-3 w-3" />
              </button>
            </div>
          ) : deletingPath === entry.path ? (
            <div
              className="flex items-center justify-between gap-1 rounded bg-destructive/10 py-0.5 pr-1 text-[11px]"
              style={rowPadding}
              data-testid="acp-entry-delete-confirm"
            >
              <span className="min-w-0 truncate text-destructive" title={entry.path}>
                {lt("删除")} {entry.name}{lt("？")}{isDir ? lt("（含目录内容）") : ""}
              </span>
              <span className="flex shrink-0 items-center gap-1">
                <button
                  type="button"
                  onClick={() => void handleDeleteEntry(entry)}
                  disabled={entryBusy}
                  className="rounded bg-destructive px-1.5 py-0.5 text-[10px] font-medium text-destructive-foreground hover:opacity-90 disabled:opacity-40"
                  data-testid="acp-entry-delete-confirm-btn"
                >
                  {entryBusy ? <Loader2 className="h-3 w-3 animate-spin" /> : lt("删除")}
                </button>
                <button
                  type="button"
                  onClick={() => setDeletingPath(null)}
                  disabled={entryBusy}
                  className="rounded border border-border px-1.5 py-0.5 text-[10px] text-muted-foreground hover:bg-background disabled:opacity-40"
                  data-testid="acp-entry-delete-cancel"
                >
                  {lt("取消")}
                </button>
              </span>
            </div>
          ) : (
            <div
              className={`group flex items-center rounded transition-colors hover:bg-muted ${
                isDir && selectedDir === entry.path ? "bg-muted/70" : ""
              }`}
            >
              <button
                type="button"
                onClick={() => {
                  if (isDir) {
                    setSelectedDir(entry.path);
                    handleToggleDir(entry.path);
                  } else {
                    void handleOpenFile(entry.path);
                  }
                }}
                className="flex min-w-0 flex-1 items-center gap-1 px-1 py-0.5 text-left text-xs text-foreground"
                style={rowPadding}
                data-testid="acp-workspace-entry"
                data-path={entry.path}
                data-kind={entry.kind}
                data-expanded={isDir ? (isExpanded ? "true" : "false") : undefined}
                title={entry.path}
              >
                {isDir ? (
                  isExpanded ? (
                    <ChevronDown className="h-3 w-3 shrink-0 text-muted-foreground" aria-hidden />
                  ) : (
                    <ChevronRight className="h-3 w-3 shrink-0 text-muted-foreground" aria-hidden />
                  )
                ) : (
                  <span className="h-3 w-3 shrink-0" aria-hidden />
                )}
                {icon}
                <span className="min-w-0 flex-1 truncate">{entry.name}</span>
                {!isDir && entry.size !== null ? (
                  <span className="shrink-0 text-[10px] text-muted-foreground">{formatBytes(entry.size)}</span>
                ) : null}
              </button>
              <span className="flex shrink-0 items-center gap-0.5 pr-1 opacity-40 transition-opacity group-focus-within:opacity-100 group-hover:opacity-100">
                <button
                  type="button"
                  onClick={() => handleBeginRename(entry)}
                  className="rounded p-0.5 text-muted-foreground hover:bg-background hover:text-foreground"
                  title={lt("重命名")}
                  aria-label={ltFmt("重命名 {{0}}", [entry.path])}
                  data-testid="acp-entry-rename"
                >
                  <Pencil className="h-3 w-3" />
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setDeletingPath(entry.path);
                    setRenamingPath(null);
                    setNewEntry(null);
                    setNotice(null);
                  }}
                  className="rounded p-0.5 text-muted-foreground hover:bg-background hover:text-destructive"
                  title={lt("删除")}
                  aria-label={ltFmt("删除 {{0}}", [entry.path])}
                  data-testid="acp-entry-delete"
                >
                  <Trash2 className="h-3 w-3" />
                </button>
              </span>
            </div>
          )}
          {isDir && isExpanded ? (
            <div>
              {children[entry.path] ? (
                renderTreeEntries(children[entry.path], depth + 1)
              ) : (
                <div
                  className="flex items-center gap-1 px-2 py-0.5 text-[11px] text-muted-foreground"
                  style={{ paddingLeft: `${20 + depth * 12}px` }}
                >
                  <Loader2 className="h-3 w-3 animate-spin" /> {lt("加载中…")}
                </div>
              )}
            </div>
          ) : null}
        </div>
      );
    });

  const renderFilesTab = () => {
    if (fileLoading) {
      return (
        <div className="flex h-full items-center justify-center gap-2 text-xs text-muted-foreground">
          <Loader2 className="h-3.5 w-3.5 animate-spin" /> {lt("正在读取文件…")}
        </div>
      );
    }
    if (openFile) {
      const isText = openFile.kind === "text";
      const dirty = isText && editorText !== (openFile.text ?? "");
      return (
        <div className="flex h-full min-h-0 flex-col" data-testid="acp-file-view">
          <div className="flex items-center gap-1.5 border-b border-border px-2 py-1.5">
            <button
              type="button"
              onClick={handleEditorBack}
              className="rounded p-1 text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
              title={lt("返回文件树")}
              aria-label={lt("返回文件树")}
              data-testid="acp-file-back"
            >
              <ArrowLeft className="h-3.5 w-3.5" />
            </button>
            <div className="min-w-0 flex-1">
              <div className="truncate text-xs font-medium" title={openFile.path} data-testid="acp-file-name">
                {openFile.name}
              </div>
              <div className="truncate font-mono text-[10px] text-muted-foreground" title={openFile.path}>
                {openFile.path} · {formatBytes(openFile.size)}
                {openFile.language ? ` · ${openFile.language}` : ""}
              </div>
            </div>
            {dirty ? (
              <span
                className="shrink-0 rounded bg-amber-500/15 px-1.5 py-0.5 text-[10px] font-medium text-amber-700"
                title={lt("未保存")}
                data-testid="acp-file-dirty"
              >
                {lt("未保存")}
              </span>
            ) : null}
            {isText ? (
              <button
                type="button"
                onClick={() => void handleSaveFile()}
                disabled={!dirty || saving}
                className="inline-flex shrink-0 items-center gap-1 rounded-md bg-primary px-2 py-1 text-[11px] font-medium text-primary-foreground transition-opacity hover:opacity-90 disabled:opacity-40"
                data-testid="acp-file-save"
                title={lt("保存（⌘/Ctrl+S）")}
              >
                {saving ? <Loader2 className="h-3 w-3 animate-spin" /> : <Save className="h-3 w-3" />}
                {lt("保存")}
              </button>
            ) : null}
          </div>
          {fileConflict ? (
            <div
              className="flex items-center justify-between gap-2 border-b border-amber-500/40 bg-amber-500/10 px-2 py-1.5 text-[11px] text-amber-700"
              data-testid="acp-file-conflict"
            >
              <span className="min-w-0">{lt("文件已被其他操作修改，当前编辑内容尚未保存。")}</span>
              <button
                type="button"
                onClick={() => void handleReloadFile()}
                className="shrink-0 rounded border border-amber-600/40 px-1.5 py-0.5 hover:bg-amber-500/10"
                data-testid="acp-file-reload"
              >
                {lt("重新加载")}
              </button>
            </div>
          ) : null}
          {isText ? (
            <Suspense fallback={<div className="flex h-full items-center justify-center text-xs text-muted-foreground">{lt("正在加载编辑器…")}</div>}>
              <WorkspaceCodeEditor
                key={openFile.path}
                value={editorText}
                onChange={setEditorText}
                onSave={() => void handleSaveFile()}
                language={editorLanguageForPath(openFile.path, openFile.language)}
                testId="acp-file-editor"
                ariaLabel={ltFmt("编辑 {{0}}", [openFile.path])}
              />
            </Suspense>
          ) : openFile.kind === "image" && openFile.rawUrl ? (
            <div className="flex min-h-0 flex-1 items-center justify-center overflow-auto bg-muted/20 p-3">
              <img
                src={openFile.rawUrl}
                alt={openFile.name}
                className="max-h-full max-w-full rounded-md border border-border object-contain"
                data-testid="acp-file-image"
              />
            </div>
          ) : (
            <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-2 p-4 text-center text-xs text-muted-foreground">
              <CircleAlert className="h-5 w-5" aria-hidden />
              {openFile.kind === "too_large" ? (
                <span>
                  {lt("文件")} {formatBytes(openFile.size)} {lt("超过在线编辑上限（")}{formatBytes(openFile.maxBytes ?? 0)}{lt("）， 请在终端中处理。")}
                </span>
              ) : (
                <span>{lt("二进制文件（")}{openFile.mime || lt("未知类型")}{lt("），暂不支持在线预览。")}</span>
              )}
            </div>
          )}
        </div>
      );
    }
    return (
      <div className="flex h-full min-h-0 flex-col">
        <div className="flex items-center justify-between gap-2 border-b border-border/70 px-2 py-1.5">
          <span className="min-w-0 truncate text-[11px] text-muted-foreground" title={cwd}>
            {lt("文件 ·")} {cwd}
          </span>
          <div className="flex shrink-0 items-center gap-0.5">
            <button
              type="button"
              onClick={() => handleStartCreate("file")}
              className="rounded p-1 text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
              title={ltFmt("新建文件{{0}}", [selectedDir ? ltFmt("（在 {{0}}/）", [selectedDir]) : lt("（工作区根目录）")])}
              aria-label={lt("新建文件")}
              data-testid="acp-workspace-new-file"
            >
              <FilePlus className="h-3 w-3" />
            </button>
            <button
              type="button"
              onClick={() => handleStartCreate("dir")}
              className="rounded p-1 text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
              title={ltFmt("新建目录{{0}}", [selectedDir ? ltFmt("（在 {{0}}/）", [selectedDir]) : lt("（工作区根目录）")])}
              aria-label={lt("新建目录")}
              data-testid="acp-workspace-new-dir"
            >
              <FolderPlus className="h-3 w-3" />
            </button>
            <button
              type="button"
              onClick={() => void loadTree("")}
              className="rounded p-1 text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
              title={lt("刷新文件树")}
              aria-label={lt("刷新文件树")}
              data-testid="acp-workspace-refresh"
            >
              <RefreshCw className={`h-3 w-3 ${treeLoading ? "animate-spin" : ""}`} />
            </button>
          </div>
        </div>
        {newEntry ? (
          <div className="space-y-1 border-b border-border/70 bg-muted/20 px-2 py-1.5" data-testid="acp-new-entry-form">
            <div className="truncate text-[10px] text-muted-foreground" title={newEntry.parent || cwd}>
              {lt("新建")}{newEntry.kind === "file" ? lt("文件") : lt("目录")} ·{" "}
              {newEntry.parent ? ltFmt("在 {{0}}/", [newEntry.parent]) : lt("工作区根目录")}
            </div>
            <div className="flex items-center gap-1">
              <input
                autoFocus
                value={newEntryName}
                onChange={(e) => setNewEntryName(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") {
                    e.preventDefault();
                    void handleSubmitCreate();
                  } else if (e.key === "Escape") {
                    e.preventDefault();
                    setNewEntry(null);
                    setNewEntryName("");
                  }
                }}
                disabled={entryBusy}
                placeholder={newEntry.kind === "file" ? lt("例如 notes.md") : lt("例如 components")}
                className="h-7 min-w-0 flex-1 rounded border border-border bg-background px-1.5 font-mono text-xs text-foreground outline-none placeholder:text-muted-foreground focus:ring-1 focus:ring-ring"
                data-testid="acp-new-entry-input"
                aria-label={ltFmt("新建{{0}}名称", [newEntry.kind === "file" ? lt("文件") : lt("目录")])}
              />
              <button
                type="button"
                onClick={() => void handleSubmitCreate()}
                disabled={entryBusy || !newEntryName.trim()}
                className="rounded bg-primary p-1 text-primary-foreground hover:opacity-90 disabled:opacity-40"
                title={lt("创建")}
                aria-label={lt("创建")}
                data-testid="acp-new-entry-confirm"
              >
                {entryBusy ? <Loader2 className="h-3 w-3 animate-spin" /> : <Check className="h-3 w-3" />}
              </button>
              <button
                type="button"
                onClick={() => {
                  setNewEntry(null);
                  setNewEntryName("");
                }}
                disabled={entryBusy}
                className="rounded border border-border p-1 text-muted-foreground hover:bg-background hover:text-foreground disabled:opacity-40"
                title={lt("取消")}
                aria-label={lt("取消新建")}
                data-testid="acp-new-entry-cancel"
              >
                <X className="h-3 w-3" />
              </button>
            </div>
          </div>
        ) : null}
        <div className="min-h-0 flex-1 overflow-auto p-1.5" data-testid="acp-workspace-tree">
          {treeError ? (
            <div className="p-3 text-xs text-destructive" data-testid="acp-workspace-tree-error">
              {treeError}
            </div>
          ) : treeLoading && rootEntries.length === 0 ? (
            <div className="flex items-center gap-2 p-3 text-xs text-muted-foreground">
              <Loader2 className="h-3.5 w-3.5 animate-spin" /> {lt("加载文件树…")}
            </div>
          ) : rootEntries.length === 0 ? (
            <div className="p-3 text-xs text-muted-foreground" data-testid="acp-workspace-empty">
              {lt("工作区为空。")}
            </div>
          ) : (
            renderTreeEntries(rootEntries, 0)
          )}
        </div>
      </div>
    );
  };

  const renderGitTab = () => {
    if (gitLoading && !git) {
      return (
        <div className="flex h-full items-center justify-center gap-2 text-xs text-muted-foreground">
          <Loader2 className="h-3.5 w-3.5 animate-spin" /> {lt("正在检查 Git 状态…")}
        </div>
      );
    }
    if (!git) {
      return (
        <div className="p-3 text-xs text-muted-foreground">
          {lt("尚未加载 Git 状态。")}
          <button
            type="button"
            onClick={() => void loadGit()}
            className="ml-2 rounded border border-border px-2 py-0.5 hover:bg-muted"
          >
            {lt("重新加载")}
          </button>
        </div>
      );
    }
    if (!git.isRepo) {
      return (
        <div className="flex h-full flex-col items-center justify-center gap-2 p-4 text-center text-xs text-muted-foreground" data-testid="acp-git-not-repo">
          <GitBranch className="h-5 w-5" aria-hidden />
          {lt("当前工作目录不是 Git 仓库。")}
        </div>
      );
    }
    const files = git.files ?? [];
    const hasWorktreeChanges = files.some((file) => file.worktree !== " ");
    const hasStaged = files.some((file) => file.index !== " " && file.index !== "?");
    return (
      <div className="flex h-full min-h-0 flex-col">
        <div className="space-y-1.5 border-b border-border/70 px-2 py-2">
          <div className="flex items-center gap-1.5">
            <div className="relative min-w-0">
              <button
                type="button"
                onClick={() => void handleToggleBranchMenu()}
                className="inline-flex max-w-full items-center gap-1 rounded-md px-1.5 py-0.5 text-xs font-medium text-foreground transition-colors hover:bg-muted"
                title={lt("切换或新建分支")}
                data-testid="acp-git-branch"
                aria-haspopup="menu"
                aria-expanded={branchMenuOpen}
              >
                <GitBranch className="h-3.5 w-3.5 shrink-0 text-muted-foreground" aria-hidden />
                <span className="truncate">{git.detached ? "detached HEAD" : (git.branch || lt("未知分支"))}</span>
                {branchBusy ? (
                  <Loader2 className="h-3 w-3 shrink-0 animate-spin text-muted-foreground" />
                ) : (
                  <ChevronDown className="h-3 w-3 shrink-0 text-muted-foreground" aria-hidden />
                )}
              </button>
              {branchMenuOpen ? (
                <div
                  className="absolute left-0 top-full z-30 mt-1 w-56 rounded-md border border-border bg-card p-1 shadow-lg"
                  data-testid="acp-git-branch-menu"
                  role="menu"
                >
                  <div className="max-h-44 overflow-auto">
                    {branchesLoading && branches.length === 0 ? (
                      <div className="flex items-center gap-1.5 px-2 py-1.5 text-[11px] text-muted-foreground">
                        <Loader2 className="h-3 w-3 animate-spin" /> {lt("加载分支…")}
                      </div>
                    ) : branches.length === 0 ? (
                      <div className="px-2 py-1.5 text-[11px] text-muted-foreground">{lt("暂无本地分支")}</div>
                    ) : (
                      branches.map((branch) => (
                        <button
                          key={branch.name}
                          type="button"
                          role="menuitem"
                          onClick={() => void handleCheckoutBranch(branch.name)}
                          disabled={branchBusy}
                          className={`flex w-full items-center gap-1.5 rounded px-1.5 py-1 text-left text-[11px] transition-colors hover:bg-muted disabled:opacity-40 ${
                            branch.current ? "font-medium text-primary" : "text-foreground"
                          }`}
                          title={branch.subject || branch.name}
                          data-testid="acp-git-branch-option"
                          data-branch={branch.name}
                          data-current={branch.current ? "true" : "false"}
                        >
                          <span className="flex h-3 w-3 shrink-0 items-center justify-center">
                            {branch.current ? <Check className="h-3 w-3" /> : null}
                          </span>
                          <span className="min-w-0 flex-1 truncate">{branch.name}</span>
                        </button>
                      ))
                    )}
                  </div>
                  <div className="mt-1 flex items-center gap-1 border-t border-border pt-1">
                    <input
                      value={newBranchName}
                      onChange={(e) => setNewBranchName(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === "Enter") {
                          e.preventDefault();
                          void handleCheckoutBranch(newBranchName, true);
                        } else if (e.key === "Escape") {
                          e.preventDefault();
                          setBranchMenuOpen(false);
                        }
                      }}
                      disabled={branchBusy}
                      placeholder={lt("新建分支名…")}
                      className="h-6 min-w-0 flex-1 rounded border border-border bg-background px-1.5 font-mono text-[11px] text-foreground outline-none placeholder:text-muted-foreground focus:ring-1 focus:ring-ring disabled:opacity-50"
                      data-testid="acp-git-new-branch-input"
                      aria-label={lt("新建分支名")}
                    />
                    <button
                      type="button"
                      onClick={() => void handleCheckoutBranch(newBranchName, true)}
                      disabled={branchBusy || !newBranchName.trim()}
                      className="rounded border border-border p-1 text-muted-foreground hover:bg-muted hover:text-foreground disabled:opacity-40"
                      title={lt("新建并切换分支")}
                      aria-label={lt("新建并切换分支")}
                      data-testid="acp-git-new-branch-create"
                    >
                      <Plus className="h-3 w-3" />
                    </button>
                  </div>
                </div>
              ) : null}
            </div>
            {(git.ahead ?? 0) > 0 ? (
              <span className="rounded-full bg-muted px-1.5 text-[10px] text-muted-foreground">↑{git.ahead}</span>
            ) : null}
            {(git.behind ?? 0) > 0 ? (
              <span className="rounded-full bg-muted px-1.5 text-[10px] text-muted-foreground">↓{git.behind}</span>
            ) : null}
            {git.upstream ? (
              <span className="truncate text-[10px] text-muted-foreground">{git.upstream}</span>
            ) : null}
            <button
              type="button"
              onClick={handleRefreshGit}
              className="ml-auto shrink-0 rounded p-1 text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
              title={lt("刷新 Git 状态")}
              aria-label={lt("刷新 Git 状态")}
              data-testid="acp-git-refresh"
            >
              <RefreshCw className={`h-3 w-3 ${gitLoading || commitsLoading ? "animate-spin" : ""}`} />
            </button>
          </div>
          {git.head ? (
            <div className="truncate text-[10px] text-muted-foreground" title={`${git.head.hash} ${git.head.subject}`} data-testid="acp-git-head">
              <span className="font-mono">{git.head.hash}</span> · {git.head.subject}
            </div>
          ) : null}
          <div className="flex items-center justify-between gap-2 text-[11px] text-muted-foreground">
            <span>
              {files.length > 0 ? ltFmt("{{0}} 项变更", [files.length]) : lt("工作区干净")}
            </span>
            {hasWorktreeChanges ? (
              <button
                type="button"
                onClick={() => void handleStageAll()}
                disabled={gitBusy !== null}
                className="rounded border border-border px-1.5 py-0.5 text-[10px] text-foreground hover:bg-muted disabled:opacity-50"
                data-testid="acp-git-stage-all"
              >
                {lt("全部暂存")}
              </button>
            ) : null}
          </div>
        </div>

        <div className="flex items-center gap-1 border-b border-border/70 px-2 py-1" role="tablist" aria-label={lt("Git 视图")}>
          <button
            type="button"
            role="tab"
            aria-selected={gitView === "changes"}
            onClick={() => setGitView("changes")}
            className={`inline-flex items-center gap-1 rounded-md px-2 py-0.5 text-[11px] transition-colors ${
              gitView === "changes" ? "bg-primary/10 font-medium text-primary" : "text-muted-foreground hover:bg-muted hover:text-foreground"
            }`}
            data-testid="acp-git-view-changes"
          >
            {lt("变更")}
            {files.length > 0 ? (
              <span className="rounded-full bg-muted px-1.5 text-[10px] text-muted-foreground">{files.length}</span>
            ) : null}
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={gitView === "history"}
            onClick={() => setGitView("history")}
            className={`inline-flex items-center gap-1 rounded-md px-2 py-0.5 text-[11px] transition-colors ${
              gitView === "history" ? "bg-primary/10 font-medium text-primary" : "text-muted-foreground hover:bg-muted hover:text-foreground"
            }`}
            data-testid="acp-git-view-history"
          >
            <History className="h-3 w-3" />
            {lt("历史")}
          </button>
        </div>

        <div
          className={`min-h-0 flex-1 overflow-auto p-1.5 ${gitView === "changes" ? "" : "hidden"}`}
          data-testid="acp-git-files"
        >
          {files.length === 0 ? (
            <div className="p-3 text-xs text-muted-foreground">{lt("没有未提交的更改。")}</div>
          ) : (
            files.map((file) => {
              const staged = file.index !== " " && file.index !== "?";
              const unstaged = file.worktree !== " ";
              const diffOpen = gitDiff?.path === file.path;
              const busy = gitBusy === file.path;
              return (
                <div key={file.path} className="rounded-md" data-testid="acp-git-file" data-path={file.path}>
                  <div className="flex items-center gap-1.5 rounded px-1.5 py-1 text-xs transition-colors hover:bg-muted/60">
                    <span className={`w-3 shrink-0 text-center font-mono text-[11px] font-semibold ${gitFileColor(file)}`}>
                      {gitFileBadge(file)}
                    </span>
                    <button
                      type="button"
                      onClick={() => void handleOpenGitDiff(file)}
                      className="min-w-0 flex-1 truncate text-left font-mono text-[11px] text-foreground hover:underline"
                      title={file.path}
                      data-testid="acp-git-file-name"
                    >
                      {file.path}
                    </button>
                    {diffLoading === file.path ? <Loader2 className="h-3 w-3 animate-spin text-muted-foreground" /> : null}
                    {unstaged ? (
                      <button
                        type="button"
                        disabled={busy || gitBusy !== null}
                        onClick={() => void handleStage(file, "stage")}
                        className="shrink-0 rounded p-0.5 text-muted-foreground hover:bg-background hover:text-foreground disabled:opacity-40"
                        title={lt("暂存此文件")}
                        aria-label={ltFmt("暂存 {{0}}", [file.path])}
                        data-testid="acp-git-stage-btn"
                      >
                        <Plus className="h-3 w-3" />
                      </button>
                    ) : null}
                    {staged ? (
                      <button
                        type="button"
                        disabled={busy || gitBusy !== null}
                        onClick={() => void handleStage(file, "unstage")}
                        className="shrink-0 rounded p-0.5 text-muted-foreground hover:bg-background hover:text-foreground disabled:opacity-40"
                        title={lt("取消暂存")}
                        aria-label={ltFmt("取消暂存 {{0}}", [file.path])}
                        data-testid="acp-git-unstage-btn"
                      >
                        <Minus className="h-3 w-3" />
                      </button>
                    ) : null}
                  </div>
                  {diffOpen ? (
                    <div className="space-y-2 px-1.5 pb-2" data-testid="acp-git-diff">
                      {gitDiff.data.binary ? (
                        <div className="text-[11px] text-muted-foreground">{lt("二进制文件，暂无 diff 预览。")}</div>
                      ) : null}
                      {gitDiff.data.stagedDiff ? (
                        <div>
                          <div className="mb-1 text-[10px] font-medium text-muted-foreground">{lt("已暂存")}</div>
                          <DiffLines text={gitDiff.data.stagedDiff} />
                        </div>
                      ) : null}
                      {gitDiff.data.unstagedDiff ? (
                        <div>
                          {gitDiff.data.stagedDiff ? (
                            <div className="mb-1 text-[10px] font-medium text-muted-foreground">{lt("工作区")}</div>
                          ) : null}
                          <DiffLines text={gitDiff.data.unstagedDiff} />
                        </div>
                      ) : null}
                      {gitDiff.data.untrackedDiff ? (
                        <div>
                          <div className="mb-1 text-[10px] font-medium text-muted-foreground">{lt("未跟踪文件")}</div>
                          <DiffLines text={gitDiff.data.untrackedDiff} />
                        </div>
                      ) : null}
                      {!gitDiff.data.binary &&
                      !gitDiff.data.stagedDiff &&
                      !gitDiff.data.unstagedDiff &&
                      !gitDiff.data.untrackedDiff ? (
                        <div className="text-[11px] text-muted-foreground">{lt("没有可显示的差异。")}</div>
                      ) : null}
                      <div className="flex items-center gap-2 pt-0.5">
                        <button
                          type="button"
                          onClick={() => {
                            const repoCwd = gitDiff.data.repoRoot || cwd;
                            setTab("files");
                            void handleOpenFile(file.path, repoCwd);
                          }}
                          className="inline-flex items-center gap-1 rounded border border-border px-1.5 py-0.5 text-[10px] text-foreground hover:bg-muted"
                          data-testid="acp-git-open-file"
                        >
                          <File className="h-3 w-3" /> {lt("在编辑器中打开")}
                        </button>
                      </div>
                    </div>
                  ) : null}
                </div>
              );
            })
          )}
        </div>

        <div className={`space-y-1.5 border-t border-border p-2 ${gitView === "changes" ? "" : "hidden"}`}>
          <textarea
            value={commitMessage}
            onChange={(e) => setCommitMessage(e.target.value)}
            placeholder={lt("提交信息（只提交已暂存的更改）")}
            rows={2}
            className="w-full resize-none rounded-md border border-border bg-background px-2 py-1.5 text-xs text-foreground outline-none placeholder:text-muted-foreground focus:ring-2 focus:ring-ring"
            data-testid="acp-git-commit-input"
            aria-label={lt("Git 提交信息")}
          />
          <button
            type="button"
            onClick={() => void handleCommit()}
            disabled={gitBusy !== null || !commitMessage.trim() || !hasStaged}
            className="flex w-full items-center justify-center gap-1.5 rounded-md bg-primary px-2.5 py-1.5 text-xs font-medium text-primary-foreground transition-opacity hover:opacity-90 disabled:opacity-40"
            data-testid="acp-git-commit-button"
            title={hasStaged ? lt("提交已暂存的更改") : lt("先暂存至少一个文件")}
          >
            {gitBusy === "__commit__" ? <Loader2 className="h-3 w-3 animate-spin" /> : <GitBranch className="h-3 w-3" />}
            {lt("提交已暂存")}
          </button>
        </div>

        {gitView === "history" ? (
          <div className="min-h-0 flex-1 overflow-auto p-1.5" data-testid="acp-git-history">
            {commitsLoading && commits.length === 0 ? (
              <div className="flex items-center justify-center gap-2 p-3 text-xs text-muted-foreground">
                <Loader2 className="h-3.5 w-3.5 animate-spin" /> {lt("加载提交历史…")}
              </div>
            ) : commitError && commits.length === 0 ? (
              <div className="p-3 text-xs text-muted-foreground">
                {commitError}
                <button
                  type="button"
                  onClick={() => void loadCommits()}
                  className="ml-2 rounded border border-border px-2 py-0.5 hover:bg-muted"
                  data-testid="acp-git-history-retry"
                >
                  {lt("重试")}
                </button>
              </div>
            ) : commits.length === 0 ? (
              <div className="p-3 text-xs text-muted-foreground">{lt("还没有提交记录。")}</div>
            ) : (
              <div className="space-y-1">
                {commits.map((commit) => {
                  const expanded = selectedCommitHash === commit.hash;
                  const refs = formatCommitRefs(commit.refs);
                  const detailBody = commitDetail?.commit.body.split("\n").slice(1).join("\n").trim() ?? "";
                  return (
                    <div
                      key={commit.hash}
                      className={`rounded-md border ${
                        expanded ? "border-primary/30 bg-primary/[0.03]" : "border-transparent"
                      }`}
                      data-testid="acp-git-commit-row"
                      data-hash={commit.shortHash}
                    >
                      <button
                        type="button"
                        onClick={() => void handleOpenCommit(commit.hash)}
                        className="flex w-full flex-col gap-0.5 rounded-md px-1.5 py-1.5 text-left transition-colors hover:bg-muted/60"
                        data-testid="acp-git-commit-item"
                        data-hash={commit.shortHash}
                        title={commit.subject}
                      >
                        <span className="flex min-w-0 items-center gap-1.5">
                          <span className="shrink-0 font-mono text-[10px] font-semibold text-primary">{commit.shortHash}</span>
                          {refs.map((ref) => (
                            <span
                              key={ref}
                              className={`max-w-[110px] shrink-0 truncate rounded px-1 py-0 text-[9px] ${
                                ref.startsWith("HEAD") ? "bg-primary/15 text-primary" : "bg-muted text-muted-foreground"
                              }`}
                            >
                              {ref.replace(/^HEAD -> /, "")}
                            </span>
                          ))}
                          <span className="min-w-0 flex-1 truncate text-xs text-foreground">{commit.subject}</span>
                        </span>
                        <span className="truncate pl-0.5 text-[10px] text-muted-foreground">
                          {commit.author} · {formatCommitDate(commit.date)}
                        </span>
                      </button>
                      {expanded ? (
                        <div className="space-y-2 border-t border-border/60 px-1.5 py-2" data-testid="acp-git-commit-detail">
                          {commitDetailLoading ? (
                            <div className="flex items-center gap-1.5 text-[11px] text-muted-foreground">
                              <Loader2 className="h-3 w-3 animate-spin" /> {lt("加载提交详情…")}
                            </div>
                          ) : commitDetail && commitDetail.commit.hash === commit.hash ? (
                            <>
                              <div className="font-mono text-[10px] text-muted-foreground" data-testid="acp-git-commit-meta">
                                {commitDetail.commit.shortHash} · {commitDetail.commit.author} ·{" "}
                                {formatCommitDate(commitDetail.commit.date)}
                              </div>
                              {detailBody ? (
                                <pre className="whitespace-pre-wrap break-words rounded bg-muted/40 p-1.5 font-mono text-[10px] text-foreground">
                                  {detailBody}
                                </pre>
                              ) : null}
                              {commitDetail.files.length > 0 ? (
                                <div className="flex flex-wrap gap-1" data-testid="acp-git-commit-files">
                                  {commitDetail.files.map((file) => (
                                    <span
                                      key={`${file.status}-${file.oldPath ?? ""}-${file.path}`}
                                      className="max-w-full truncate rounded border border-border/70 px-1 py-0 font-mono text-[10px] text-muted-foreground"
                                      data-testid="acp-git-commit-file"
                                      data-status={file.status}
                                      data-path={file.path}
                                      title={file.path}
                                    >
                                      <span
                                        className={
                                          file.status === "A"
                                            ? "text-emerald-600"
                                            : file.status === "D"
                                              ? "text-destructive"
                                              : file.status === "M"
                                                ? "text-amber-600"
                                                : "text-sky-600"
                                        }
                                      >
                                        {file.status}
                                      </span>{" "}
                                      {file.oldPath ? `${file.oldPath} → ` : ""}
                                      {file.path}
                                    </span>
                                  ))}
                                </div>
                              ) : null}
                              {commitDetail.diff ? (
                                <DiffLines text={commitDetail.diff} />
                              ) : (
                                <div className="text-[11px] text-muted-foreground">
                                  {lt("该提交没有文本差异（可能是空提交或二进制文件）。")}
                                </div>
                              )}
                              {commitDetail.truncated ? (
                                <div className="text-[10px] text-amber-700">{lt("diff 过大，已截断显示。")}</div>
                              ) : null}
                            </>
                          ) : (
                            <div className="text-[11px] text-destructive" data-testid="acp-git-commit-error">
                              {commitError || lt("无法加载提交详情")}
                            </div>
                          )}
                        </div>
                      ) : null}
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        ) : null}
      </div>
    );
  };

  const changeOutcomeScope = (next: OutcomesScope) => {
    if (next === "session" && !sessionId) return;
    setOutcomeScope(next);
    setOutcomesData(null);
    setOutcomesError(null);
    setOutcomeKindFilter("all");
    setOutcomeSearch("");
    setOutcomeTodoFilter("all");
    setOutcomeBaseline(null);
    outcomeBaselineRef.current = { key: "", baseline: null };
    setOutcomeReviewNote("");
    setOutcomeExpanded(new Set());
    setDetailsExpanded(false);
    setRuleReviewError(null);
    setRulePublishError(null);
    setRulePublishErrorTarget(null);
    setRulePublishBusy(null);
  };

  const toggleOutcomeExpanded = (id: string) => {
    setOutcomeExpanded((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const closeOutcomeViewer = () => {
    viewerRequestRef.current += 1;
    setOutcomeViewer(null);
  };

  const loadOutcomeFileIntoViewer = async (kind: OutcomeViewerKind, outcome: AcpOutcome, filePath: string) => {
    const requestId = viewerRequestRef.current + 1;
    viewerRequestRef.current = requestId;
    setOutcomeViewer({ kind, outcome, loading: true, loaded: false, error: null, text: "" });
    try {
      const info = await readAcpWorkspaceFile(cwd, filePath);
      if (viewerRequestRef.current !== requestId) return;
      if (info.kind !== "text") {
        const message =
          info.kind === "too_large"
            ? lt("文件过大，无法在面板内预览")
            : info.kind === "image"
              ? lt("图片文件请使用底层文件预览")
              : lt("该文件不是文本，无法预览");
        setOutcomeViewer((prev) => (prev ? { ...prev, loading: false, loaded: true, error: message } : prev));
        return;
      }
      setOutcomeViewer((prev) =>
        prev
          ? { ...prev, loading: false, loaded: true, text: info.text ?? "", mime: info.mime, language: info.language }
          : prev,
      );
    } catch (err) {
      if (viewerRequestRef.current !== requestId) return;
      setOutcomeViewer((prev) => (prev ? { ...prev, loading: false, loaded: true, error: errorText(err) } : prev));
    }
  };

  const openOutcomeViewer = (kind: OutcomeViewerKind, outcome: AcpOutcome) => {
    setOutcomeReviewNote("");
    if (kind === "memory") {
      if (outcome.path) {
        void loadOutcomeFileIntoViewer(kind, outcome, outcome.path);
        return;
      }
      viewerRequestRef.current += 1;
      if (outcome.memoryContent) {
        setOutcomeViewer({ kind, outcome, loading: false, loaded: true, error: null, text: outcome.memoryContent });
      } else {
        setOutcomeViewer({
          kind,
          outcome,
          loading: false,
          loaded: true,
          error: lt("没有可显示的记忆内容"),
          text: "",
        });
      }
      return;
    }
    if (kind === "rule" && outcome.occurrences[0]?.diff) {
      viewerRequestRef.current += 1;
      setOutcomeViewer({ kind, outcome, loading: false, loaded: true, error: null, text: "" });
      return;
    }
    if (kind === "rule" && !outcome.path) {
      viewerRequestRef.current += 1;
      setOutcomeViewer({ kind, outcome, loading: false, loaded: true, error: lt("没有可显示的规则变更内容"), text: "" });
      return;
    }
    const filePath = outcome.path || outcome.artifactKey;
    if (!filePath) {
      viewerRequestRef.current += 1;
      setOutcomeViewer({ kind, outcome, loading: false, loaded: true, error: lt("缺少文件路径，无法预览"), text: "" });
      return;
    }
    void loadOutcomeFileIntoViewer(kind, outcome, filePath);
  };

  const submitRuleReview = async (
    outcome: AcpOutcome,
    decision: "confirm" | "reject" | "reset",
    noteOverride?: string,
  ) => {
    const latest = outcome.occurrences[0];
    const targetSession = latest?.sessionId || sessionId;
    if (!latest || !targetSession) return;
    setRuleReviewBusy(latest.id);
    setRuleReviewError(null);
    try {
      const note = decision === "reset" ? "" : (noteOverride ?? "").trim().slice(0, 500);
      await reviewAcpRuleChange({
        sessionId: targetSession,
        occurrenceId: latest.id,
        decision,
        ...(note ? { note } : {}),
      });
      setOutcomeReviewNote("");
      setOutcomesRefreshTick((value) => value + 1);
    } catch (err) {
      setRuleReviewError(errorText(err));
    } finally {
      setRuleReviewBusy((prev) => (prev === latest.id ? null : prev));
    }
  };

  const submitRulePublish = async (outcome: AcpOutcome) => {
    const latest = outcome.occurrences[0];
    const targetSession = latest?.sessionId || sessionId;
    if (!latest || !targetSession) return;
    setRulePublishBusy(latest.id);
    setRulePublishError(null);
    setRulePublishErrorTarget(null);
    setRuleReviewError(null);
    try {
      await publishAcpRule({ sessionId: targetSession, occurrenceId: latest.id });
      setOutcomesRefreshTick((value) => value + 1);
    } catch (err) {
      setRulePublishError(errorText(err));
      setRulePublishErrorTarget(outcome.id);
    } finally {
      setRulePublishBusy((prev) => (prev === latest.id ? null : prev));
    }
  };

  const submitRuleRevoke = async (outcome: AcpOutcome) => {
    const latest = outcome.occurrences[0];
    const targetSession = latest?.sessionId || sessionId;
    if (!latest || !targetSession || !outcome.path) return;
    setRulePublishBusy(latest.id);
    setRulePublishError(null);
    setRulePublishErrorTarget(null);
    setRuleReviewError(null);
    try {
      await revokeAcpRule({ sessionId: targetSession, path: outcome.path });
      setOutcomesRefreshTick((value) => value + 1);
    } catch (err) {
      setRulePublishError(errorText(err));
      setRulePublishErrorTarget(outcome.id);
    } finally {
      setRulePublishBusy((prev) => (prev === latest.id ? null : prev));
    }
  };

  const copyOutcomesDigest = async () => {
    if (!outcomesData) return;
    const ok = await copyTextToClipboard(buildOutcomesDigest(outcomesData));
    setDigestState(ok ? "copied" : "failed");
    if (digestTimerRef.current !== null) window.clearTimeout(digestTimerRef.current);
    digestTimerRef.current = window.setTimeout(() => {
      digestTimerRef.current = null;
      setDigestState("idle");
    }, 1800);
  };

  const copyRuleReviewLedger = async () => {
    if (!outcomesData) return;
    const text = buildRuleReviewLedger(outcomesData.outcomes, {
      scopeLabel: outcomeScope === "workspace" ? lt("持续工作") : lt("本次对话"),
      cwd,
      generatedAt: outcomesData.generatedAt,
    });
    const ok = await copyTextToClipboard(text);
    setRuleLedgerState(ok ? "copied" : "failed");
    if (ruleLedgerTimerRef.current !== null) window.clearTimeout(ruleLedgerTimerRef.current);
    ruleLedgerTimerRef.current = window.setTimeout(() => {
      ruleLedgerTimerRef.current = null;
      setRuleLedgerState("idle");
    }, 1800);
  };

  const closeOutcomeRunner = () => {
    stopVerificationRun();
    setOutcomeRunner(null);
  };

  const startOutcomeVerification = async (outcome: AcpOutcome) => {
    const latest = outcome.occurrences[0];
    const command = latest?.command?.trim();
    if (!latest || !command) return;
    stopVerificationRun();
    const controller = new AbortController();
    verificationAbortRef.current = controller;
    setOutcomeRunner({
      outcomeId: outcome.id,
      title: outcome.title,
      command,
      recordedEvidence: latest.evidence || "",
      recordedOutput: latest.output || "",
      recordedOutputTruncated: latest.outputTruncated ?? false,
      status: "running",
      runId: null,
      output: "",
      exitCode: null,
      durationMs: null,
      error: null,
    });
    try {
      for await (const event of streamAcpExec(cwd, command, controller.signal)) {
        if (controller.signal.aborted) break;
        if (event.event === "start") {
          const runId = typeof event.data.runId === "string" ? event.data.runId : null;
          if (runId) verificationRunIdRef.current = runId;
          setOutcomeRunner((prev) => (prev ? { ...prev, runId } : prev));
        } else if (event.event === "stdout" || event.event === "stderr") {
          const text = typeof event.data.text === "string" ? event.data.text : "";
          if (text) setOutcomeRunner((prev) => (prev ? { ...prev, output: prev.output + text } : prev));
        } else if (event.event === "exit") {
          const exitCode = typeof event.data.exitCode === "number" ? event.data.exitCode : null;
          const durationMs = typeof event.data.durationMs === "number" ? event.data.durationMs : null;
          const timedOut = event.data.timedOut === true;
          verificationRunIdRef.current = null;
          setOutcomeRunner((prev) =>
            prev
              ? {
                  ...prev,
                  status: exitCode === 0 ? "done" : "failed",
                  exitCode,
                  durationMs,
                  error: timedOut ? lt("执行超时，进程已终止") : null,
                }
              : prev,
          );
        } else if (event.event === "error") {
          setOutcomeRunner((prev) =>
            prev ? { ...prev, status: "error", error: String(event.data.message ?? lt("执行失败")) } : prev,
          );
        }
      }
    } catch (err) {
      if (controller.signal.aborted) return;
      setOutcomeRunner((prev) => (prev ? { ...prev, status: "error", error: errorText(err) } : prev));
    } finally {
      if (verificationAbortRef.current === controller) verificationAbortRef.current = null;
    }
  };

  const rulePublicationPolicyText = (outcome: AcpOutcome): string => {
    const count = outcome.publication?.rbacPolicies?.length ?? 0;
    return count > 0 ? ltFmt("{{0}} 条 RBAC 策略", [count]) : lt("未声明 RBAC 策略");
  };

  const ruleStatusText = (outcome: AcpOutcome): string => {
    const pub = outcome.publication;
    const policyText = rulePublicationPolicyText(outcome);
    const rbacIds = pub?.rbacPolicies?.length
      ? ltFmt("（{{0}}）", [pub.rbacPolicies.map((policy) => policy.policyId).join(lt("、"))])
      : "";
    if (isRuleOutcomePublished(outcome) && pub) {
      const noteSuffix = outcome.review?.note ? ltFmt(" · 备注：{{0}}", [outcome.review.note]) : "";
      return ltFmt("已发布生效：{{0}} · {{1}} · {{2}}{{3}}{{4}}；后续同工作目录的回合会自动携带该规则。", [pub.publishedBy || lt("本地用户"), formatOutcomeTime(pub.publishedAt || ""), policyText, rbacIds, noteSuffix]);
    }
    let base: string;
    if (outcome.status === "confirmed") {
      const review = outcome.review;
      const noteSuffix = review?.note ? ltFmt(" · 备注：{{0}}", [review.note]) : "";
      base = review
        ? ltFmt("已记录人工确认（待发布，未生效：{{0}} · {{1}}{{2}}）；点击「发布生效」后才会进入后续回合。", [review.actor || lt("本地用户"), formatOutcomeTime(review.at), noteSuffix])
        : lt("已记录人工确认（待发布，未生效）；点击「发布生效」后才会进入后续回合。");
    } else if (outcome.status === "rejected") {
      const noteSuffix = outcome.review?.note ? ltFmt("（备注：{{0}}）", [outcome.review.note]) : "";
      base = ltFmt("已驳回该规则变更{{0}}；可重新打开回到待确认。", [noteSuffix]);
    } else {
      base = lt("规则变更需人工确认，不会自动生效；确认仅记录待发布审阅，不代表已生效。");
    }
    if (pub?.status === "active") {
      return ltFmt("{{0}} 上一版本仍在生效（{{1}} · {{2}} · {{3}}）；本次改动确认后需重新发布。", [base, pub.publishedBy || lt("本地用户"), formatOutcomeTime(pub.publishedAt || ""), policyText]);
    }
    if (pub?.status === "revoked") {
      const policySuffix = (pub.rbacPolicies?.length ?? 0) > 0 ? lt("，对应 RBAC 策略已撤销") : "";
      return ltFmt("{{0}} 发布已停用（{{1}} · {{2}}），后续回合不再携带该规则{{3}}。", [base, pub.revokedBy || lt("本地用户"), formatOutcomeTime(pub.revokedAt || ""), policySuffix]);
    }
    return base;
  };

  const ruleNoteClass = (status: AcpOutcomeDisplayStatus): string => {
    if (status === "published") return "border-emerald-500/40 bg-emerald-500/10 text-emerald-900";
    if (status === "confirmed") return "border-emerald-500/25 bg-emerald-500/5 text-emerald-800";
    if (status === "rejected") return "border-destructive/25 bg-destructive/5 text-destructive";
    return "border-amber-500/25 bg-amber-500/5 text-amber-800";
  };

  const renderRuleActions = (outcome: AcpOutcome, scope: "card" | "viewer") => {
    const latest = outcome.occurrences[0];
    const busy = Boolean(latest && (ruleReviewBusy === latest.id || rulePublishBusy === latest.id));
    const publishedActive = isRuleOutcomePublished(outcome);
    const publicationActive = outcome.publication?.status === "active";
    const canPublish =
      outcome.status === "confirmed" && !publishedActive && Boolean(latest && outcome.path && (latest.sessionId || sessionId));
    const canRevoke = publicationActive && Boolean(outcome.path && latest && (latest.sessionId || sessionId));
    const prefix = scope === "card" ? "acp-outcome" : "acp-outcome-viewer";
    const buttonClass =
      "inline-flex items-center gap-1 rounded border border-border px-1.5 py-0.5 text-[10px] text-foreground transition-colors hover:bg-muted disabled:cursor-not-allowed disabled:opacity-50";
    return (
      <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
        {scope === "card" && (outcome.path || outcome.diff) ? (
          <button
            type="button"
            onClick={() => openOutcomeViewer("rule", outcome)}
            className={buttonClass}
            data-testid={`${prefix}-view-diff`}
          >
            <Eye className="h-3 w-3" /> {lt("查看变更")}
          </button>
        ) : null}
        {!publishedActive && (outcome.status === "pending_confirmation" || outcome.status === "rejected") ? (
          <button
            type="button"
            onClick={() =>
              void submitRuleReview(outcome, "confirm", scope === "viewer" ? outcomeReviewNote : undefined)
            }
            disabled={busy}
            className={buttonClass}
            data-testid={`${prefix}-confirm`}
          >
            {busy && ruleReviewBusy === latest?.id ? <Loader2 className="h-3 w-3 animate-spin" /> : <Check className="h-3 w-3" />} {lt("确认")}
          </button>
        ) : null}
        {!publishedActive && (outcome.status === "pending_confirmation" || outcome.status === "confirmed") ? (
          <button
            type="button"
            onClick={() =>
              void submitRuleReview(outcome, "reject", scope === "viewer" ? outcomeReviewNote : undefined)
            }
            disabled={busy}
            className={buttonClass}
            data-testid={`${prefix}-reject`}
          >
            <X className="h-3 w-3" /> {lt("驳回")}
          </button>
        ) : null}
        {!publishedActive && (outcome.status === "confirmed" || outcome.status === "rejected") ? (
          <button
            type="button"
            onClick={() => void submitRuleReview(outcome, "reset")}
            disabled={busy}
            className={buttonClass}
            data-testid={`${prefix}-reset`}
          >
            <RefreshCw className="h-3 w-3" /> {lt("重新打开")}
          </button>
        ) : null}
        {canPublish ? (
          <button
            type="button"
            onClick={() => void submitRulePublish(outcome)}
            disabled={busy}
            className="inline-flex items-center gap-1 rounded border border-emerald-600/40 bg-emerald-600/10 px-1.5 py-0.5 text-[10px] font-medium text-emerald-900 transition-colors hover:bg-emerald-600/20 disabled:cursor-not-allowed disabled:opacity-50"
            title={lt("把已确认且与文件一致的规则发布生效，并同步规则内的 RBAC 指令")}
            data-testid={`${prefix}-publish`}
          >
            {rulePublishBusy === latest?.id ? <Loader2 className="h-3 w-3 animate-spin" /> : <CheckCircle2 className="h-3 w-3" />} {lt("发布生效")}
          </button>
        ) : null}
        {canRevoke ? (
          <button
            type="button"
            onClick={() => void submitRuleRevoke(outcome)}
            disabled={busy}
            className="inline-flex items-center gap-1 rounded border border-destructive/35 px-1.5 py-0.5 text-[10px] text-destructive transition-colors hover:bg-destructive/10 disabled:cursor-not-allowed disabled:opacity-50"
            title={lt("停用该规则的发布，后续回合不再携带，并撤销随附 RBAC 策略")}
            data-testid={`${prefix}-revoke`}
          >
            {rulePublishBusy === latest?.id ? <Loader2 className="h-3 w-3 animate-spin" /> : <XCircle className="h-3 w-3" />} {lt("停用发布")}
          </button>
        ) : null}
      </div>
    );
  };

  const renderOutcomeResource = (resource: AcpOutcomesResponse["resource"]) => {
    const durationMissing = resource.durationMs === null;
    const tokenMissing = resource.tokens.total === null;
    const costList =
      Array.isArray(resource.costs) && resource.costs.length > 0
        ? resource.costs
        : resource.cost
          ? [resource.cost]
          : [];
    const costMissing = costList.length === 0;
    const costLabel = formatOutcomeCosts(resource);
    const costTitle = costMissing
      ? lt("该范围未上报成本")
      : costList.length > 1
        ? ltFmt("多币种分别合计：{{0}}", [costList.map((item) => formatCostValue(item.amount, item.currency)).join(" + ")])
        : ltFmt("已记录成本 {{0}}", [costLabel]);
    const tokenTitle = ltFmt("输入 {{0}} · 输出 {{1}}", [resource.tokens.input ?? lt("未记录"), resource.tokens.output ?? lt("未记录")]);
    const cellClass = (missing: boolean) =>
      `rounded-md border px-2 py-1.5 ${
        missing ? "border-dashed border-border/80 bg-muted/10" : "border-border/70 bg-muted/25"
      }`;
    const valueClass = (missing: boolean) =>
      `mt-0.5 truncate text-[11px] font-semibold ${missing ? "text-muted-foreground/80" : "text-foreground"}`;
    return (
      <div className="space-y-1.5" data-testid="acp-outcomes-resource">
        <div className="flex items-center justify-between gap-2 rounded-md border border-border/70 bg-muted/25 px-2 py-1.5">
          <div className="flex min-w-0 items-center gap-1 text-[10px] text-muted-foreground">
            <Sparkles className="h-3 w-3 shrink-0" />
            {lt("对话消耗")}
          </div>
          <div
            className="truncate text-[11px] font-semibold text-foreground"
            data-testid="acp-outcome-resource-turns"
            data-missing="0"
            title={ltFmt("{{0}} 个会话 · {{1}} 个回合", [resource.sessionCount, resource.turnCount])}
          >
            {resource.sessionCount} {lt("会话 ·")} {resource.turnCount} {lt("回合")}
          </div>
        </div>
        <div className="grid grid-cols-2 gap-1.5">
          <div className={cellClass(false)} data-testid="acp-outcome-resource-tools" data-missing="0">
            <div className="flex items-center gap-1 text-[10px] text-muted-foreground">
              <Code2 className="h-3 w-3 shrink-0" />
              {lt("工具调用")}
            </div>
            <div className={valueClass(false)}>{resource.toolCallCount} {lt("次")}</div>
          </div>
          <div
            className={cellClass(durationMissing)}
            data-testid="acp-outcome-resource-duration"
            data-missing={durationMissing ? "1" : "0"}
          >
            <div className="flex items-center gap-1 text-[10px] text-muted-foreground">
              <Clock3 className="h-3 w-3 shrink-0" />
              {lt("耗时")}
            </div>
            <div className={valueClass(durationMissing)}>{formatDurationMs(resource.durationMs)}</div>
          </div>
          <div
            className={cellClass(tokenMissing)}
            data-testid="acp-outcome-resource-tokens"
            data-missing={tokenMissing ? "1" : "0"}
            title={tokenMissing ? lt("该会话未上报 Token 用量") : tokenTitle}
          >
            <div className="flex items-center gap-1 text-[10px] text-muted-foreground">
              <Gauge className="h-3 w-3 shrink-0" />
              Token
            </div>
            <div className={valueClass(tokenMissing)}>{formatTokenCount(resource.tokens.total)}</div>
          </div>
          <div
            className={cellClass(costMissing)}
            data-testid="acp-outcome-resource-cost"
            data-missing={costMissing ? "1" : "0"}
            data-currency-count={costList.length}
            title={costTitle}
          >
            <div className="flex items-center gap-1 text-[10px] text-muted-foreground">
              <CircleDollarSign className="h-3 w-3 shrink-0" />
              {lt("成本")}{costList.length > 1 ? lt("（多币种）") : ""}
            </div>
            <div className={valueClass(costMissing)}>{costLabel}</div>
          </div>
        </div>
      </div>
    );
  };

  const renderOutcomeCard = (outcome: AcpOutcome) => {
    const meta = OUTCOME_KIND_META[outcome.kind];
    const Icon = meta.icon;
    const displayStatus = outcomeDisplayStatus(outcome);
    const statusMeta = OUTCOME_STATUS_META[displayStatus];
    const StatusIcon =
      displayStatus === "published" || displayStatus === "verified" || displayStatus === "confirmed"
        ? CheckCircle2
        : displayStatus === "failed" || displayStatus === "rejected"
          ? XCircle
          : displayStatus === "pending_confirmation"
            ? Clock3
            : null;
    const expanded = outcomeExpanded.has(outcome.id);
    const latest = outcome.occurrences[0];
    const sessionCount = new Set(outcome.occurrences.map((occ) => occ.sessionId)).size;
    const isRule = outcome.kind === "rule" || outcome.kind === "rule_change";
    const baselineMs = outcomeBaseline ? Date.parse(outcomeBaseline) : Number.NaN;
    const latestMs = Date.parse(outcome.latestAt);
    const isNew = Number.isFinite(baselineMs) && Number.isFinite(latestMs) && latestMs > baselineMs;
    const freshness = outcome.freshness;
    const freshnessAbnormal = Boolean(outcome.path && freshness && freshness.state !== "ok");
    return (
      <div
        key={outcome.id}
        className="rounded-lg border border-border bg-background/80 p-2.5 shadow-[0_1px_2px_rgba(15,23,42,0.04)]"
        data-testid="acp-outcome-card"
        data-kind={outcome.kind}
        data-status={outcome.status}
        data-display-status={displayStatus}
        data-published={isRuleOutcomePublished(outcome) ? "1" : "0"}
        data-publication-status={outcome.publication?.status ?? ""}
        data-artifact-key={outcome.artifactKey}
        data-new={isNew ? "1" : "0"}
        data-freshness={freshness?.state ?? ""}
      >
        <div className="flex items-start gap-2">
          <span
            className={`mt-0.5 flex h-6 w-6 shrink-0 items-center justify-center rounded-md ${meta.iconWrap}`}
            aria-hidden
          >
            <Icon className="h-3.5 w-3.5" />
          </span>
          <div className="min-w-0 flex-1">
            <div className="flex items-start justify-between gap-1.5">
              <div className="min-w-0 break-words text-xs font-semibold leading-snug text-foreground">
                {outcome.title}
              </div>
              <span
                className={`inline-flex shrink-0 items-center gap-0.5 rounded-full px-1.5 py-0.5 text-[10px] font-medium leading-none ${statusMeta.className}`}
                data-testid="acp-outcome-status"
              >
                {StatusIcon ? <StatusIcon className="h-3 w-3" /> : null}
                {lt(statusMeta.label)}
              </span>
            </div>
            {isNew || freshnessAbnormal ? (
              <div className="mt-1 flex flex-wrap items-center gap-1">
                {isNew ? (
                  <span
                    className="rounded-full border border-primary/35 bg-primary/10 px-1.5 py-0.5 text-[10px] font-medium leading-none text-primary"
                    data-testid="acp-outcome-new"
                  >
                    {lt("新变化")}
                  </span>
                ) : null}
                {freshnessAbnormal && freshness ? (
                  <span
                    className={`rounded-full border px-1.5 py-0.5 text-[10px] font-medium leading-none ${
                      freshness.state === "missing"
                        ? "border-orange-500/40 bg-orange-500/10 text-orange-800"
                        : "border-sky-500/40 bg-sky-500/10 text-sky-800"
                    }`}
                    title={freshness.reason || ltFmt("核对时间：{{0}}", [formatOutcomeTime(freshness.checkedAt)])}
                    data-testid="acp-outcome-freshness"
                    data-state={freshness.state}
                  >
                    {freshness.state === "missing" ? lt("文件缺失") : lt("已外部修改")}
                  </span>
                ) : null}
                {freshnessAbnormal ? (
                  <button
                    type="button"
                    onClick={() => setOutcomesRefreshTick((value) => value + 1)}
                    className="inline-flex items-center gap-0.5 rounded border border-border px-1.5 py-0.5 text-[10px] text-foreground transition-colors hover:bg-muted"
                    title={lt("重新读取文件并核对该产出是否仍正常")}
                    data-testid="acp-outcome-recheck"
                  >
                    <RefreshCw className={`h-3 w-3 ${outcomesLoading ? "animate-spin" : ""}`} /> {lt("重新核对")}
                  </button>
                ) : null}
              </div>
            ) : null}
            {outcome.path ? (
              <div className="mt-0.5 truncate font-mono text-[10px] text-muted-foreground" title={outcome.path}>
                {outcome.path}
              </div>
            ) : null}
            <div className="mt-1 break-words text-[11px] leading-relaxed text-muted-foreground">{outcome.summary}</div>
            {isRule ? (
              <>
                <div
                  className={`mt-1 rounded border px-1.5 py-1 text-[10px] leading-snug ${ruleNoteClass(displayStatus)}`}
                  data-testid="acp-outcome-rule-note"
                  data-status={outcome.status}
                  data-display-status={displayStatus}
                >
                  {ruleStatusText(outcome)}
                </div>
                {outcome.publication ? (
                  <div
                    className="mt-1 flex flex-wrap items-center gap-1 text-[10px] leading-snug text-muted-foreground"
                    data-testid="acp-outcome-publication"
                    data-publication-status={outcome.publication.status}
                    data-same-occurrence={outcome.publication.sameOccurrence ? "1" : "0"}
                  >
                    <span
                      className={`rounded-full px-1.5 py-0.5 text-[10px] font-medium leading-none ${
                        outcome.publication.status === "active"
                          ? "bg-emerald-600/15 text-emerald-900"
                          : "bg-muted text-muted-foreground"
                      }`}
                      data-testid="acp-outcome-publication-badge"
                    >
                      {outcome.publication.status === "active"
                        ? outcome.publication.sameOccurrence
                          ? lt("已发布（生效中）")
                          : lt("上一版本生效中")
                        : lt("已停用发布")}
                    </span>
                    <span data-testid="acp-outcome-publication-meta">
                      {outcome.publication.status === "active"
                        ? ltFmt("{{0}} · {{1}} · RBAC 策略 {{2}} 条", [outcome.publication.publishedBy || lt("本地用户"), formatOutcomeTime(outcome.publication.publishedAt || ""), outcome.publication.rbacPolicies.length])
                        : ltFmt("{{0}} · {{1}}", [outcome.publication.revokedBy || lt("本地用户"), formatOutcomeTime(outcome.publication.revokedAt || "")])}
                    </span>
                  </div>
                ) : null}
                {renderRuleActions(outcome, "card")}
                {rulePublishError && rulePublishErrorTarget === outcome.id ? (
                  <div className="mt-1 text-[10px] text-destructive" role="alert" data-testid="acp-outcome-publish-error">
                    {rulePublishError}
                  </div>
                ) : null}
              </>
            ) : null}
            {outcome.kind === "verification" && latest?.command ? (
              <>
                <div
                  className="mt-1 break-all rounded bg-muted/40 px-1.5 py-1 font-mono text-[10px] leading-snug text-foreground/80"
                  data-testid="acp-outcome-command"
                >
                  {latest.command}
                </div>
                {latest.resultSummary ? (
                  <div
                    className="mt-0.5 text-[10px] text-muted-foreground"
                    data-testid="acp-outcome-verification-result"
                  >
                    {lt("上次结果：")}{latest.resultSummary}
                  </div>
                ) : null}
                <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => void startOutcomeVerification(outcome)}
                    className="inline-flex items-center gap-1 rounded border border-border px-1.5 py-0.5 text-[10px] text-foreground transition-colors hover:bg-muted"
                    data-testid="acp-outcome-rerun"
                  >
                    <Play className="h-3 w-3" /> {lt("重跑验证")}
                  </button>
                </div>
              </>
            ) : null}
            {(outcome.kind === "document" || outcome.kind === "dashboard") && outcome.path ? (
              <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => openOutcomeViewer(outcome.kind === "document" ? "document" : "dashboard", outcome)}
                  className="inline-flex items-center gap-1 rounded border border-border px-1.5 py-0.5 text-[10px] text-foreground transition-colors hover:bg-muted"
                  data-testid={outcome.kind === "document" ? "acp-outcome-preview-document" : "acp-outcome-preview-dashboard"}
                >
                  <Eye className="h-3 w-3" /> {outcome.kind === "document" ? lt("预览") : lt("查看看板")}
                </button>
              </div>
            ) : null}
            {outcome.kind === "memory" ? (
              <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => openOutcomeViewer("memory", outcome)}
                  className="inline-flex items-center gap-1 rounded border border-border px-1.5 py-0.5 text-[10px] text-foreground transition-colors hover:bg-muted"
                  data-testid="acp-outcome-preview-memory"
                >
                  <Brain className="h-3 w-3" /> {lt("查看记忆")}
                </button>
              </div>
            ) : null}
          </div>
        </div>
        <div className="mt-2 flex flex-wrap items-center gap-x-1.5 gap-y-1 border-t border-border/50 pt-1.5 text-[10px] text-muted-foreground">
          <span className="max-w-[120px] truncate" title={latest?.sessionTitle}>
            {latest?.sessionTitle || lt("未知会话")}
          </span>
          <span aria-hidden>·</span>
          <span className="whitespace-nowrap">{formatOutcomeTime(outcome.latestAt)}</span>
          <span aria-hidden>·</span>
          <span className="whitespace-nowrap">{outcome.occurrences.length} {lt("次出现")}</span>
          {sessionCount > 1 ? (
            <>
              <span aria-hidden>·</span>
              <span className="whitespace-nowrap" data-testid="acp-outcome-session-count">
                {sessionCount} {lt("个会话")}
              </span>
            </>
          ) : null}
          {outcome.cost.toolCalls > 0 ? (
            <>
              <span aria-hidden>·</span>
              <span className="whitespace-nowrap">{outcome.cost.toolCalls} {lt("次调用")}</span>
            </>
          ) : null}
          {outcome.cost.durationMs !== null ? (
            <>
              <span aria-hidden>·</span>
              <span
                className="whitespace-nowrap"
                title={lt("工具调用耗时合计")}
                data-testid="acp-outcome-cost-duration"
              >
                {lt("工具耗时")} {formatDurationMs(outcome.cost.durationMs)}
              </span>
            </>
          ) : null}
          {typeof outcome.cost.turnDurationMs === "number" ? (
            <>
              <span aria-hidden>·</span>
              <span
                className="whitespace-nowrap"
                title={lt("产出所在回合耗时合计（分享口径，非独占分摊）")}
                data-testid="acp-outcome-turn-duration"
              >
                {lt("所在回合")} {formatDurationMs(outcome.cost.turnDurationMs)}
              </span>
            </>
          ) : null}
          {typeof outcome.cost.tokens?.total === "number" ? (
            <>
              <span aria-hidden>·</span>
              <span
                className="whitespace-nowrap"
                title={lt("所在回合 Token 合计（分享口径，非独占分摊）")}
                data-testid="acp-outcome-turn-tokens"
              >
                {lt("所在回合")} {formatTokenCount(outcome.cost.tokens.total)} Token
              </span>
            </>
          ) : null}
          {onContinueOutcome ? (
            <div className="ml-auto flex shrink-0 items-center gap-1">
              <button
                type="button"
                onClick={() => onContinueOutcome(buildOutcomeContinuePrompt(outcome), "new")}
                className="inline-flex shrink-0 items-center gap-0.5 rounded border border-border px-1.5 py-0.5 text-[10px] text-foreground transition-colors hover:bg-muted"
                title={lt("新建对话草稿并带入这个产出的上下文包")}
                data-testid="acp-outcome-continue"
              >
                <ArrowUpRight className="h-3 w-3" /> {lt("继续工作")}
              </button>
              {sessionId ? (
                <button
                  type="button"
                  onClick={() => onContinueOutcome(buildOutcomeContinuePrompt(outcome), "current")}
                  className="inline-flex shrink-0 items-center gap-0.5 rounded border border-border px-1.5 py-0.5 text-[10px] text-foreground transition-colors hover:bg-muted"
                  title={lt("把上下文包追加到当前会话草稿（不发送）")}
                  data-testid="acp-outcome-continue-current"
                >
                  {lt("发给当前会话")}
                </button>
              ) : null}
            </div>
          ) : null}
          <button
            type="button"
            onClick={() => toggleOutcomeExpanded(outcome.id)}
            className={`${onContinueOutcome ? "" : "ml-auto "}inline-flex shrink-0 items-center gap-0.5 rounded px-1 py-0.5 text-[10px] text-muted-foreground transition-colors hover:bg-muted hover:text-foreground`}
            aria-expanded={expanded}
            data-testid="acp-outcome-occurrences-toggle"
          >
            {expanded ? <ChevronDown className="h-3 w-3" /> : <ChevronRight className="h-3 w-3" />}
            {expanded ? lt("收起轨迹") : lt("查看轨迹")}
          </button>
        </div>
        {expanded ? (
          <div className="mt-2 space-y-1.5" data-testid="acp-outcome-timeline">
            {outcome.occurrences.map((occ) => (
              <div
                key={occ.id}
                className="rounded-md border border-border/60 bg-muted/20 px-2 py-1.5"
                data-testid="acp-outcome-occurrence"
                data-session-id={occ.sessionId}
                data-turn-id={occ.turnId}
              >
                <div className="flex items-center justify-between gap-2 text-[10px] text-muted-foreground">
                  <span className="min-w-0 truncate" title={`${occ.sessionTitle} · ${occ.turnId}`}>
                    {occ.sessionTitle} · {occ.turnId}
                  </span>
                  <span className="shrink-0 whitespace-nowrap" title={occ.at}>
                    {formatOutcomeTime(occ.at)}
                  </span>
                </div>
                {occ.userText ? (
                  <div className="mt-0.5 truncate text-[10px] text-foreground/70" title={occ.userText}>
                    “{occ.userText}”
                  </div>
                ) : null}
                <div className="mt-0.5 break-words text-[11px] leading-snug text-foreground">{occ.changeSummary}</div>
                {occ.evidence ? (
                  <div
                    className="mt-0.5 break-words font-mono text-[10px] leading-relaxed text-muted-foreground"
                    data-testid="acp-outcome-evidence"
                  >
                    {occ.evidence}
                  </div>
                ) : null}
                {occ.review ? (
                  <div className="mt-0.5 text-[10px] text-foreground/70" data-testid="acp-outcome-occurrence-review">
                    {lt("人工")}{occ.review.decision === "confirm" ? lt("确认") : lt("驳回")} · {occ.review.actor || lt("本地用户")} ·{" "}
                    {formatOutcomeTime(occ.review.at)}
                    {occ.review.note ? ltFmt(" · 备注：{{0}}", [occ.review.note]) : ""}
                  </div>
                ) : null}
                <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[10px] text-muted-foreground">
                  <span>{occ.toolName}</span>
                  {occ.durationMs !== null && occ.durationMs !== undefined ? (
                    <span>{lt("耗时")} {formatDurationMs(occ.durationMs)}</span>
                  ) : null}
                  {occ.turnDurationMs !== null && occ.turnDurationMs !== undefined ? (
                    <span title={lt("所在回合耗时（分享口径，非独占分摊）")}>
                      {lt("所在回合")} {formatDurationMs(occ.turnDurationMs)}
                    </span>
                  ) : null}
                  {occ.turnTokens?.total !== null && occ.turnTokens?.total !== undefined ? (
                    <span title={lt("所在回合 Token（分享口径，非独占分摊）")}>
                      {lt("所在回合")} {formatTokenCount(occ.turnTokens.total)} Token
                    </span>
                  ) : null}
                  {occ.linesAdded !== undefined ? (
                    <span>
                      +{occ.linesAdded} -{occ.linesRemoved ?? 0} {lt("行")}
                    </span>
                  ) : null}
                  {occ.toolKind ? <span className="rounded bg-muted px-1">{occ.toolKind}</span> : null}
                  {onOpenOutcomeSource && occ.sessionId && occ.turnId ? (
                    <button
                      type="button"
                      onClick={() => onOpenOutcomeSource(occ.sessionId, occ.turnId)}
                      className="ml-auto inline-flex items-center gap-0.5 rounded border border-border px-1.5 py-0.5 text-[10px] text-foreground transition-colors hover:bg-muted"
                      title={lt("切到来源会话并定位这个回合")}
                      data-testid="acp-outcome-open-source"
                    >
                      <ArrowUpRight className="h-3 w-3" /> {lt("打开原回合")}
                    </button>
                  ) : null}
                </div>
              </div>
            ))}
          </div>
        ) : null}
      </div>
    );
  };

  const renderOutcomesTab = () => {
    const data = outcomesData;
    const resource = data?.resource ?? null;
    const allOutcomes = data?.outcomes ?? [];
    const rawQuery = outcomeSearch.trim();
    const query = rawQuery.toLowerCase();
    const matchesQuery = (outcome: AcpOutcome) => {
      if (!query) return true;
      const haystack = [
        outcome.title,
        outcome.path ?? "",
        outcome.summary,
        lt(OUTCOME_KIND_META[outcome.kind].label),
        ...outcome.occurrences.flatMap((occ) => [
          occ.sessionTitle,
          occ.userText,
          occ.changeSummary,
          occ.evidence,
          occ.command ?? "",
        ]),
      ]
        .join("\n")
        .toLowerCase();
      return haystack.includes(query);
    };
    const searchedOutcomes = query ? allOutcomes.filter(matchesQuery) : allOutcomes;
    const todoCounts: Record<OutcomeTodoKind, number> = {
      rule_pending: 0,
      verification_failed: 0,
      missing_file: 0,
      modified_file: 0,
    };
    for (const outcome of allOutcomes) {
      for (const todo of outcomeTodoKinds(outcome)) todoCounts[todo] += 1;
    }
    const hasTodo = OUTCOME_TODO_ORDER.some((todo) => todoCounts[todo] > 0);
    const afterTodo =
      outcomeTodoFilter === "all"
        ? searchedOutcomes
        : searchedOutcomes.filter((outcome) => outcomeTodoKinds(outcome).includes(outcomeTodoFilter));
    const baselineMs = outcomeBaseline ? Date.parse(outcomeBaseline) : Number.NaN;
    const newOutcomeCount = Number.isFinite(baselineMs)
      ? allOutcomes.filter((outcome) => (Date.parse(outcome.latestAt) || 0) > baselineMs).length
      : 0;
    const ruleOutcomeCount = allOutcomes.filter(
      (outcome) => outcome.kind === "rule" || outcome.kind === "rule_change",
    ).length;
    const kindCounts = new Map<AcpOutcomeKind, number>();
    for (const outcome of afterTodo) {
      kindCounts.set(outcome.kind, (kindCounts.get(outcome.kind) ?? 0) + 1);
    }
    const primaryOutcomes = afterTodo.filter((outcome) => !OUTCOME_DETAIL_KINDS.includes(outcome.kind));
    const detailOutcomes = afterTodo.filter((outcome) => OUTCOME_DETAIL_KINDS.includes(outcome.kind));
    const effectiveFilter: AcpOutcomeKind | "all" =
      outcomeKindFilter !== "all" && kindCounts.has(outcomeKindFilter) ? outcomeKindFilter : "all";
    const filtered =
      effectiveFilter === "all"
        ? primaryOutcomes
        : afterTodo.filter((outcome) => outcome.kind === effectiveFilter);
    const groups = OUTCOME_KIND_ORDER.map((kind) => ({
      kind,
      items: filtered.filter((outcome) => outcome.kind === kind),
    })).filter((group) => group.items.length > 0);
    const detailGroups = OUTCOME_KIND_ORDER.map((kind) => ({
      kind,
      items: detailOutcomes.filter((outcome) => outcome.kind === kind),
    })).filter((group) => group.items.length > 0);
    const onlyDetails = afterTodo.length > 0 && primaryOutcomes.length === 0 && detailOutcomes.length > 0;
    const generatedLabel = data?.generatedAt ? ltFmt("更新于 {{0}}", [formatOutcomeTime(data.generatedAt)]) : null;
    const sessionUnavailable = !sessionId;

    const renderGroups = (groupList: typeof groups) =>
      groupList.map((group) => {
        const meta = OUTCOME_KIND_META[group.kind];
        const GroupIcon = meta.icon;
        return (
          <div key={group.kind} className="space-y-1.5" data-testid={`acp-outcome-group-${group.kind}`}>
            <div className="flex items-center gap-1.5 px-0.5 text-[11px] font-medium text-foreground/80">
              <GroupIcon className="h-3.5 w-3.5" />
              {lt(meta.label)}
              <span className="rounded-full bg-muted px-1.5 text-[10px] font-normal text-muted-foreground">
                {group.items.length}
              </span>
            </div>
            <div className="space-y-1.5">{group.items.map((outcome) => renderOutcomeCard(outcome))}</div>
          </div>
        );
      });

    return (
      <div className="flex h-full min-h-0 flex-col" data-testid="acp-outcomes-view">
        <div className="flex items-center gap-1 border-b border-border/60 px-2.5 py-2">
          <div
            className="inline-flex shrink-0 rounded-md border border-border bg-muted/30 p-0.5"
            role="tablist"
            aria-label={lt("产出范围")}
          >
            <button
              type="button"
              role="tab"
              aria-selected={outcomeScope === "session"}
              disabled={sessionUnavailable}
              onClick={() => changeOutcomeScope("session")}
              className={`rounded px-2 py-0.5 text-[11px] transition-colors ${
                outcomeScope === "session"
                  ? "bg-background font-medium text-foreground shadow-sm"
                  : "text-muted-foreground hover:text-foreground"
              } disabled:cursor-not-allowed disabled:opacity-40`}
              title={sessionUnavailable ? lt("发送第一条消息后可查看当前对话产出") : lt("只看当前对话的产出")}
              data-testid="acp-outcomes-scope-session"
            >
              {lt("本次对话")}
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={outcomeScope === "workspace"}
              onClick={() => changeOutcomeScope("workspace")}
              className={`rounded px-2 py-0.5 text-[11px] transition-colors ${
                outcomeScope === "workspace"
                  ? "bg-background font-medium text-foreground shadow-sm"
                  : "text-muted-foreground hover:text-foreground"
              }`}
              title={lt("查看该目录最近会话持续累积的产出")}
              data-testid="acp-outcomes-scope-workspace"
            >
              {lt("持续工作")}
            </button>
          </div>
          <button
            type="button"
            onClick={() => setOutcomesRefreshTick((value) => value + 1)}
            disabled={outcomesLoading}
            className="rounded p-1 text-muted-foreground transition-colors hover:bg-muted hover:text-foreground disabled:opacity-50"
            title={lt("刷新产出")}
            aria-label={lt("刷新产出")}
            data-testid="acp-outcomes-refresh"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${outcomesLoading ? "animate-spin" : ""}`} />
          </button>
          <button
            type="button"
            onClick={() => void copyOutcomesDigest()}
            disabled={!data}
            className="inline-flex shrink-0 items-center gap-1 rounded border border-border px-1.5 py-0.5 text-[10px] text-foreground transition-colors hover:bg-muted disabled:cursor-not-allowed disabled:opacity-40"
            title={lt("复制当前范围的产出简报（Markdown）")}
            data-testid="acp-outcomes-copy-digest"
            data-copy-state={digestState}
          >
            {digestState === "copied" ? <Check className="h-3 w-3" /> : <Copy className="h-3 w-3" />}
            {digestState === "copied" ? lt("已复制") : digestState === "failed" ? lt("复制失败") : lt("复制简报")}
          </button>
          <button
            type="button"
            onClick={() => void copyRuleReviewLedger()}
            disabled={!data || ruleOutcomeCount === 0}
            className="inline-flex shrink-0 items-center gap-1 rounded border border-border px-1.5 py-0.5 text-[10px] text-foreground transition-colors hover:bg-muted disabled:cursor-not-allowed disabled:opacity-40"
            title={
              ruleOutcomeCount === 0
                ? lt("当前范围没有规则产出可导出")
                : lt("复制当前范围的规则审阅记录（Markdown）")
            }
            data-testid="acp-outcomes-copy-rule-reviews"
            data-copy-state={ruleLedgerState}
          >
            {ruleLedgerState === "copied" ? <Check className="h-3 w-3" /> : <ClipboardCheck className="h-3 w-3" />}
            {ruleLedgerState === "copied" ? lt("已复制") : ruleLedgerState === "failed" ? lt("失败") : lt("审阅记录")}
          </button>
          <span className="ml-auto min-w-0 truncate text-[10px] text-muted-foreground" title={cwd}>
            {outcomeScope === "session" ? lt("当前对话") : ltFmt("{{0}} 个会话", [data?.resource.sessionCount ?? 0])}
          </span>
        </div>
        <div className="min-h-0 flex-1 space-y-3 overflow-auto p-2.5" data-testid="acp-outcomes-scroll">
          {data && allOutcomes.length > 0 && (hasTodo || outcomeTodoFilter !== "all") ? (
            <div
              className="rounded-lg border border-border/70 bg-muted/15 p-2"
              data-testid="acp-outcomes-inbox"
            >
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-1 text-[11px] font-medium text-foreground">
                  <CircleAlert className="h-3.5 w-3.5 text-amber-600" /> {lt("待处理")}
                </div>
                {outcomeTodoFilter !== "all" ? (
                  <button
                    type="button"
                    onClick={() => setOutcomeTodoFilter("all")}
                    className="rounded border border-border px-1.5 py-0.5 text-[10px] text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
                    data-testid="acp-outcomes-todo-clear"
                  >
                    {lt("清除筛选")}
                  </button>
                ) : null}
              </div>
              <div className="mt-1.5 flex flex-wrap gap-1">
                {OUTCOME_TODO_ORDER.map((todo) => {
                  const meta = OUTCOME_TODO_META[todo];
                  const active = outcomeTodoFilter === todo;
                  const count = todoCounts[todo];
                  return (
                    <button
                      key={todo}
                      type="button"
                      onClick={() => setOutcomeTodoFilter(active ? "all" : todo)}
                      disabled={count === 0 && !active}
                      className={`rounded-full border px-2 py-0.5 text-[10px] transition-colors disabled:cursor-not-allowed disabled:opacity-40 ${
                        active ? meta.activeClassName : meta.className
                      }`}
                      aria-pressed={active}
                      data-testid={`acp-outcomes-todo-${todo}`}
                      data-count={count}
                    >
                      {lt(meta.label)} {count}
                    </button>
                  );
                })}
              </div>
            </div>
          ) : null}
          {newOutcomeCount > 0 ? (
            <div
              className="rounded-md border border-primary/25 bg-primary/5 px-2 py-1 text-[10px] text-primary"
              data-testid="acp-outcomes-changes"
              data-count={newOutcomeCount}
            >
              {lt("自上次查看以来")} {newOutcomeCount} {lt("项有更新")}
            </div>
          ) : null}
          {resource ? renderOutcomeResource(resource) : null}
          {outcomesError ? (
            <div
              className="rounded-md border border-destructive/40 bg-destructive/5 p-2 text-[11px] text-destructive"
              role="alert"
              data-testid="acp-outcomes-error"
            >
              <div className="flex items-start justify-between gap-2">
                <span className="min-w-0 break-words">{outcomesError}</span>
                <button
                  type="button"
                  onClick={() => setOutcomesRefreshTick((value) => value + 1)}
                  className="shrink-0 rounded border border-destructive/30 px-1.5 py-0.5 text-[10px] hover:bg-destructive/10"
                  data-testid="acp-outcomes-retry"
                >
                  {lt("重试")}
                </button>
              </div>
            </div>
          ) : null}
          {ruleReviewError ? (
            <div
              className="rounded-md border border-destructive/40 bg-destructive/5 p-2 text-[11px] text-destructive"
              role="alert"
              data-testid="acp-outcome-review-error"
            >
              {ruleReviewError}
            </div>
          ) : null}
          {outcomesLoading && !data ? (
            <div className="flex flex-col gap-2" data-testid="acp-outcomes-loading">
              <div className="flex items-center gap-1.5 text-xs text-muted-foreground">
                <Loader2 className="h-3.5 w-3.5 animate-spin" /> {lt("正在整理对话产出…")}
              </div>
              <div className="h-14 animate-pulse rounded-lg bg-muted/50" />
              <div className="h-20 animate-pulse rounded-lg bg-muted/40" />
            </div>
          ) : data ? (
            allOutcomes.length === 0 ? (
              <div
                className="flex flex-col items-center gap-2 rounded-lg border border-dashed border-border px-3 py-6 text-center"
                data-testid="acp-outcomes-empty"
              >
                <div className="rounded-full bg-muted p-2 text-muted-foreground">
                  <Sparkles className="h-4 w-4" />
                </div>
                <div className="text-xs font-medium text-foreground">{lt("还没有结构化产出")}</div>
                <p className="max-w-[240px] text-[11px] leading-relaxed text-muted-foreground">
                  {lt("继续对话后，文档、看板、规则变更、验证与记忆会沉淀在这里。")}
                </p>
                <div className="mt-1 flex flex-wrap items-center justify-center gap-1.5">
                  {outcomeScope === "session" && sessionId ? (
                    <button
                      type="button"
                      onClick={() => changeOutcomeScope("workspace")}
                      className="rounded-md border border-border px-2 py-1 text-[10px] text-foreground hover:bg-muted"
                      data-testid="acp-outcomes-empty-workspace"
                    >
                      {lt("查看持续工作")}
                    </button>
                  ) : null}
                  <button
                    type="button"
                    onClick={() => setTab("files")}
                    className="rounded-md border border-border px-2 py-1 text-[10px] text-foreground hover:bg-muted"
                    data-testid="acp-outcomes-open-files"
                  >
                    {lt("打开底层文件")}
                  </button>
                </div>
              </div>
            ) : (
              <>
                <div className="relative">
                  <Search className="pointer-events-none absolute left-2 top-1/2 h-3 w-3 -translate-y-1/2 text-muted-foreground" />
                  <input
                    value={outcomeSearch}
                    onChange={(event) => setOutcomeSearch(event.target.value)}
                    placeholder={lt("搜索产出、路径、来源会话或命令")}
                    className="w-full rounded-md border border-border bg-background py-1 pl-6 pr-6 text-[11px] text-foreground placeholder:text-muted-foreground/70 focus:border-primary/40 focus:outline-none"
                    aria-label={lt("搜索产出")}
                    data-testid="acp-outcomes-search"
                  />
                  {outcomeSearch ? (
                    <button
                      type="button"
                      onClick={() => setOutcomeSearch("")}
                      className="absolute right-1.5 top-1/2 -translate-y-1/2 rounded p-0.5 text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
                      title={lt("清除搜索")}
                      aria-label={lt("清除搜索")}
                      data-testid="acp-outcomes-search-clear"
                    >
                      <X className="h-3 w-3" />
                    </button>
                  ) : null}
                </div>
                {searchedOutcomes.length === 0 ? (
                  <div
                    className="flex flex-col items-center gap-2 rounded-lg border border-dashed border-border px-3 py-5 text-center"
                    data-testid="acp-outcomes-search-empty"
                  >
                    <div className="text-xs text-muted-foreground">{lt("没有匹配「")}{rawQuery}{lt("」的产出物")}</div>
                    <button
                      type="button"
                      onClick={() => setOutcomeSearch("")}
                      className="rounded-md border border-border px-2 py-1 text-[10px] text-foreground hover:bg-muted"
                      data-testid="acp-outcomes-search-empty-clear"
                    >
                      {lt("清除搜索")}
                    </button>
                  </div>
                ) : afterTodo.length === 0 ? (
                  <div
                    className="flex flex-col items-center gap-2 rounded-lg border border-dashed border-border px-3 py-5 text-center"
                    data-testid="acp-outcomes-todo-empty"
                  >
                    <div className="text-xs text-muted-foreground">
                      {lt("当前筛选下没有")}{outcomeTodoFilter === "all" ? "" : lt(OUTCOME_TODO_META[outcomeTodoFilter].label)}
                      {lt("类产出")}
                    </div>
                    <button
                      type="button"
                      onClick={() => setOutcomeTodoFilter("all")}
                      className="rounded-md border border-border px-2 py-1 text-[10px] text-foreground hover:bg-muted"
                      data-testid="acp-outcomes-todo-empty-clear"
                    >
                      {lt("清除待处理筛选")}
                    </button>
                  </div>
                ) : (
                  <>
                <div className="flex flex-wrap items-center gap-1" data-testid="acp-outcomes-filters">
                  <button
                    type="button"
                    onClick={() => setOutcomeKindFilter("all")}
                    className={`rounded-full border px-2 py-0.5 text-[10px] transition-colors ${
                      effectiveFilter === "all"
                        ? "border-primary/40 bg-primary/10 font-medium text-primary"
                        : "border-border text-muted-foreground hover:bg-muted hover:text-foreground"
                    }`}
                    data-testid="acp-outcome-filter-all"
                  >
                    {lt("全部")} {primaryOutcomes.length}
                  </button>
                  {OUTCOME_KIND_ORDER.filter((kind) => (kindCounts.get(kind) ?? 0) > 0).map((kind) => {
                    const meta = OUTCOME_KIND_META[kind];
                    const KindIcon = meta.icon;
                    const active = effectiveFilter === kind;
                    return (
                      <button
                        key={kind}
                        type="button"
                        onClick={() => setOutcomeKindFilter(kind)}
                        className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[10px] transition-colors ${
                          active
                            ? `${meta.chip} font-medium text-foreground`
                            : "border-border text-muted-foreground hover:bg-muted hover:text-foreground"
                        }`}
                        data-testid={`acp-outcome-filter-${kind}`}
                      >
                        <KindIcon className="h-3 w-3" /> {lt(meta.label)} {kindCounts.get(kind) ?? 0}
                      </button>
                    );
                  })}
                </div>
                {onlyDetails && effectiveFilter === "all" ? (
                  <div
                    className="rounded-md border border-dashed border-border bg-muted/20 px-2.5 py-2 text-[11px] leading-relaxed text-muted-foreground"
                    data-testid="acp-outcomes-details-only"
                  >
                    {lt("本对话没有文档、规则、验证等高价值产出，只有")} {detailOutcomes.length} {lt("项实现细节（代码 / 资产）。")}
                  </div>
                ) : null}
                <div className="space-y-3" data-testid="acp-outcomes-list">
                  {effectiveFilter === "all" ? (
                    <>
                      {renderGroups(groups)}
                      {detailOutcomes.length > 0 ? (
                        <div
                          className="rounded-lg border border-dashed border-border/80 bg-muted/15 p-1.5"
                          data-testid="acp-outcome-details-section"
                        >
                          <button
                            type="button"
                            onClick={() => setDetailsExpanded((value) => !value)}
                            className="flex w-full items-center gap-1.5 rounded px-1.5 py-1 text-left text-[11px] font-medium text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
                            aria-expanded={detailsExpanded}
                            data-testid="acp-outcome-details-toggle"
                          >
                            {detailsExpanded ? (
                              <ChevronDown className="h-3.5 w-3.5 shrink-0" />
                            ) : (
                              <ChevronRight className="h-3.5 w-3.5 shrink-0" />
                            )}
                            <Code2 className="h-3.5 w-3.5 shrink-0" />
                            {lt("实现细节（")}{detailOutcomes.length}{lt("）")}
                            <span className="ml-auto text-[10px] font-normal text-muted-foreground/80">
                              {lt("代码 / 资产改动")}
                            </span>
                          </button>
                          {detailsExpanded ? (
                            <div className="mt-1.5 space-y-3" data-testid="acp-outcome-details">
                              {renderGroups(detailGroups)}
                            </div>
                          ) : null}
                        </div>
                      ) : null}
                    </>
                  ) : (
                    renderGroups(groups)
                  )}
                </div>
                {outcomesLoading ? (
                  <div className="flex items-center justify-center gap-1.5 pt-1 text-[10px] text-muted-foreground">
                    <Loader2 className="h-3 w-3 animate-spin" /> {lt("正在刷新…")}
                  </div>
                ) : null}
                {generatedLabel ? (
                  <div className="pt-0.5 text-center text-[10px] text-muted-foreground/80">{generatedLabel}</div>
                ) : null}
                  </>
                )}
              </>
            )
          ) : null}
        </div>
      </div>
    );
  };

  const currentViewerOutcome = outcomeViewer
    ? (outcomesData?.outcomes.find((item) => item.id === outcomeViewer.outcome.id) ?? outcomeViewer.outcome)
    : null;

  const renderOutcomeViewer = () => {
    if (!outcomeViewer || !currentViewerOutcome) return null;
    const viewerPath =
      currentViewerOutcome.path ||
      (outcomeViewer.kind === "memory" ? lt("工具写入记录") : currentViewerOutcome.artifactKey || "");
    const viewerDiff = currentViewerOutcome.diff ?? currentViewerOutcome.occurrences[0]?.diff;
    const viewerTitle =
      outcomeViewer.kind === "document"
        ? lt("文档预览")
        : outcomeViewer.kind === "dashboard"
          ? lt("看板预览")
          : outcomeViewer.kind === "memory"
            ? lt("记忆内容")
            : lt("规则变更");
    const renderViewerBody = () => {
      if (outcomeViewer.loading) {
        return (
          <div className="flex items-center gap-1.5 text-xs text-muted-foreground" data-testid="acp-outcome-viewer-loading">
            <Loader2 className="h-3.5 w-3.5 animate-spin" /> {lt("正在读取文件…")}
          </div>
        );
      }
      if (outcomeViewer.error) {
        return (
          <div
            className="rounded-md border border-destructive/40 bg-destructive/5 p-2 text-[11px] leading-relaxed text-destructive"
            role="alert"
            data-testid="acp-outcome-viewer-error"
          >
            {outcomeViewer.error}
          </div>
        );
      }
      if (outcomeViewer.kind === "rule") {
        if (viewerDiff) {
          const rows = buildDiffRows(viewerDiff.oldText, viewerDiff.newText);
          return (
            <div className="space-y-1.5" data-testid="acp-outcome-rule-diff">
              {viewerDiff.truncated ? (
                <div className="text-[10px] leading-snug text-amber-700">{lt("diff 过大，仅显示前 12000 字符。")}</div>
              ) : null}
              <div className="overflow-auto rounded-md border border-border/70 bg-background/80 font-mono text-[11px] leading-relaxed">
                {rows.length === 0 ? (
                  <div className="p-2 text-muted-foreground">{lt("（无内容差异）")}</div>
                ) : (
                  rows.map((row) => (
                    <div
                      key={row.id}
                      data-diff-kind={row.kind}
                      className={`whitespace-pre-wrap break-words px-2 py-0.5 ${
                        row.kind === "add"
                          ? "bg-emerald-500/10 text-emerald-700"
                          : row.kind === "del"
                            ? "bg-destructive/10 text-destructive"
                            : "text-muted-foreground"
                      }`}
                    >
                      <span className="mr-1 select-none opacity-60">
                        {row.kind === "add" ? "+" : row.kind === "del" ? "-" : " "}
                      </span>
                      {row.text || " "}
                    </div>
                  ))
                )}
              </div>
            </div>
          );
        }
        if (outcomeViewer.text) {
          return (
            <div data-testid="acp-outcome-rule-file">
              <div className="mb-1 text-[10px] text-muted-foreground">{lt("无 diff 记录，以下为当前文件内容")}</div>
              <pre className="overflow-auto whitespace-pre-wrap break-words rounded-md border border-border/70 bg-background/80 p-2 font-mono text-[11px] leading-relaxed">
                {outcomeViewer.text}
              </pre>
            </div>
          );
        }
        return (
          <div className="text-xs text-muted-foreground" data-testid="acp-outcome-rule-file">
            {lt("没有可显示的规则变更内容")}
          </div>
        );
      }
      if (outcomeViewer.kind === "memory") {
        return (
          <div className="space-y-1.5" data-testid="acp-outcome-memory-preview">
            <div className="rounded-md border border-border/70 bg-background/80 p-2.5 text-[12px] leading-relaxed [&_h1]:text-base [&_h2]:text-sm [&_h3]:text-xs">
              {outcomeViewer.text ? (
                <StreamingMarkdown text={outcomeViewer.text} />
              ) : (
                <div className="text-xs text-muted-foreground">{lt("（空内容）")}</div>
              )}
            </div>
            {currentViewerOutcome.memoryContentTruncated && !currentViewerOutcome.path ? (
              <div className="text-[10px] leading-snug text-amber-700" data-testid="acp-outcome-memory-truncated">
                {lt("记忆正文超过 4000 字符，仅显示前 4000 字符。")}
              </div>
            ) : null}
            {!currentViewerOutcome.path ? (
              <div className="text-[10px] leading-snug text-muted-foreground">{lt("来自工具写入记录，无对应文件路径。")}</div>
            ) : null}
          </div>
        );
      }
      if (outcomeViewer.kind === "document") {
        return (
          <div
            className="rounded-md border border-border/70 bg-background/80 p-2.5 text-[12px] leading-relaxed [&_h1]:text-base [&_h2]:text-sm [&_h3]:text-xs"
            data-testid="acp-outcome-document-preview"
          >
            {outcomeViewer.text ? (
              <StreamingMarkdown text={outcomeViewer.text} />
            ) : (
              <div className="text-xs text-muted-foreground">{lt("（空文件）")}</div>
            )}
          </div>
        );
      }
      const isHtml = Boolean(
        outcomeViewer.mime?.toLowerCase().includes("text/html") ||
          /\.html?$/i.test(viewerPath) ||
          /^\s*(?:<!doctype html|<html[\s>])/i.test(outcomeViewer.text),
      );
      if (isHtml) {
        return (
          <div className="space-y-1.5" data-testid="acp-outcome-dashboard-preview">
            <iframe
              title={currentViewerOutcome.title || lt("看板预览")}
              sandbox="allow-scripts"
              srcDoc={outcomeViewer.text}
              className="h-[440px] w-full rounded-md border border-border bg-white"
              data-testid="acp-outcome-dashboard-frame"
            />
            <div className="text-[10px] leading-snug text-muted-foreground">
              {lt("HTML 看板在 sandbox iframe 中渲染（允许脚本，不允许访问当前页面）。")}
            </div>
          </div>
        );
      }
      let displayText = outcomeViewer.text;
      if (outcomeViewer.mime?.toLowerCase().includes("json") || /\.json$/i.test(viewerPath)) {
        try {
          displayText = JSON.stringify(JSON.parse(outcomeViewer.text), null, 2);
        } catch {
          /* keep raw text */
        }
      }
      return (
        <pre
          className="overflow-auto whitespace-pre-wrap break-words rounded-md border border-border/70 bg-background/80 p-2 font-mono text-[11px] leading-relaxed"
          data-testid="acp-outcome-dashboard-preview"
        >
          {displayText || lt("（空文件）")}
        </pre>
      );
    };
    return (
      <div
        className="absolute inset-0 z-50 flex flex-col overflow-hidden rounded-xl border border-border bg-background shadow-xl"
        data-testid="acp-outcome-viewer"
        data-viewer-kind={outcomeViewer.kind}
      >
        <div className="flex items-start justify-between gap-2 border-b border-border p-2.5">
          <div className="min-w-0">
            <div className="text-xs font-semibold text-foreground">{viewerTitle}</div>
            <div className="mt-0.5 truncate text-[11px] text-foreground/80" title={currentViewerOutcome.title}>
              {currentViewerOutcome.title}
            </div>
            <div className="mt-0.5 truncate font-mono text-[10px] text-muted-foreground" title={viewerPath}>
              {viewerPath}
            </div>
          </div>
          <button
            type="button"
            onClick={closeOutcomeViewer}
            className="shrink-0 rounded p-1 text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
            title={lt("关闭预览")}
            aria-label={lt("关闭预览")}
            data-testid="acp-outcome-viewer-close"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
        <div className="min-h-0 flex-1 overflow-auto p-3" data-testid="acp-outcome-viewer-body">
          {renderViewerBody()}
        </div>
        {outcomeViewer.kind === "rule" ? (
          <div className="space-y-1 border-t border-border p-2.5">
            <div className="flex items-center gap-1.5">
              <span
                className={`inline-flex shrink-0 items-center gap-0.5 rounded-full px-1.5 py-0.5 text-[10px] font-medium leading-none ${OUTCOME_STATUS_META[outcomeDisplayStatus(currentViewerOutcome)].className}`}
                data-testid="acp-outcome-viewer-rule-status"
                data-display-status={outcomeDisplayStatus(currentViewerOutcome)}
              >
                {lt(OUTCOME_STATUS_META[outcomeDisplayStatus(currentViewerOutcome)].label)}
              </span>
              <span className="min-w-0 flex-1 text-[10px] leading-snug text-muted-foreground">
                {ruleStatusText(currentViewerOutcome)}
              </span>
            </div>
            <input
              value={outcomeReviewNote}
              onChange={(event) => setOutcomeReviewNote(event.target.value)}
              maxLength={500}
              placeholder={lt("审阅备注（可选，随确认/驳回一并记录）")}
              className="w-full rounded-md border border-border bg-background px-2 py-1 text-[11px] text-foreground placeholder:text-muted-foreground/70 focus:border-primary/40 focus:outline-none"
              aria-label={lt("审阅备注")}
              data-testid="acp-outcome-review-note"
            />
            {renderRuleActions(currentViewerOutcome, "viewer")}
            {ruleReviewError ? (
              <div className="text-[10px] text-destructive" role="alert" data-testid="acp-outcome-viewer-review-error">
                {ruleReviewError}
              </div>
            ) : null}
            {rulePublishError && rulePublishErrorTarget === currentViewerOutcome.id ? (
              <div className="text-[10px] text-destructive" role="alert" data-testid="acp-outcome-viewer-publish-error">
                {rulePublishError}
              </div>
            ) : null}
          </div>
        ) : null}
      </div>
    );
  };

  const renderOutcomeRunner = () => {
    if (!outcomeRunner) return null;
    const running = outcomeRunner.status === "running";
    const statusText =
      running
        ? lt("运行中")
        : outcomeRunner.status === "done"
          ? lt("通过")
          : outcomeRunner.status === "failed"
            ? lt("失败")
            : lt("出错");
    return (
      <div
        className="absolute inset-0 z-50 flex flex-col overflow-hidden rounded-xl border border-border bg-background shadow-xl"
        data-testid="acp-outcome-runner"
        data-status={outcomeRunner.status}
      >
        <div className="flex items-start justify-between gap-2 border-b border-border p-2.5">
          <div className="min-w-0">
            <div className="text-xs font-semibold text-foreground">{lt("重跑验证")}</div>
            <div className="mt-0.5 truncate text-[11px] text-foreground/80" title={outcomeRunner.title}>
              {outcomeRunner.title}
            </div>
          </div>
          <button
            type="button"
            onClick={closeOutcomeRunner}
            className="shrink-0 rounded p-1 text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
            title={lt("关闭并取消运行")}
            aria-label={lt("关闭并取消运行")}
            data-testid="acp-outcome-runner-close"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
        <div className="min-h-0 flex-1 space-y-3 overflow-auto p-3 text-[11px]">
          <div>
            <div className="mb-1 text-[10px] font-medium text-muted-foreground">{lt("命令")}</div>
            <div
              className="break-all rounded-md border border-border/70 bg-muted/30 px-2 py-1.5 font-mono text-[11px] leading-relaxed text-foreground"
              data-testid="acp-outcome-runner-command"
            >
              {outcomeRunner.command}
            </div>
          </div>
          {outcomeRunner.recordedEvidence ? (
            <div
              className="break-words rounded-md border border-border/70 bg-muted/20 px-2 py-1.5 text-[10px] leading-relaxed text-muted-foreground"
              data-testid="acp-outcome-runner-recorded"
            >
              {lt("上次记录：")}{outcomeRunner.recordedEvidence}
            </div>
          ) : null}
          {outcomeRunner.recordedOutput ? (
            <div>
              <div className="mb-1 text-[10px] font-medium text-muted-foreground">
                {lt("上次记录的输出")}{outcomeRunner.recordedOutputTruncated ? lt("（已截断）") : ""}
              </div>
              <pre
                className="max-h-[180px] overflow-auto whitespace-pre-wrap break-words rounded-md border border-border/70 bg-muted/20 p-2 font-mono text-[10px] leading-relaxed text-muted-foreground"
                data-testid="acp-outcome-runner-recorded-output"
              >
                {outcomeRunner.recordedOutput}
              </pre>
            </div>
          ) : null}
          <div>
            <div className="mb-1 flex items-center gap-1.5 text-[10px] font-medium text-muted-foreground">
              {lt("本次重跑")}
              <span
                className={`inline-flex items-center gap-0.5 rounded-full px-1.5 py-0.5 text-[10px] font-medium leading-none ${
                  running
                    ? "bg-sky-500/10 text-sky-700"
                    : outcomeRunner.status === "done"
                      ? "bg-emerald-500/10 text-emerald-700"
                      : "bg-destructive/10 text-destructive"
                }`}
                data-testid="acp-outcome-runner-status"
              >
                {running ? <Loader2 className="h-3 w-3 animate-spin" /> : null}
                {statusText}
              </span>
            </div>
            {outcomeRunner.error ? (
              <div
                className="mb-1.5 rounded-md border border-destructive/40 bg-destructive/5 p-2 text-[10px] leading-relaxed text-destructive"
                role="alert"
                data-testid="acp-outcome-runner-error"
              >
                {outcomeRunner.error}
              </div>
            ) : null}
            <pre
              className="min-h-[80px] overflow-auto whitespace-pre-wrap break-words rounded-md border border-border/70 bg-background/80 p-2 font-mono text-[11px] leading-relaxed text-foreground"
              data-testid="acp-outcome-runner-output"
            >
              {outcomeRunner.output || (running ? lt("等待输出…") : lt("（无输出）"))}
            </pre>
            {!running && outcomeRunner.status !== "error" ? (
              <div
                className="mt-1.5 text-[10px] text-muted-foreground"
                data-testid="acp-outcome-runner-exit"
              >
                {outcomeRunner.exitCode === null ? lt("退出码未返回") : ltFmt("退出码 {{0}}", [outcomeRunner.exitCode])}
                {outcomeRunner.durationMs !== null ? ltFmt(" · 耗时 {{0}}", [formatDurationMs(outcomeRunner.durationMs)]) : ""}
              </div>
            ) : null}
          </div>
        </div>
      </div>
    );
  };

  const tabClass = (active: boolean) =>
    `inline-flex items-center gap-1 whitespace-nowrap rounded-md px-1.5 py-1 text-xs transition-colors ${
      active ? "bg-primary/10 font-medium text-primary" : "text-muted-foreground hover:bg-muted hover:text-foreground"
    }`;

  return (
    <aside
      className="relative flex max-w-[80vw] shrink-0 flex-col rounded-xl border border-border bg-card"
      style={{ width: panelWidth }}
      data-testid="acp-workspace-panel"
    >
      <div
        role="separator"
        aria-orientation="vertical"
        aria-label={lt("调整工作区宽度")}
        aria-valuemin={WORKSPACE_WIDTH_MIN}
        aria-valuemax={WORKSPACE_WIDTH_MAX}
        aria-valuenow={panelWidth}
        tabIndex={0}
        onPointerDown={handleResizePointerDown}
        onKeyDown={handleResizeKeyDown}
        onDoubleClick={() => setPanelWidth(WORKSPACE_WIDTH_DEFAULT)}
        className="group absolute inset-y-0 left-0 z-30 w-2 -translate-x-1/2 cursor-col-resize touch-none focus:outline-none"
        title={lt("拖动调整宽度，双击恢复默认")}
        data-testid="acp-workspace-resize"
      >
        <div className="mx-auto h-full w-px bg-transparent transition-colors group-hover:bg-primary/50 group-focus-visible:bg-primary" />
      </div>
      <div className="flex items-start justify-between gap-2 border-b border-border p-2.5">
        <div className="min-w-0">
          <div className="text-sm font-semibold">{tab === "outcomes" ? lt("对话产出") : lt("工作区")}</div>
          <div className="truncate font-mono text-[10px] text-muted-foreground" title={cwd}>
            {cwd}
          </div>
        </div>
        <button
          type="button"
          onClick={handleRequestClose}
          className="shrink-0 rounded p-1 text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
          title={lt("收起工作区")}
          aria-label={lt("收起工作区")}
          data-testid="acp-workspace-close"
        >
          <X className="h-3.5 w-3.5" />
        </button>
      </div>
      <div className="flex items-center gap-0.5 overflow-x-auto border-b border-border px-1.5 py-1.5" role="tablist">
        <button
          type="button"
          role="tab"
          aria-selected={tab === "outcomes"}
          onClick={() => setTab("outcomes")}
          className={tabClass(tab === "outcomes")}
          data-testid="acp-workspace-tab-outcomes"
        >
          <Sparkles className="h-3.5 w-3.5" />
          {lt("产出")}
          {outcomesData && outcomesData.outcomes.length > 0 ? (
            <span className="rounded-full bg-muted px-1.5 text-[10px] text-muted-foreground">
              {outcomesData.outcomes.length}
            </span>
          ) : null}
        </button>
        <span className="mx-0.5 h-4 w-px shrink-0 bg-border" aria-hidden />
        <span className="shrink-0 px-0.5 text-[10px] text-muted-foreground/70" aria-hidden>
          {lt("底层")}
        </span>
        <button
          type="button"
          role="tab"
          aria-selected={tab === "files"}
          onClick={() => setTab("files")}
          className={tabClass(tab === "files")}
          data-testid="acp-workspace-tab-files"
        >
          <Folder className="h-3.5 w-3.5" />
          {lt("文件")}
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={tab === "git"}
          onClick={() => setTab("git")}
          className={tabClass(tab === "git")}
          data-testid="acp-workspace-tab-git"
        >
          <GitBranch className="h-3.5 w-3.5" />
          Git
          {git?.isRepo && (git.files?.length ?? 0) > 0 ? (
            <span className="rounded-full bg-muted px-1.5 text-[10px] text-muted-foreground">{git.files?.length}</span>
          ) : null}
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={tab === "terminal"}
          onClick={() => {
            setTab("terminal");
            setTerminalVisited(true);
          }}
          className={tabClass(tab === "terminal")}
          data-testid="acp-workspace-tab-terminal"
        >
          <Terminal className="h-3.5 w-3.5" />
          {lt("终端")}
        </button>
      </div>
      {notice ? (
        <div
          className="flex items-start justify-between gap-2 border-b border-border bg-muted/40 px-2.5 py-1.5 text-[11px] text-foreground"
          data-testid="acp-workspace-notice"
          role="status"
        >
          <span className="min-w-0 break-words">{notice}</span>
          <button
            type="button"
            onClick={() => setNotice(null)}
            className="shrink-0 underline opacity-70 hover:opacity-100"
            aria-label={lt("关闭提示")}
          >
            {lt("关闭")}
          </button>
        </div>
      ) : null}
      <div className="min-h-0 flex-1 overflow-hidden">
        <div className={tab === "outcomes" ? "h-full" : "hidden"}>{renderOutcomesTab()}</div>
        <div className={tab === "files" ? "h-full" : "hidden"}>{renderFilesTab()}</div>
        <div className={tab === "git" ? "h-full" : "hidden"}>{renderGitTab()}</div>
        {terminalVisited ? (
          <div className={tab === "terminal" ? "h-full" : "hidden"}>
            <Suspense fallback={<div className="flex h-full items-center justify-center text-xs text-muted-foreground">{lt("正在加载终端…")}</div>}>
              <WorkspaceTerminal key={cwd} cwd={cwd} active={tab === "terminal"} />
            </Suspense>
          </div>
        ) : null}
      </div>
      {pendingLeave ? (
        <div
          className="absolute inset-0 z-40 flex items-center justify-center rounded-xl bg-background/90 p-4 backdrop-blur-sm"
          role="alertdialog"
          aria-modal="true"
          aria-label={lt("未保存的修改")}
          data-testid="acp-discard-overlay"
        >
          <div className="w-full max-w-[260px] rounded-lg border border-border bg-card p-3 shadow-lg">
            <div className="text-xs font-semibold text-foreground">{lt("有未保存的修改")}</div>
            <p className="mt-1 break-words text-[11px] leading-relaxed text-muted-foreground">
              {pendingLeave.action === "open"
                ? ltFmt("打开 {{0}} 将丢弃当前文件未保存的修改。", [pendingLeave.filePath])
                : pendingLeave.action === "back"
                  ? lt("返回文件树将丢弃当前文件未保存的修改。")
                  : lt("收起工作区将丢弃当前文件未保存的修改。")}
            </p>
            <div className="mt-3 flex items-center justify-end gap-1.5">
              <button
                type="button"
                onClick={cancelPendingLeave}
                className="rounded-md border border-border px-2.5 py-1 text-[11px] text-foreground hover:bg-muted"
                data-testid="acp-discard-cancel"
              >
                {lt("继续编辑")}
              </button>
              <button
                type="button"
                onClick={confirmPendingLeave}
                className="rounded-md bg-destructive px-2.5 py-1 text-[11px] font-medium text-destructive-foreground hover:opacity-90"
                data-testid="acp-discard-confirm"
              >
                {lt("放弃修改")}
              </button>
            </div>
          </div>
        </div>
      ) : null}
      {renderOutcomeViewer()}
      {renderOutcomeRunner()}
    </aside>
  );
}
