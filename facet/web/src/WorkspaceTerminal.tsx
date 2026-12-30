// ── Facet workspace terminal — real PTY rendered through the FD terminal adapter ──
//
// Talks to /api/acp-chat/workspace/pty (SSE output + input/resize/cancel POSTs).
// The shell session survives tab switches because WorkspacePanel keeps this
// component mounted once visited; only unmount/cwd change/restart kills it.
//
// Rendering/lifecycle of xterm.js lives in `@finddatatechnology/facet-components/adapters/terminal`
// (lazy load + `--fc-*` theme); this file owns only the PTY wiring.

import { useCallback, useEffect, useRef, useState } from "react";
import { Eraser, Loader2, RefreshCw, Square } from "lucide-react";
import { TerminalSurface, type TerminalHandle } from "@finddatatechnology/facet-components/adapters/terminal";
import { cancelAcpPty, resizeAcpPty, sendAcpPtyInput, streamAcpPty } from "./lib/acp-chat-client";
import { lt, ltFmt } from "./local-i18n";

export interface WorkspaceTerminalProps {
  cwd: string;
  active: boolean;
}

type PtyStatus = "connecting" | "ready" | "exited" | "error";

function errorMessage(err: unknown): string {
  if (err && typeof err === "object" && "message" in err) return String((err as { message?: unknown }).message ?? err);
  return String(err);
}

