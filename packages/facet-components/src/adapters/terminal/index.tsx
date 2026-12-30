/**
 * FACET terminal adapter — the only approved path to an xterm.js terminal.
 *
 *   import { TerminalSurface } from "@finddatatechnology/facet-components/adapters/terminal";
 *
 * `@xterm/xterm` (~69.25KB gzip) and `@xterm/addon-fit` are optional peers that
 * load on mount through dynamic import; a route that never opens a terminal
 * never downloads them. Appearance comes from `--fc-*` tokens → `xtermTheme`, so
 * light/dark follows the token sheet and no colour literal is painted here.
 *
 * The PTY/SSE wiring stays with the host: it subscribes through `onData` /
 * `onResize` and writes through the handle handed to `onReady`.
 */

import "@xterm/xterm/css/xterm.css";
import { useEffect, useRef, useState, type CSSProperties } from "react";

import { ErrorState } from "../../ui-states/index";
import { xtermTheme } from "../../theme-bridge/index.mjs";
import { readFacetTokens, useFacetTokens } from "../echarts/tokens";

export interface TerminalDimensions {
  cols: number;
  rows: number;
}

export interface TerminalHandle {
  write(data: string): void;
  writeln(data: string): void;
  clear(): void;
  focus(): void;
  fit(): void;
  readonly cols: number;
  readonly rows: number;
  readonly element: HTMLElement | null;
  onData(handler: (data: string) => void): () => void;
  onResize(handler: (dims: TerminalDimensions) => void): () => void;
}

export interface TerminalSurfaceProps {
  fontSize?: number;
  lineHeight?: number;
  fontFamily?: string;
  scrollback?: number;
  cursorBlink?: boolean;
  className?: string;
  style?: CSSProperties;
  testId?: string;
  onReady?: (handle: TerminalHandle) => void;
  onData?: (data: string) => void;
  onResize?: (dims: TerminalDimensions) => void;
  onError?: (message: string) => void;
}

type XtermModule = typeof import("@xterm/xterm");
type FitModule = typeof import("@xterm/addon-fit");

function errorMessage(cause: unknown): string {
  if (cause && typeof cause === "object" && "message" in cause) {
    return String((cause as { message?: unknown }).message ?? cause);
  }
  return String(cause);
}

function themeFromTokens(tokens: Record<string, string>) {
  if (!tokens["color-surface"]) return null;
  try {
    return xtermTheme(tokens);
  } catch {
    return null;
  }
}

