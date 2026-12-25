// ── Facet workspace terminal — real PTY rendered with xterm.js ───────────────
//
// Talks to /api/acp-chat/workspace/pty (SSE output + input/resize/cancel POSTs).
// The shell session survives tab switches because WorkspacePanel keeps this
// component mounted once visited; only unmount/cwd change/restart kills it.

import { useCallback, useEffect, useRef, useState } from "react";
import { FitAddon } from "@xterm/addon-fit";
import { Terminal as XTerm } from "@xterm/xterm";
import { Eraser, Loader2, RefreshCw, Square } from "lucide-react";
import "@xterm/xterm/css/xterm.css";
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
  const hostRef = useRef<HTMLDivElement | null>(null);
  const termRef = useRef<XTerm | null>(null);
  const fitRef = useRef<FitAddon | null>(null);
  const runIdRef = useRef<string | null>(null);
  const pendingInputRef = useRef<string[]>([]);
  const stopRequestedRef = useRef(false);
  const [status, setStatus] = useState<PtyStatus>("connecting");
  const [exitInfo, setExitInfo] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [generation, setGeneration] = useState(0);

  const fitTerminal = useCallback(() => {
    const term = termRef.current;
    const fit = fitRef.current;
    const host = hostRef.current;
    if (!term || !fit || !host) return;
    const rect = host.getBoundingClientRect();
    if (rect.width < 40 || rect.height < 40) return;
    try {
      const dims = fit.proposeDimensions();
      if (dims && dims.cols >= 20 && dims.rows >= 2) fit.fit();
    } catch {
      /* hidden or not measured yet */
    }
  }, []);

  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;
    stopRequestedRef.current = false;
    pendingInputRef.current = [];
    setStatus("connecting");
    setExitInfo(null);
    setError(null);

    const term = new XTerm({
      cursorBlink: true,
      fontSize: 11,
      lineHeight: 1.25,
      fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, "Liberation Mono", monospace',
      scrollback: 5000,
      allowTransparency: false,
      theme: {
        background: "#0f1117",
        foreground: "#e2e8f0",
        cursor: "#7dd3fc",
        selectionBackground: "#334155",
        black: "#0f1117",
        brightBlack: "#64748b",
        red: "#fca5a5",
        brightRed: "#fecaca",
        green: "#86efac",
        brightGreen: "#bbf7d0",
        yellow: "#fde68a",
        brightYellow: "#fef08a",
        blue: "#93c5fd",
        brightBlue: "#bfdbfe",
        magenta: "#f0abfc",
        brightMagenta: "#f5d0fe",
        cyan: "#67e8f9",
        brightCyan: "#a5f3fc",
        white: "#e2e8f0",
        brightWhite: "#f8fafc",
      },
    });
    const fit = new FitAddon();
    term.loadAddon(fit);
    term.open(host);
    term.element?.setAttribute("data-session-generation", String(generation));
    termRef.current = term;
    fitRef.current = fit;
    const rect = host.getBoundingClientRect();
    if (rect.width >= 40 && rect.height >= 40) {
      try {
        fit.fit();
      } catch {
        /* ignore initial measurement failure */
      }
    }
    if (term.cols < 20 || term.rows < 2) term.resize(80, 24);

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
    const dataDisp = term.onData((data) => {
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
    const resizeDisp = term.onResize(({ cols, rows }) => {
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

    const onWindowResize = () => fitTerminal();
    window.addEventListener("resize", onWindowResize);
    const observer = typeof ResizeObserver !== "undefined" ? new ResizeObserver(() => fitTerminal()) : null;
    observer?.observe(host);

    return () => {
      disposed = true;
      if (inputTimer !== null) window.clearTimeout(inputTimer);
      const trailing = inputBuffer;
      inputBuffer = "";
      const trailingId = runIdRef.current;
      if (trailing && trailingId) enqueueInput(trailingId, trailing);
      observer?.disconnect();
      window.removeEventListener("resize", onWindowResize);
      dataDisp.dispose();
      resizeDisp.dispose();
      const id = runIdRef.current;
      runIdRef.current = null;
      if (id) void cancelAcpPty(id).catch(() => {});
      controller.abort();
      try {
        term.dispose();
      } catch {
        /* already disposed */
      }
      termRef.current = null;
      fitRef.current = null;
    };
  }, [cwd, generation, fitTerminal]);

  useEffect(() => {
    if (!active) return;
    const raf = requestAnimationFrame(() => {
      fitTerminal();
      termRef.current?.focus();
    });
    return () => cancelAnimationFrame(raf);
  }, [active, fitTerminal]);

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
    const term = termRef.current;
    if (!term) return;
    term.clear();
    term.focus();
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
            onClick={() => setGeneration((value) => value + 1)}
            className="inline-flex items-center gap-1 rounded border border-border px-1.5 py-0.5 text-[10px] text-muted-foreground hover:bg-muted hover:text-foreground"
            data-testid="acp-terminal-restart"
            title={lt("重启终端")}
          >
            {status === "connecting" ? <Loader2 className="h-2.5 w-2.5 animate-spin" /> : <RefreshCw className="h-2.5 w-2.5" />}
            {lt("重启")}
          </button>
        </div>
      </div>
      <div className="min-h-0 flex-1 overflow-hidden bg-[#0f1117] px-1 py-0.5">
        <div
          ref={hostRef}
          className="h-full w-full [&_.xterm]:h-full [&_.xterm-viewport]:bg-transparent"
          data-testid="acp-terminal-output"
          onClick={() => termRef.current?.focus()}
        />
      </div>
    </div>
  );
}