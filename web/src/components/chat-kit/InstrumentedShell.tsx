/**
 * InstrumentedShell — zero-diff wrapper that provides telemetry context to children.
 * Renders children unchanged; telemetry events flow through context without blocking UI.
 */

import { createContext, useContext, useMemo } from "react";
import type { ReactNode } from "react";
import type { TelemetryEvent, TelemetrySink } from "./telemetry";
import { createComponentTelemetry } from "./telemetry";

export interface InstrumentedShellContextValue {
  recordEvent: (event: Omit<TelemetryEvent, "at">) => void;
  recordTimed: <T>(component: string, action: string, fn: () => Promise<T>) => Promise<T>;
  recordTimedSync: <T>(component: string, action: string, fn: () => T) => T;
}

const InstrumentedShellContext = createContext<InstrumentedShellContextValue | null>(null);

export function useInstrumentedShell(): InstrumentedShellContextValue {
  const ctx = useContext(InstrumentedShellContext);
  if (!ctx) {
    // No-op fallback when not wrapped
    return {
      recordEvent: () => {},
      recordTimed: async <T,>(_c: string, _a: string, fn: () => Promise<T>) => fn(),
      recordTimedSync: <T,>(_c: string, _a: string, fn: () => T) => fn(),
    };
  }
  return ctx;
}

interface InstrumentedShellProps {
  children: ReactNode;
  componentName: string;
  sink?: TelemetrySink;
  enabled?: boolean;
}

export function InstrumentedShell({
  children,
  componentName,
  sink,
  enabled = true,
}: InstrumentedShellProps) {
  const telemetry = useMemo(() => {
    const recordRaw = createComponentTelemetry({
      sink: sink ?? (() => {}),
      enabled,
    });
    // componentName is the shell's default subject: events from children that
    // omit `component` are attributed to this shell.
    const recordEvent = (event: Omit<TelemetryEvent, "at">) =>
      recordRaw({ ...event, component: event.component || componentName });

    const timed = (fn: () => unknown, comp: string, action: string, isAsync: boolean) => {
      const start = Date.now();
      let status: "ok" | "error" = "ok";
      let result: unknown;
      try {
        result = fn();
      } catch (e) {
        status = "error";
        result = e;
      }
      if (isAsync && status === "ok" && result instanceof Promise) {
        // Rejected promise from fn() is not caught by try/catch — settle the event on the promise.
        return result.then(
          (v: unknown) => {
            recordEvent({ component: comp, action, durationMs: Date.now() - start, status: "ok" });
            return v;
          },
          (e: unknown) => {
            recordEvent({ component: comp, action, durationMs: Date.now() - start, status: "error" });
            throw e;
          }
        );
      }
      recordEvent({ component: comp, action, durationMs: Date.now() - start, status });
      if (status === "error") throw result;
      return result;
    };

    return {
      recordEvent,
      recordTimed: <T,>(comp: string, action: string, fn: () => Promise<T>): Promise<T> =>
        timed(fn, comp, action, true) as Promise<T>,
      recordTimedSync: <T,>(comp: string, action: string, fn: () => T): T =>
        timed(fn, comp, action, false) as T,
    };
  }, [componentName, sink, enabled]);

  return (
    <InstrumentedShellContext.Provider value={telemetry}>
      {children}
    </InstrumentedShellContext.Provider>
  );
}