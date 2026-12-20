/**
 * Component telemetry — pure functions for recording UI interaction events.
 * Shape reference: gstack browse-audit.jsonl — each event records ts/cmd/args/durationMs/status.
 * Env gate: TIDE_UI_TELEMETRY=off → zero events (byte-equivalent switch).
 */

export interface TelemetryEvent {
  component: string;
  action: string;
  durationMs: number;
  status: "ok" | "error";
  at: number; // epoch ms
}

export interface TelemetrySink {
  (event: TelemetryEvent): void;
}

export interface TelemetryOptions {
  sink: TelemetrySink;
  now?: () => number;
  enabled?: boolean;
}

/**
 * Creates a telemetry recorder bound to a sink.
 * @param options - { sink, now?, enabled? }
 * @returns record(event) function that writes to sink (never throws)
 */
export function createComponentTelemetry(options: TelemetryOptions) {
  const { sink, now = Date.now, enabled = true } = options;

  // Env gate: TIDE_UI_TELEMETRY=off → zero events
  const isEnabled = enabled && process.env.TIDE_UI_TELEMETRY !== "off";

  if (!isEnabled) {
    // No-op recorder when disabled (byte-equivalent switch)
    return (_event: Omit<TelemetryEvent, "at">) => {
      // intentionally empty
    };
  }

  return function record(event: Omit<TelemetryEvent, "at">) {
    try {
      sink({
        ...event,
        at: now(),
      });
    } catch {
      // Telemetry never blocks UI — sink errors are swallowed
    }
  };
}

/**
 * Creates a timed action recorder that measures duration automatically.
 * @param telemetry - recorder from createComponentTelemetry
 * @param component - component name
 * @param action - action name
 * @returns function that runs fn, records duration/status, returns fn result
 */
export function createTimedRecorder(
  telemetry: ReturnType<typeof createComponentTelemetry>,
  component: string,
  action: string
) {
  return async function recordTimed<T>(fn: () => Promise<T>): Promise<T> {
    const start = Date.now();
    let status: "ok" | "error" = "ok";
    try {
      return await fn();
    } catch (e) {
      status = "error";
      throw e;
    } finally {
      const durationMs = Date.now() - start;
      telemetry({ component, action, durationMs, status });
    }
  };
}

/**
 * Sync version of timed recorder.
 */
export function createTimedRecorderSync(
  telemetry: ReturnType<typeof createComponentTelemetry>,
  component: string,
  action: string
) {
  return function recordTimedSync<T>(fn: () => T): T {
    const start = Date.now();
    let status: "ok" | "error" = "ok";
    try {
      return fn();
    } catch (e) {
      status = "error";
      throw e;
    } finally {
      const durationMs = Date.now() - start;
      telemetry({ component, action, durationMs, status });
    }
  };
}