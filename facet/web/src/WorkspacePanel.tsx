// ── Facet workspace panel — file tree/editor, Git, command terminal ───────────
//
// Right-side drawer of #/chat, aligned with Orca's workspace surface. Every API
// call carries the active cwd; the backend resolves paths inside that root and
// streams terminal output over the same SSE framing as ACP turns.

import { useCallback, useEffect, useRef, useState } from "react";
import {
  ArrowLeft,
  ChevronDown,
  ChevronRight,
  CircleAlert,
  File,
  FileText,
  Folder,
  FolderOpen,
  GitBranch,
  Loader2,
  Minus,
  Play,
  Plus,
  RefreshCw,
  Save,
  Square,
  Terminal,
  X,
} from "lucide-react";
import {
  cancelAcpExec,
  commitAcpGit,
  getAcpGitDiff,
  getAcpGitStatus,
  getAcpWorkspaceTree,
  readAcpWorkspaceFile,
  saveAcpWorkspaceFile,
  stageAcpGitPaths,
  streamAcpExec,
  type AcpGitDiffResponse,
  type AcpGitFile,
  type AcpGitStatus,
  type AcpWorkspaceFileInfo,
  type AcpWorkspaceTreeEntry,
} from "./lib/acp-chat-client";

export interface WorkspacePanelProps {
  cwd: string;
  onClose: () => void;
}

type WorkspaceTab = "files" | "git" | "terminal";

interface TerminalLine {
  id: number;
  stream: "cmd" | "stdout" | "stderr";
  text: string;
}