export function TerminalSurface({
  fontSize = 11,
  lineHeight = 1.25,
  fontFamily = 'ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, "Liberation Mono", monospace',
  scrollback = 5000,
  cursorBlink = true,
  className,
  style,
  testId = "facet-terminal",
  onReady,
  onData,
  onResize,
  onError,
}: TerminalSurfaceProps) {
  const hostRef = useRef<HTMLDivElement | null>(null);
  const termRef = useRef<import("@xterm/xterm").Terminal | null>(null);
  const fitRef = useRef<import("@xterm/addon-fit").FitAddon | null>(null);
  const handlersRef = useRef({ onReady, onData, onResize, onError });
  handlersRef.current = { onReady, onData, onResize, onError };
  const [ready, setReady] = useState(false);
  const [runtimeError, setRuntimeError] = useState<string | null>(null);
  const tokens = useFacetTokens();
  const themeKey = JSON.stringify(tokens);

  useEffect(() => {
    const host = hostRef.current;
    if (!host) return undefined;
    let disposed = false;
    let observer: ResizeObserver | null = null;
    let term: import("@xterm/xterm").Terminal | null = null;
    let fit: import("@xterm/addon-fit").FitAddon | null = null;

    const fitTerminal = () => {
      if (!term || !fit || !host) return;
      const rect = host.getBoundingClientRect();
      if (rect.width < 40 || rect.height < 40) return;
      try {
        const dims = fit.proposeDimensions();
        if (dims && dims.cols >= 20 && dims.rows >= 2) fit.fit();
      } catch {
        /* hidden or not measured yet */
      }
    };

    void (async () => {
      try {
        const [{ Terminal }, { FitAddon }]: [XtermModule, FitModule] = await Promise.all([
          import("@xterm/xterm"),
          import("@xterm/addon-fit"),
        ]);
        if (disposed || !hostRef.current) return;
        const theme = themeFromTokens(readFacetTokens());
        term = new Terminal({
          cursorBlink,
          fontSize,
          lineHeight,
          fontFamily,
          scrollback,
          allowTransparency: false,
          ...(theme ? { theme: theme as never } : {}),
        });
        fit = new FitAddon();
        term.loadAddon(fit);
        term.open(hostRef.current);
        termRef.current = term;
        fitRef.current = fit;

        const rect = hostRef.current.getBoundingClientRect();
        if (rect.width >= 40 && rect.height >= 40) {
          try {
            fit.fit();
          } catch {
            /* ignore initial measurement failure */
          }
        }
        if (term.cols < 20 || term.rows < 2) term.resize(80, 24);

        term.onData((data) => handlersRef.current.onData?.(data));
        term.onResize(({ cols, rows }) => handlersRef.current.onResize?.({ cols, rows }));

        const onWindowResize = () => fitTerminal();
        window.addEventListener("resize", onWindowResize);
        if (typeof ResizeObserver !== "undefined") {
          observer = new ResizeObserver(() => fitTerminal());
          observer.observe(hostRef.current);
        }

        const currentTerm = term;
        const handle: TerminalHandle = {
          write: (data) => currentTerm.write(data),
          writeln: (data) => currentTerm.writeln(data),
          clear: () => currentTerm.clear(),
          focus: () => currentTerm.focus(),
          fit: fitTerminal,
          onData: (handler) => {
            const subscription = currentTerm.onData(handler);
            return () => subscription.dispose();
          },
          onResize: (handler) => {
            const subscription = currentTerm.onResize(handler);
            return () => subscription.dispose();
          },
          get cols() {
            return currentTerm.cols;
          },
          get rows() {
            return currentTerm.rows;
          },
          get element() {
            return currentTerm.element ?? null;
          },
        };
        if (disposed) {
          try {
            currentTerm.dispose();
          } catch {
            /* already disposed */
          }
          return;
        }
        setReady(true);
        handlersRef.current.onReady?.(handle);
        termRef.current = currentTerm;
      } catch (cause) {
        if (disposed) return;
        const message = `TERMINAL_RUNTIME_UNAVAILABLE: ${errorMessage(cause)}`;
        setRuntimeError(message);
        handlersRef.current.onError?.(message);
      }
    })();

    return () => {
      disposed = true;
      observer?.disconnect();
      observer = null;
      const current = term;
      term = null;
      fit = null;
      termRef.current = null;
      fitRef.current = null;
      try {
        current?.dispose();
      } catch {
        /* already disposed */
      }
    };
  }, [cursorBlink, fontFamily, fontSize, lineHeight, scrollback]);

  // Colour-scheme switches repaint through the token bridge; the instance stays.
  useEffect(() => {
    const term = termRef.current;
    if (!term) return;
    let parsed: Record<string, string> = {};
    try {
      parsed = JSON.parse(themeKey) as Record<string, string>;
    } catch {
      parsed = {};
    }
    const theme = themeFromTokens(parsed);
    if (!theme) return;
    try {
      term.options.theme = theme as never;
    } catch {
      /* engine rejected a token value; keep the current palette */
    }
  }, [themeKey]);

  return (
    <div
      className={className}
      style={{ width: "100%", height: "100%", ...style }}
      data-testid={testId}
      data-terminal-state={runtimeError ? "error" : ready ? "ready" : "loading"}
    >
      <div ref={hostRef} style={{ width: "100%", height: "100%" }} />
      {runtimeError ? <ErrorState message={runtimeError} code="TERMINAL_RUNTIME_UNAVAILABLE" compact /> : null}
    </div>
  );
}
