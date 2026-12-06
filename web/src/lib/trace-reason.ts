// Extract the failure reason a turn actually recorded (surface-trace-failure-reason).
// Pure: the payload is returned verbatim by /api/trace/turns/:id; this only reads
// the shapes it already stores. It never invents a reason — missing reads null.

export interface TraceReason {
  reason: string | null;
  code: string | null;
}

function text(v: unknown): string | null {
  return typeof v === "string" && v.trim() ? v.trim() : null;
}

interface TracePayload {
  event?: { data?: { failure?: { message?: unknown; code?: unknown }; message?: unknown } };
  frame?: { reason?: { failure?: { message?: unknown; code?: unknown } } };
}

export function reasonOf(payload: unknown): TraceReason {
  const p = (payload ?? {}) as TracePayload;
  const dataFailure = p.event?.data?.failure;
  const frameFailure = p.frame?.reason?.failure;
  return {
    reason: text(dataFailure?.message) ?? text(frameFailure?.message) ?? text(p.event?.data?.message),
    code: text(dataFailure?.code) ?? text(frameFailure?.code),
  };
}

/** One display line: reason text plus the code when the event carried one.
 *  A code without a reason still names the reason as unrecorded — a bare
 *  `code: X` would read like a diagnosis when the cause was never captured. */
export function reasonLine({ reason, code }: TraceReason, unknownLabel = ""): string {
  if (reason && code) return `${reason} · ${code}`;
  if (reason) return reason;
  if (!code) return "";
  return unknownLabel ? `${unknownLabel} · ${code}` : `code: ${code}`;
}