export function WorkspaceTerminal({ cwd, active }: WorkspaceTerminalProps) {
  const handleRef = useRef<TerminalHandle | null>(null);
  const runIdRef = useRef<string | null>(null);
  const pendingInputRef = useRef<string[]>([]);
  const stopRequestedRef = useRef(false);
  const [status, setStatus] = useState<PtyStatus>("connecting");
  const [exitInfo, setExitInfo] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [generation, setGeneration] = useState(0);
  const [handle, setHandle] = useState<TerminalHandle | null>(null);

  const handleReady = useCallback((next: TerminalHandle) => {
    handleRef.current = next;
    setHandle(next);
  }, []);

  const handleRuntimeError = useCallback((message: string) => {
    setStatus("error");
    setError(message);
  }, []);

  // PTY session: starts once the terminal runtime is ready and tears down with
  // the session (unmount / cwd change / restart changes the handle).
  useEffect(() => {
    const term = handle;
    if (!term) return undefined;
    stopRequestedRef.current = false;
    pendingInputRef.current = [];
    setStatus("connecting");
    setExitInfo(null);
    setError(null);

    const controller = new AbortController();
    let disposed = false;
    // Input POSTs must stay strictly ordered: xterm emits one onData per key,
    // and concurrent fetches can arrive out of order (scrambling typed text).
    // Coalesce keystrokes in a 4ms window, then serialize each POST on a chain.
    let inputChain: Promise<unknown> = Promise.resolve();
    let inputBuffer = "";
    let inputTimer: number | null = null;
    const enqueueInput = (id: string, chunk: string) => {
      if (!chunk) return;
      inputChain = inputChain
        .then(() => sendAcpPtyInput(id, chunk))
        .catch((err) => {
          if (!controller.signal.aborted && !disposed) term.writeln(ltFmt("\r\n[输入发送失败] {{0}}", [errorMessage(err)]));
        });
    };
    const flushInputBuffer = () => {
      if (inputTimer !== null) {
        window.clearTimeout(inputTimer);
        inputTimer = null;
      }
      const id = runIdRef.current;
      if (!id || !inputBuffer) return;
      const chunk = inputBuffer;
      inputBuffer = "";
      enqueueInput(id, chunk);
    };
    const offData = term.onData((data) => {
      const id = runIdRef.current;
      if (!id) {
        pendingInputRef.current.push(data);
        return;
      }
      inputBuffer += data;
      if (inputTimer === null) {
        inputTimer = window.setTimeout(() => {
          inputTimer = null;
          flushInputBuffer();
        }, 4);
      }
    });
    const offResize = term.onResize(({ cols, rows }) => {
      const id = runIdRef.current;
      if (id) void resizeAcpPty(id, cols, rows).catch(() => {});
    });

    void (async () => {
      try {
        for await (const ev of streamAcpPty(cwd, term.cols, term.rows, controller.signal)) {
          if (disposed) break;
          if (ev.event === "start") {
            const id = typeof ev.data.runId === "string" ? ev.data.runId : null;
            runIdRef.current = id;
            setStatus("ready");
            if (id) {
              const pending = pendingInputRef.current.splice(0).join("");
              if (pending) enqueueInput(id, pending);
            }
          } else if (ev.event === "data") {
            term.write(String(ev.data.data ?? ""));
          } else if (ev.event === "error") {
            const message = String(ev.data.message ?? lt("终端启动失败"));
            setStatus("error");
            setError(message);
            term.writeln(`\r\n${message}`);
          } else if (ev.event === "exit") {
            const exitCode = typeof ev.data.exitCode === "number" ? ev.data.exitCode : null;
            const signal = typeof ev.data.signal === "string" ? ev.data.signal : null;
            const stopped = stopRequestedRef.current || controller.signal.aborted;
            runIdRef.current = null;
            setStatus("exited");
            setExitInfo(stopped ? lt("终端已停止") : ltFmt("终端已退出{{0}}", [exitCode !== null ? ` · exit ${exitCode}` : signal ? ` · ${signal}` : ""]));
          }
        }
      } catch (err) {
        if (!controller.signal.aborted && !disposed) {
          const message = errorMessage(err);
          setStatus("error");
          setError(message);
          term.writeln(ltFmt("\r\n[终端连接失败] {{0}}", [message]));
        }
      }
    })();

    return () => {
      disposed = true;
      if (inputTimer !== null) window.clearTimeout(inputTimer);
      const trailing = inputBuffer;
      inputBuffer = "";
      const trailingId = runIdRef.current;
      if (trailing && trailingId) enqueueInput(trailingId, trailing);
      offData();
      offResize();
      const id = runIdRef.current;
      runIdRef.current = null;
      if (id) void cancelAcpPty(id).catch(() => {});
      controller.abort();
      if (handleRef.current === term) handleRef.current = null;
    };
  }, [cwd, handle]);

  // biome-ignore lint/correctness/useExhaustiveDependencies: handle 变化要重新 fit/focus 新终端；真正被读的是 handleRef.current，ref 不在 lint 的依赖视野里。
  useEffect(() => {
    if (!active) return undefined;
    const raf = requestAnimationFrame(() => {
      handleRef.current?.fit();
      handleRef.current?.focus();
    });
    return () => cancelAnimationFrame(raf);
  }, [active, handle]);

  const handleStop = async () => {
    stopRequestedRef.current = true;
    const id = runIdRef.current;
    if (!id) return;
    try {
      await cancelAcpPty(id);
    } catch (err) {
      setError(errorMessage(err));
    }
  };

  const handleClear = () => {
    const term = handleRef.current;
    if (!term) return;
    term.clear();
    term.focus();
  };

  const restart = () => {
    setHandle(null);
    handleRef.current = null;
    setStatus("connecting");
    setExitInfo(null);
    setError(null);
    setGeneration((value) => value + 1);
  };

  const statusLabel =
    status === "connecting"
      ? lt("连接中…")
      : status === "ready"
        ? lt("已连接")
        : status === "exited"
          ? (exitInfo ?? lt("已退出"))
          : (error ?? lt("连接失败"));
  const statusClass =
    status === "ready"
      ? "text-emerald-600"
      : status === "connecting"
        ? "text-muted-foreground"
        : "text-destructive";

  return (
    <div className="flex h-full min-h-0 flex-col" data-testid="acp-terminal">
      <div className="flex items-center justify-between gap-2 border-b border-border/70 px-2 py-1.5">
        <span className="min-w-0 truncate font-mono text-[10px] text-muted-foreground" title={cwd}>
          {lt("终端 ·")} {cwd}
        </span>
        <div className="flex shrink-0 items-center gap-1">
          <span className={`max-w-[170px] truncate text-[10px] ${statusClass}`} data-testid="acp-terminal-status" title={statusLabel}>
            {statusLabel}
          </span>
          <button
            type="button"
            onClick={handleClear}
            className="inline-flex items-center gap-1 rounded border border-border px-1.5 py-0.5 text-[10px] text-muted-foreground hover:bg-muted hover:text-foreground"
            data-testid="acp-terminal-clear"
            title={lt("清屏")}
          >
            <Eraser className="h-2.5 w-2.5" />
            {lt("清屏")}
          </button>
          {status === "ready" ? (
            <button
              type="button"
              onClick={() => void handleStop()}
              className="inline-flex items-center gap-1 rounded border border-destructive/40 px-1.5 py-0.5 text-[10px] text-destructive hover:bg-destructive/10"
              data-testid="acp-terminal-stop"
              title={lt("停止终端会话")}
            >
              <Square className="h-2.5 w-2.5" />
              {lt("停止")}
            </button>
          ) : null}
          <button
            type="button"
            onClick={restart}
            className="inline-flex items-center gap-1 rounded border border-border px-1.5 py-0.5 text-[10px] text-muted-foreground hover:bg-muted hover:text-foreground"
            data-testid="acp-terminal-restart"
            title={lt("重启终端")}
          >
            {status === "connecting" ? <Loader2 className="h-2.5 w-2.5 animate-spin" /> : <RefreshCw className="h-2.5 w-2.5" />}
            {lt("重启")}
          </button>
        </div>
      </div>
      <div
        className="min-h-0 flex-1 overflow-hidden px-1 py-0.5"
        data-testid="acp-terminal-output"
        onClick={() => handleRef.current?.focus()}
      >
        <TerminalSurface
          key={`${cwd}:${generation}`}
          className="h-full w-full [&_.xterm]:h-full"
          onReady={handleReady}
          onError={handleRuntimeError}
        />
      </div>
    </div>
  );
}