interface TerminalRun {
  id: string;
  command: string;
  lines: TerminalLine[];
  status: "running" | "done" | "error" | "cancelled";
  exitCode?: number | null;
  durationMs?: number;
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

export function WorkspacePanel({ cwd, onClose }: WorkspacePanelProps) {
  const [tab, setTab] = useState<WorkspaceTab>("files");
  const [notice, setNotice] = useState<string | null>(null);

  // ── Files state ─────────────────────────────────────────────────────────
  const [rootEntries, setRootEntries] = useState<AcpWorkspaceTreeEntry[]>([]);
  const [children, setChildren] = useState<Record<string, AcpWorkspaceTreeEntry[]>>({});
  const [expanded, setExpanded] = useState<Set<string>>(() => new Set());
  const [treeLoading, setTreeLoading] = useState(false);
  const [treeError, setTreeError] = useState<string | null>(null);
  const [openFile, setOpenFile] = useState<AcpWorkspaceFileInfo | null>(null);
  const [fileCwd, setFileCwd] = useState(cwd);
  const [editorText, setEditorText] = useState("");
  const [fileLoading, setFileLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [fileConflict, setFileConflict] = useState(false);

  // ── Git state ───────────────────────────────────────────────────────────
  const [git, setGit] = useState<AcpGitStatus | null>(null);
  const [gitLoading, setGitLoading] = useState(false);
  const [gitBusy, setGitBusy] = useState<string | null>(null);
  const [gitDiff, setGitDiff] = useState<{ path: string; data: AcpGitDiffResponse } | null>(null);
  const [diffLoading, setDiffLoading] = useState<string | null>(null);
  const [commitMessage, setCommitMessage] = useState("");

  // ── Terminal state ──────────────────────────────────────────────────────
  const [terminalRuns, setTerminalRuns] = useState<TerminalRun[]>([]);
  const [terminalCommand, setTerminalCommand] = useState("");
  const [activeRunId, setActiveRunId] = useState<string | null>(null);
  const [activeServerRunId, setActiveServerRunId] = useState<string | null>(null);
  const terminalAbortRef = useRef<AbortController | null>(null);
  const terminalOutputRef = useRef<HTMLDivElement | null>(null);
  const terminalHistoryRef = useRef<string[]>([]);
  const terminalHistoryIndexRef = useRef(-1);
  const stopRequestedRef = useRef(false);
  const lineSeqRef = useRef(0);
  const runSeqRef = useRef(0);

  // ── Load file tree for the current cwd ──────────────────────────────────
  const loadTree = useCallback(
    async (dirPath: string) => {
      if (!cwd.trim()) return;
      if (!dirPath) setTreeLoading(true);
      try {
        const result = await getAcpWorkspaceTree(cwd, dirPath);
        if (dirPath === "") {
          setRootEntries(result.entries);
          setTreeError(null);
        } else {
          setChildren((prev) => ({ ...prev, [dirPath]: result.entries }));
        }
      } catch (err) {
        if (dirPath === "") setTreeError(errorText(err));
        else setNotice(errorText(err));
      } finally {
        if (!dirPath) setTreeLoading(false);
      }
    },
    [cwd],
  );

  // Reset everything when the workspace directory changes.
  useEffect(() => {
    terminalAbortRef.current?.abort();
    terminalAbortRef.current = null;
    setOpenFile(null);
    setFileCwd(cwd);
    setEditorText("");
    setFileConflict(false);
    setChildren({});
    setExpanded(new Set());
    setGit(null);
    setGitDiff(null);
    setDiffLoading(null);
    setCommitMessage("");
    setTerminalRuns([]);
    setTerminalCommand("");
    setActiveRunId(null);
    setActiveServerRunId(null);
    setNotice(null);
    void loadTree("");
  }, [cwd, loadTree]);

  useEffect(() => {
    return () => {
      terminalAbortRef.current?.abort();
    };
  }, []);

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

  const handleOpenFile = async (filePath: string, originCwd = cwd) => {
    setFileLoading(true);
    setNotice(null);
    setFileConflict(false);
    try {
      const info = await readAcpWorkspaceFile(originCwd, filePath);
      setOpenFile(info);
      setFileCwd(originCwd);
      setEditorText(info.kind === "text" ? (info.text ?? "") : "");
    } catch (err) {
      setNotice(errorText(err));
    } finally {
      setFileLoading(false);
    }
  };

  const handleReloadFile = async () => {
    if (!openFile) return;
    await handleOpenFile(openFile.path, fileCwd);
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

  // ── Git interactions ────────────────────────────────────────────────────
  const loadGit = useCallback(async () => {
    if (!cwd.trim()) return;
    setGitLoading(true);
    try {
      const status = await getAcpGitStatus(cwd);
      setGit(status);
    } catch (err) {
      setNotice(errorText(err));
    } finally {
      setGitLoading(false);
    }
  }, [cwd]);

  useEffect(() => {
    if (tab === "git" && !git && !gitLoading) void loadGit();
  }, [tab, git, gitLoading, loadGit]);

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
      setNotice("请填写提交信息");
      return;
    }
    setGitBusy("__commit__");
    setNotice(null);
    try {
      const result = await commitAcpGit(cwd, message);
      setGit(result.status);
      setCommitMessage("");
      setGitDiff(null);
      setNotice(`已提交 ${result.commit.hash} · ${result.commit.subject}`);
    } catch (err) {
      setNotice(errorText(err));
    } finally {
      setGitBusy(null);
    }
  };

  // ── Terminal interactions ───────────────────────────────────────────────
  useEffect(() => {
    if (tab !== "terminal" || terminalRuns.length === 0) return;
    const el = terminalOutputRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [tab, terminalRuns]);

  const handleRunCommand = async () => {
    const command = terminalCommand.trim();
    if (!command || activeRunId) return;
    runSeqRef.current += 1;
    const localId = `run-${runSeqRef.current}`;
    lineSeqRef.current += 1;
    const cmdLine: TerminalLine = { id: lineSeqRef.current, stream: "cmd", text: `$ ${command}` };
    setTerminalRuns((prev) => [...prev, { id: localId, command, lines: [cmdLine], status: "running" }]);
    setTerminalCommand("");
    terminalHistoryRef.current = [command, ...terminalHistoryRef.current].slice(0, 60);
    terminalHistoryIndexRef.current = -1;
    setActiveRunId(localId);
    setActiveServerRunId(null);
    stopRequestedRef.current = false;
    const controller = new AbortController();
    terminalAbortRef.current = controller;

    const appendChunk = (stream: "stdout" | "stderr", text: string) => {
      lineSeqRef.current += 1;
      const line: TerminalLine = { id: lineSeqRef.current, stream, text };
      setTerminalRuns((prev) =>
        prev.map((run) => (run.id === localId ? { ...run, lines: [...run.lines, line] } : run)),
      );
    };

    try {
      for await (const ev of streamAcpExec(cwd, command, controller.signal)) {
        if (ev.event === "start") {
          const serverId = typeof ev.data.runId === "string" ? ev.data.runId : null;
          setActiveServerRunId(serverId);
        } else if (ev.event === "stdout" || ev.event === "stderr") {
          appendChunk(ev.event, String(ev.data.text ?? ""));
        } else if (ev.event === "error") {
          appendChunk("stderr", `${String(ev.data.message ?? "执行失败")}\n`);
        } else if (ev.event === "exit") {
          const exitCode = typeof ev.data.exitCode === "number" ? ev.data.exitCode : null;
          const durationMs = typeof ev.data.durationMs === "number" ? ev.data.durationMs : undefined;
          const cancelled = stopRequestedRef.current || controller.signal.aborted;
          setTerminalRuns((prev) =>
            prev.map((run) =>
              run.id === localId
                ? {
                    ...run,
                    status: cancelled ? "cancelled" : exitCode === 0 ? "done" : "error",
                    exitCode,
                    durationMs,
                  }
                : run,
            ),
          );
        }
      }
    } catch (err) {
      if (controller.signal.aborted) {
        setTerminalRuns((prev) =>
          prev.map((run) => (run.id === localId && run.status === "running" ? { ...run, status: "cancelled" } : run)),
        );
      } else {
        appendChunk("stderr", `${errorText(err)}\n`);
        setTerminalRuns((prev) =>
          prev.map((run) => (run.id === localId ? { ...run, status: "error" } : run)),
        );
      }
    } finally {
      if (terminalAbortRef.current === controller) terminalAbortRef.current = null;
      stopRequestedRef.current = false;
      setActiveRunId(null);
      setActiveServerRunId(null);
    }
  };

  const handleStopCommand = async () => {
    stopRequestedRef.current = true;
    const serverId = activeServerRunId;
    if (serverId) {
      try {
        await cancelAcpExec(serverId);
      } catch {
        /* closing the stream below also stops the child */
      }
    }
    terminalAbortRef.current?.abort();
  };

  const renderTreeEntries = (entries: AcpWorkspaceTreeEntry[], depth: number) =>
    entries.map((entry) => {
      const isDir = entry.kind === "dir";
      const isExpanded = expanded.has(entry.path);
      return (
        <div key={entry.path} data-testid="acp-workspace-tree-node" data-path={entry.path}>
          <button
            type="button"
            onClick={() => (isDir ? handleToggleDir(entry.path) : void handleOpenFile(entry.path))}
            className="flex w-full items-center gap-1 rounded px-1 py-0.5 text-left text-xs text-foreground transition-colors hover:bg-muted"
            style={{ paddingLeft: `${6 + depth * 12}px` }}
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
            {isDir ? (
              isExpanded ? (
                <FolderOpen className="h-3.5 w-3.5 shrink-0 text-amber-600" aria-hidden />
              ) : (
                <Folder className="h-3.5 w-3.5 shrink-0 text-amber-600" aria-hidden />
              )
            ) : (
              <FileText className="h-3.5 w-3.5 shrink-0 text-muted-foreground" aria-hidden />
            )}
            <span className="min-w-0 flex-1 truncate">{entry.name}</span>
            {!isDir && entry.size !== null ? (
              <span className="shrink-0 text-[10px] text-muted-foreground">{formatBytes(entry.size)}</span>
            ) : null}
          </button>
          {isDir && isExpanded ? (
            <div>
              {children[entry.path] ? (
                renderTreeEntries(children[entry.path], depth + 1)
              ) : (
                <div
                  className="flex items-center gap-1 px-2 py-0.5 text-[11px] text-muted-foreground"
                  style={{ paddingLeft: `${20 + depth * 12}px` }}
                >
                  <Loader2 className="h-3 w-3 animate-spin" /> 加载中…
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
          <Loader2 className="h-3.5 w-3.5 animate-spin" /> 正在读取文件…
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
              onClick={() => {
                setOpenFile(null);
                setNotice(null);
                setFileConflict(false);
              }}
              className="rounded p-1 text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
              title="返回文件树"
              aria-label="返回文件树"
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
            {dirty ? <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-amber-500" title="未保存" /> : null}
            {isText ? (
              <button
                type="button"
                onClick={() => void handleSaveFile()}
                disabled={!dirty || saving}
                className="inline-flex shrink-0 items-center gap-1 rounded-md bg-primary px-2 py-1 text-[11px] font-medium text-primary-foreground transition-opacity hover:opacity-90 disabled:opacity-40"
                data-testid="acp-file-save"
                title="保存（⌘/Ctrl+S）"
              >
                {saving ? <Loader2 className="h-3 w-3 animate-spin" /> : <Save className="h-3 w-3" />}
                保存
              </button>
            ) : null}
          </div>
          {fileConflict ? (
            <div
              className="flex items-center justify-between gap-2 border-b border-amber-500/40 bg-amber-500/10 px-2 py-1.5 text-[11px] text-amber-700"
              data-testid="acp-file-conflict"
            >
              <span className="min-w-0">文件已被其他操作修改，当前编辑内容尚未保存。</span>
              <button
                type="button"
                onClick={() => void handleReloadFile()}
                className="shrink-0 rounded border border-amber-600/40 px-1.5 py-0.5 hover:bg-amber-500/10"
                data-testid="acp-file-reload"
              >
                重新加载
              </button>
            </div>
          ) : null}
          {isText ? (
            <textarea
              className="min-h-0 flex-1 resize-none bg-background p-2.5 font-mono text-xs leading-relaxed text-foreground outline-none"
              value={editorText}
              onChange={(e) => setEditorText(e.target.value)}
              onKeyDown={(e) => {
                if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "s") {
                  e.preventDefault();
                  void handleSaveFile();
                }
              }}
              spellCheck={false}
              data-testid="acp-file-editor"
              aria-label={`编辑 ${openFile.path}`}
            />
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
                  文件 {formatBytes(openFile.size)} 超过在线编辑上限（{formatBytes(openFile.maxBytes ?? 0)}），
                  请在终端中处理。
                </span>
              ) : (
                <span>二进制文件（{openFile.mime || "未知类型"}），暂不支持在线预览。</span>
              )}
            </div>
          )}
        </div>
      );
    }
    return (
      <div className="flex h-full min-h-0 flex-col">
        <div className="flex items-center justify-between gap-2 border-b border-border/70 px-2 py-1.5">
          <span className="truncate text-[11px] text-muted-foreground" title={cwd}>
            文件 · {cwd}
          </span>
          <button
            type="button"
            onClick={() => void loadTree("")}
            className="shrink-0 rounded p-1 text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
            title="刷新文件树"
            aria-label="刷新文件树"
            data-testid="acp-workspace-refresh"
          >
            <RefreshCw className={`h-3 w-3 ${treeLoading ? "animate-spin" : ""}`} />
          </button>
        </div>
        <div className="min-h-0 flex-1 overflow-auto p-1.5" data-testid="acp-workspace-tree">
          {treeError ? (
            <div className="p-3 text-xs text-destructive" data-testid="acp-workspace-tree-error">
              {treeError}
            </div>
          ) : treeLoading && rootEntries.length === 0 ? (
            <div className="flex items-center gap-2 p-3 text-xs text-muted-foreground">
              <Loader2 className="h-3.5 w-3.5 animate-spin" /> 加载文件树…
            </div>
          ) : rootEntries.length === 0 ? (
            <div className="p-3 text-xs text-muted-foreground" data-testid="acp-workspace-empty">
              工作区为空。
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
          <Loader2 className="h-3.5 w-3.5 animate-spin" /> 正在检查 Git 状态…
        </div>
      );
    }
    if (!git) {
      return (
        <div className="p-3 text-xs text-muted-foreground">
          尚未加载 Git 状态。
          <button
            type="button"
            onClick={() => void loadGit()}
            className="ml-2 rounded border border-border px-2 py-0.5 hover:bg-muted"
          >
            重新加载
          </button>
        </div>
      );
    }
    if (!git.isRepo) {
      return (
        <div className="flex h-full flex-col items-center justify-center gap-2 p-4 text-center text-xs text-muted-foreground" data-testid="acp-git-not-repo">
          <GitBranch className="h-5 w-5" aria-hidden />
          当前工作目录不是 Git 仓库。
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
            <GitBranch className="h-3.5 w-3.5 shrink-0 text-muted-foreground" aria-hidden />
            <span className="truncate text-xs font-medium" data-testid="acp-git-branch">
              {git.detached ? "detached HEAD" : (git.branch || "未知分支")}
            </span>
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
              onClick={() => void loadGit()}
              className="ml-auto shrink-0 rounded p-1 text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
              title="刷新 Git 状态"
              aria-label="刷新 Git 状态"
              data-testid="acp-git-refresh"
            >
              <RefreshCw className={`h-3 w-3 ${gitLoading ? "animate-spin" : ""}`} />
            </button>
          </div>
          {git.head ? (
            <div className="truncate text-[10px] text-muted-foreground" title={`${git.head.hash} ${git.head.subject}`} data-testid="acp-git-head">
              <span className="font-mono">{git.head.hash}</span> · {git.head.subject}
            </div>
          ) : null}
          <div className="flex items-center justify-between gap-2 text-[11px] text-muted-foreground">
            <span>
              {files.length > 0 ? `${files.length} 项变更` : "工作区干净"}
            </span>
            {hasWorktreeChanges ? (
              <button
                type="button"
                onClick={() => void handleStageAll()}
                disabled={gitBusy !== null}
                className="rounded border border-border px-1.5 py-0.5 text-[10px] text-foreground hover:bg-muted disabled:opacity-50"
                data-testid="acp-git-stage-all"
              >
                全部暂存
              </button>
            ) : null}
          </div>
        </div>

        <div className="min-h-0 flex-1 overflow-auto p-1.5" data-testid="acp-git-files">
          {files.length === 0 ? (
            <div className="p-3 text-xs text-muted-foreground">没有未提交的更改。</div>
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
                        title="暂存此文件"
                        aria-label={`暂存 ${file.path}`}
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
                        title="取消暂存"
                        aria-label={`取消暂存 ${file.path}`}
                        data-testid="acp-git-unstage-btn"
                      >
                        <Minus className="h-3 w-3" />
                      </button>
                    ) : null}
                  </div>
                  {diffOpen ? (
                    <div className="space-y-2 px-1.5 pb-2" data-testid="acp-git-diff">
                      {gitDiff.data.binary ? (
                        <div className="text-[11px] text-muted-foreground">二进制文件，暂无 diff 预览。</div>
                      ) : null}
                      {gitDiff.data.stagedDiff ? (
                        <div>
                          <div className="mb-1 text-[10px] font-medium text-muted-foreground">已暂存</div>
                          <DiffLines text={gitDiff.data.stagedDiff} />
                        </div>
                      ) : null}
                      {gitDiff.data.unstagedDiff ? (
                        <div>
                          {gitDiff.data.stagedDiff ? (
                            <div className="mb-1 text-[10px] font-medium text-muted-foreground">工作区</div>
                          ) : null}
                          <DiffLines text={gitDiff.data.unstagedDiff} />
                        </div>
                      ) : null}
                      {gitDiff.data.untrackedDiff ? (
                        <div>
                          <div className="mb-1 text-[10px] font-medium text-muted-foreground">未跟踪文件</div>
                          <DiffLines text={gitDiff.data.untrackedDiff} />
                        </div>
                      ) : null}
                      {!gitDiff.data.binary &&
                      !gitDiff.data.stagedDiff &&
                      !gitDiff.data.unstagedDiff &&
                      !gitDiff.data.untrackedDiff ? (
                        <div className="text-[11px] text-muted-foreground">没有可显示的差异。</div>
                      ) : null}
                      <div className="flex items-center gap-2 pt-0.5">
                        <button
                          type="button"
                          onClick={() => {
                            const repoCwd = gitDiff.data.repoRoot || cwd;
                            setTab("files");
                            setOpenFile(null);
                            setFileCwd(repoCwd);
                            void handleOpenFile(file.path, repoCwd);
                          }}
                          className="inline-flex items-center gap-1 rounded border border-border px-1.5 py-0.5 text-[10px] text-foreground hover:bg-muted"
                          data-testid="acp-git-open-file"
                        >
                          <File className="h-3 w-3" /> 在编辑器中打开
                        </button>
                      </div>
                    </div>
                  ) : null}
                </div>
              );
            })
          )}
        </div>

        <div className="space-y-1.5 border-t border-border p-2">
          <textarea
            value={commitMessage}
            onChange={(e) => setCommitMessage(e.target.value)}
            placeholder="提交信息（只提交已暂存的更改）"
            rows={2}
            className="w-full resize-none rounded-md border border-border bg-background px-2 py-1.5 text-xs text-foreground outline-none placeholder:text-muted-foreground focus:ring-2 focus:ring-ring"
            data-testid="acp-git-commit-input"
            aria-label="Git 提交信息"
          />
          <button
            type="button"
            onClick={() => void handleCommit()}
            disabled={gitBusy !== null || !commitMessage.trim() || !hasStaged}
            className="flex w-full items-center justify-center gap-1.5 rounded-md bg-primary px-2.5 py-1.5 text-xs font-medium text-primary-foreground transition-opacity hover:opacity-90 disabled:opacity-40"
            data-testid="acp-git-commit-button"
            title={hasStaged ? "提交已暂存的更改" : "先暂存至少一个文件"}
          >
            {gitBusy === "__commit__" ? <Loader2 className="h-3 w-3 animate-spin" /> : <GitBranch className="h-3 w-3" />}
            提交已暂存
          </button>
        </div>
      </div>
    );
  };

  const renderTerminalTab = () => {
    return (
      <div className="flex h-full min-h-0 flex-col" data-testid="acp-terminal">
        <div className="flex items-center justify-between gap-2 border-b border-border/70 px-2 py-1.5">
          <span className="truncate font-mono text-[10px] text-muted-foreground" title={cwd}>
            终端 · {cwd}
          </span>
          <button
            type="button"
            onClick={() => {
              if (activeRunId) return;
              setTerminalRuns([]);
            }}
            disabled={Boolean(activeRunId)}
            className="shrink-0 rounded px-1.5 py-0.5 text-[10px] text-muted-foreground hover:bg-muted hover:text-foreground disabled:opacity-40"
            data-testid="acp-terminal-clear"
          >
            清空
          </button>
        </div>
        <div
          ref={terminalOutputRef}
          className="min-h-0 flex-1 overflow-auto bg-[#0f1117] p-2 font-mono text-[11px] leading-relaxed text-slate-200"
          data-testid="acp-terminal-output"
        >
          {terminalRuns.length === 0 ? (
            <div className="text-slate-400">
              输入命令并回车执行；每条命令从当前工作目录启动，支持流式输出、历史命令与停止。
            </div>
          ) : (
            terminalRuns.map((run) => (
              <div key={run.id} className="mb-2" data-testid="acp-terminal-entry" data-status={run.status}>
                {run.lines.map((line) => (
                  <span
                    key={line.id}
                    className={
                      line.stream === "cmd"
                        ? "block whitespace-pre-wrap break-words text-sky-300"
                        : line.stream === "stderr"
                          ? "whitespace-pre-wrap break-words text-rose-300"
                          : "whitespace-pre-wrap break-words text-slate-200"
                    }
                  >
                    {line.text}
                  </span>
                ))}
                {run.status !== "running" ? (
                  <div
                    className={`mt-1 text-[10px] ${
                      run.status === "done" ? "text-slate-400" : "text-rose-300"
                    }`}
                    data-testid="acp-terminal-status"
                  >
                    {run.status === "done"
                      ? `进程已退出 · exit 0${run.durationMs !== undefined ? ` · ${(run.durationMs / 1000).toFixed(2)}s` : ""}`
                      : run.status === "cancelled"
                        ? "已停止"
                        : `进程已退出 · exit ${run.exitCode ?? "?"}${run.durationMs !== undefined ? ` · ${(run.durationMs / 1000).toFixed(2)}s` : ""}`}
                  </div>
                ) : null}
              </div>
            ))
          )}
        </div>
        <div className="flex items-center gap-1.5 border-t border-border p-2">
          <span className="shrink-0 font-mono text-xs text-muted-foreground">$</span>
          <input
            value={terminalCommand}
            onChange={(e) => setTerminalCommand(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !e.shiftKey) {
                e.preventDefault();
                void handleRunCommand();
              } else if (e.key === "ArrowUp") {
                if (terminalHistoryRef.current.length === 0) return;
                e.preventDefault();
                const next = Math.min(terminalHistoryRef.current.length - 1, terminalHistoryIndexRef.current + 1);
                terminalHistoryIndexRef.current = next;
                setTerminalCommand(terminalHistoryRef.current[next] ?? "");
              } else if (e.key === "ArrowDown") {
                if (terminalHistoryIndexRef.current < 0) return;
                e.preventDefault();
                const next = terminalHistoryIndexRef.current - 1;
                terminalHistoryIndexRef.current = next;
                setTerminalCommand(next >= 0 ? (terminalHistoryRef.current[next] ?? "") : "");
              }
            }}
            placeholder={activeRunId ? "命令执行中…" : "输入命令，Enter 执行"}
            disabled={Boolean(activeRunId)}
            className="h-8 min-w-0 flex-1 rounded-md border border-border bg-background px-2 font-mono text-xs text-foreground outline-none placeholder:text-muted-foreground focus:ring-2 focus:ring-ring disabled:opacity-60"
            data-testid="acp-terminal-input"
            aria-label="终端命令"
          />
          {activeRunId ? (
            <button
              type="button"
              onClick={() => void handleStopCommand()}
              className="inline-flex h-8 shrink-0 items-center gap-1 rounded-md border border-destructive/50 px-2 text-xs font-medium text-destructive hover:bg-destructive/10"
              data-testid="acp-terminal-stop"
              title="停止当前命令"
            >
              <Square className="h-3 w-3" />
              停止
            </button>
          ) : (
            <button
              type="button"
              onClick={() => void handleRunCommand()}
              disabled={!terminalCommand.trim()}
              className="inline-flex h-8 shrink-0 items-center gap-1 rounded-md bg-primary px-2.5 text-xs font-medium text-primary-foreground hover:opacity-90 disabled:opacity-40"
              data-testid="acp-terminal-run"
              title="执行命令（Enter）"
            >
              <Play className="h-3 w-3" />
              执行
            </button>
          )}
        </div>
      </div>
    );
  };

