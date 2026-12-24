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
  ChevronDown,
  Folder,
  Loader2,
  MessageSquarePlus,
  Plus,
  RefreshCw,
  Send,
  Square,
  Trash2,
} from "lucide-react";
import { StreamingMarkdown } from "./StreamingMarkdown";
import { ToolTrail } from "./ToolTrail";
import type { ToolTrailBlock } from "./conversation-model";
import {
  cancelAcpTurn,
  createAcpSession,
  deleteAcpSession,
  getAcpSession,
  listAcpHarnesses,
  listAcpSessions,
  streamAcpTurn,
  type AcpBlock,
  type AcpHarnessInfo,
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
};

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
}: {
  turn: AcpTurn;
  harnessLabel: string;
  streaming: boolean;
}) {
  const hasText = turn.blocks.some((b) => b.kind === "text" && b.text.trim() !== "");
  return (
    <div className="space-y-2" data-testid="acp-turn" data-status={turn.status}>
      <div className="flex justify-end">
        <div
          className="max-w-[82%] whitespace-pre-wrap break-words rounded-2xl bg-primary px-3.5 py-2 text-sm leading-relaxed text-primary-foreground"
          data-testid="acp-user-message"
        >
          {turn.userText}
        </div>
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
      </div>
    </div>
  );
}

export function AcpChatView({ onOpenClassic }: AcpChatViewProps) {
  const [harnesses, setHarnesses] = useState<AcpHarnessInfo[]>([]);
  const [home, setHome] = useState("");
  const [defaultCwd, setDefaultCwd] = useState("");
  const [sessions, setSessions] = useState<AcpSessionSummary[]>([]);
  const [turnsBySession, setTurnsBySession] = useState<Record<string, AcpTurn[]>>({});
  const [activeId, setActiveId] = useState<string | null>(null);
  const [harness, setHarness] = useState("");
  const [model, setModel] = useState("");
  const [cwd, setCwd] = useState("");
  const [draft, setDraft] = useState("");
  const [loading, setLoading] = useState(true);
  const [bootError, setBootError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [streaming, setStreaming] = useState<Record<string, boolean>>({});
  const [cancelling, setCancelling] = useState<Record<string, boolean>>({});
  const controllersRef = useRef<Record<string, AbortController>>({});
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const bootedRef = useRef(false);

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
        if (lastId && s.some((x) => x.id === lastId)) {
          try {
            const detail = await getAcpSession(lastId);
            if (!alive) return;
            setTurnsBySession((prev) => ({ ...prev, [detail.id]: detail.turns }));
            setActiveId(detail.id);
            setHarness(detail.harness);
            setModel(detail.model || "");
            setCwd(detail.cwd);
          } catch {
            writeLs(LS.session, "");
          }
        }
      } catch (err) {
        if (alive) setBootError(errorMessage(err));
      } finally {
        if (alive) setLoading(false);
      }
    })();
    return () => {
      alive = false;
    };
  }, []);

  // biome-ignore lint/correctness/useExhaustiveDependencies: active transcript changes are the scroll triggers; the effect reads only the container.
  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    el.scrollTop = el.scrollHeight;
  }, [activeId, activeTurns, activeStreaming]);

  const clearToDraft = useCallback(() => {
    setActiveId(null);
    setNotice(null);
    writeLs(LS.session, "");
  }, []);

  const handleHarnessChange = (id: string) => {
    setHarness(id);
    writeLs(LS.harness, id);
    const info = harnesses.find((h) => h.id === id);
    setModel(readLs(LS.model(id)) || info?.defaultModel || "");
    if (activeId) clearToDraft();
  };

  const handleModelChange = (value: string) => {
    setModel(value);
    writeLs(LS.model(harness), value);
    if (activeId) clearToDraft();
  };

  const handleCwdChange = (value: string) => {
    setCwd(value);
    writeLs(LS.cwd, value);
  };

  const handleNewConversation = () => {
    writeLs(LS.cwd, cwd);
    clearToDraft();
  };

  const openSession = async (id: string) => {
    if (id === activeId) return;
    setNotice(null);
    try {
      const detail = await getAcpSession(id);
      setTurnsBySession((prev) => ({ ...prev, [detail.id]: detail.turns }));
      setActiveId(detail.id);
      setHarness(detail.harness);
      setModel(detail.model || "");
      setCwd(detail.cwd);
      writeLs(LS.session, detail.id);
      writeLs(LS.harness, detail.harness);
      writeLs(LS.cwd, detail.cwd);
    } catch (err) {
      setNotice(errorMessage(err));
    }
  };

  const handleDelete = async (id: string) => {
    try {
      await deleteAcpSession(id);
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
      if (activeId === id) clearToDraft();
    } catch (err) {
      setNotice(errorMessage(err));
    }
  };

  const handleCancel = async () => {
    if (!activeId || !activeStreaming) return;
    setCancelling((prev) => ({ ...prev, [activeId]: true }));
    try {
      await cancelAcpTurn(activeId);
    } catch (err) {
      setNotice(errorMessage(err));
    } finally {
      setCancelling((prev) => ({ ...prev, [activeId]: false }));
    }
  };

  const handleSend = async () => {
    const text = draft.trim();
    if (!text) return;
    if (activeId && activeStreaming) return;
    if (!activeId) {
      const chosen = harnesses.find((h) => h.id === harness);
      if (!chosen?.installed) {
        setNotice("请先选择本机已安装的 ACP harness");
        return;
      }
      if (!cwd.trim()) {
        setNotice("请填写工作目录");
        return;
      }
    }
    setNotice(null);

    let sid = activeId;
    try {
      if (!sid) {
        const created = await createAcpSession({
          harness,
          cwd: cwd.trim() || defaultCwd,
          model: model.trim() || null,
        });
        sid = created.id;
        setSessions((prev) => [created, ...prev.filter((s) => s.id !== created.id)]);
        setTurnsBySession((prev) => ({ ...prev, [created.id]: [] }));
        setActiveId(created.id);
        writeLs(LS.session, created.id);
        writeLs(LS.harness, created.harness);
        writeLs(LS.cwd, created.cwd);
      }

      const exchangeId = `local-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
      const exchange: AcpTurn = {
        id: exchangeId,
        at: new Date().toISOString(),
        userText: text,
        blocks: [],
        status: "running",
      };
      setTurnsBySession((prev) => ({ ...prev, [sid!]: [...(prev[sid!] ?? []), exchange] }));
      setDraft("");
      setStreaming((prev) => ({ ...prev, [sid!]: true }));

      const controller = new AbortController();
      controllersRef.current[sid!] = controller;
      const updateExchange = (fn: (turn: AcpTurn) => AcpTurn) => {
        setTurnsBySession((prev) => ({
          ...prev,
          [sid!]: (prev[sid!] ?? []).map((t) => (t.id === exchangeId ? fn(t) : t)),
        }));
      };

      let sawDone = false;
      try {
        for await (const { event, data } of streamAcpTurn(sid!, text, controller.signal)) {
          if (event === "ping") continue;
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
            }));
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
        delete controllersRef.current[sid!];
        setStreaming((prev) => ({ ...prev, [sid!]: false }));
        void refreshSessions();
      }
    } catch (err) {
      setNotice(errorMessage(err));
    }
  };

  const grouped = useMemo(() => groupByWorkspace(sessions), [sessions]);
  const headerHarnessId = selectedHarnessId || harness;
  const headerHarness = harnesses.find((h) => h.id === headerHarnessId) ?? currentHarness;
  const modelOptions = (() => {
    const set = new Set<string>(headerHarness?.models ?? []);
    if (selectedModel) set.add(selectedModel);
    return [...set];
  })();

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
        </div>

        <div className="flex-1 space-y-3 overflow-auto p-2" data-testid="acp-session-list">
          {loading && (
            <div className="flex items-center gap-2 px-2 py-3 text-xs text-muted-foreground">
              <Loader2 className="h-3.5 w-3.5 animate-spin" /> 加载会话…
            </div>
          )}
          {!loading && grouped.length === 0 && (
            <div className="px-2 py-3 text-xs leading-relaxed text-muted-foreground">
              还没有会话。选择右侧的 Harness 与工作目录，发送第一条消息即可开始。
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
                      if (e.key === "Enter" || e.key === " ") {
                        e.preventDefault();
                        void openSession(s.id);
                      }
                    }}
                    className={`group flex cursor-pointer items-start gap-2 rounded-lg px-2 py-1.5 text-left transition-colors ${
                      isActive ? "bg-primary/10 text-foreground" : "text-muted-foreground hover:bg-muted/60 hover:text-foreground"
                    }`}
                    data-testid={`acp-session-item-${s.id}`}
                    data-active={isActive ? "true" : "false"}
                  >
                    <MessageSquarePlus className="mt-0.5 h-3.5 w-3.5 shrink-0 opacity-70" aria-hidden />
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-1.5">
                        <span className="truncate text-xs font-medium">{s.title || "新对话"}</span>
                        {isRunning && (
                          <span className="inline-flex shrink-0 items-center gap-1 rounded-full bg-primary/15 px-1.5 py-0.5 text-[10px] text-primary">
                            <Loader2 className="h-2.5 w-2.5 animate-spin" /> 运行
                          </span>
                        )}
                      </div>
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
                        void handleDelete(s.id);
                      }}
                      className="rounded p-1 text-muted-foreground opacity-0 transition-opacity hover:bg-destructive/10 hover:text-destructive group-hover:opacity-100"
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
          </div>
          {activeSession && cwd !== activeSession.cwd && (
            <div className="text-[11px] text-muted-foreground">
              当前会话固定使用 {activeSession.cwd}；修改目录后点击“新会话”生效。
            </div>
          )}
        </header>

        <div
          ref={scrollRef}
          className="flex-1 overflow-auto px-4 py-4"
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
                />
              ))}
            </div>
          )}
        </div>

        {notice && (
          <div className="mx-3 mb-2 flex items-start justify-between gap-2 rounded-md border border-destructive/40 bg-destructive/5 px-2.5 py-1.5 text-xs text-destructive" role="alert" data-testid="acp-notice">
            <span className="min-w-0 break-words">{notice}</span>
            <button type="button" onClick={() => setNotice(null)} className="shrink-0 underline opacity-80">
              关闭
            </button>
          </div>
        )}

        <footer className="border-t border-border p-3">
          <div className="rounded-xl border border-border bg-background p-2 focus-within:ring-2 focus-within:ring-ring">
            <textarea
              className="max-h-40 min-h-[48px] w-full resize-none bg-transparent px-1.5 py-1 text-sm leading-relaxed text-foreground outline-none placeholder:text-muted-foreground"
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
                  e.preventDefault();
                  if (!activeStreaming) void handleSend();
                }
              }}
              placeholder={
                activeStreaming
                  ? "本轮生成中… 可点击停止或切换到其他会话"
                  : `给 ${headerHarness?.label ?? "ACP Harness"} 发消息（Enter 发送，Shift+Enter 换行）`
              }
              rows={2}
              data-testid="acp-input"
              aria-label="输入消息"
            />
            <div className="mt-1.5 flex items-center gap-2">
              <div className="min-w-0 flex-1 truncate text-[11px] text-muted-foreground">
                {headerHarness?.installed
                  ? `${headerHarness.label}${selectedModel ? ` · ${selectedModel}` : " · 默认模型"}`
                  : "请选择已安装的 Harness"}
                <span className="opacity-70"> · Enter 发送 · Shift+Enter 换行</span>
              </div>
              {activeStreaming ? (
                <button
                  type="button"
                  onClick={() => void handleCancel()}
                  disabled={Boolean(activeId && cancelling[activeId])}
                  className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-border px-3 text-xs font-medium text-foreground transition-colors hover:bg-muted disabled:opacity-50"
                  data-testid="acp-stop"
                >
                  {activeId && cancelling[activeId] ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <Square className="h-3.5 w-3.5 fill-current" />
                  )}
                  停止
                </button>
              ) : (
                <button
                  type="button"
                  onClick={() => void handleSend()}
                  disabled={!draft.trim() || !headerHarness?.installed}
                  className="inline-flex h-8 items-center gap-1.5 rounded-lg bg-primary px-3 text-xs font-medium text-primary-foreground transition-opacity hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-40"
                  data-testid="acp-send"
                >
                  <Send className="h-3.5 w-3.5" />
                  发送
                </button>
              )}
            </div>
          </div>
        </footer>
      </section>
    </div>
  );
}

function sampleHarnessLabel(session: AcpSessionSummary | null, harnesses: AcpHarnessInfo[]): string | null {
  if (!session) return null;
  return harnesses.find((h) => h.id === session.harness)?.label ?? session.harness;
}