  const tabClass = (active: boolean) =>
    `inline-flex items-center gap-1 rounded-md px-2 py-1 text-xs transition-colors ${
      active ? "bg-primary/10 font-medium text-primary" : "text-muted-foreground hover:bg-muted hover:text-foreground"
    }`;

  return (
    <aside
      className="flex w-[360px] shrink-0 flex-col rounded-xl border border-border bg-card xl:w-[400px]"
      data-testid="acp-workspace-panel"
    >
      <div className="flex items-start justify-between gap-2 border-b border-border p-2.5">
        <div className="min-w-0">
          <div className="text-sm font-semibold">工作区</div>
          <div className="truncate font-mono text-[10px] text-muted-foreground" title={cwd}>
            {cwd}
          </div>
        </div>
        <button
          type="button"
          onClick={onClose}
          className="shrink-0 rounded p-1 text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
          title="收起工作区"
          aria-label="收起工作区"
          data-testid="acp-workspace-close"
        >
          <X className="h-3.5 w-3.5" />
        </button>
      </div>
      <div className="flex items-center gap-1 border-b border-border px-2 py-1.5" role="tablist">
        <button
          type="button"
          role="tab"
          aria-selected={tab === "files"}
          onClick={() => setTab("files")}
          className={tabClass(tab === "files")}
          data-testid="acp-workspace-tab-files"
        >
          <Folder className="h-3.5 w-3.5" />
          文件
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
          onClick={() => setTab("terminal")}
          className={tabClass(tab === "terminal")}
          data-testid="acp-workspace-tab-terminal"
        >
          <Terminal className="h-3.5 w-3.5" />
          终端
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
            aria-label="关闭提示"
          >
            关闭
          </button>
        </div>
      ) : null}
      <div className="min-h-0 flex-1 overflow-hidden">
        {tab === "files" ? renderFilesTab() : tab === "git" ? renderGitTab() : renderTerminalTab()}
      </div>
    </aside>
  );
}