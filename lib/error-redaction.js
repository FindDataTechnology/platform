// Client-facing errors must not carry transport internals. A transport error
// can name an upstream URL (sometimes with an access_token in the query), a
// loopback host:port, or an absolute filesystem path. Callers get a generic
// message plus a stable code; the detail goes to the operator log redacted.
//
// Two shapes, one rule:
//   redactDetail(text)  — keep a reason the caller needs, mask the internals
//   publicError(err)    — raw driver/transport error: generic body + code
const URL_RE = /\b[a-z][a-z0-9+.-]*:\/\/[^\s"'<>]+/gi;
const HOST_PORT_RE = /\b(?:\d{1,3}\.){3}\d{1,3}:\d+\b/g;
const V6_PORT_RE = /\[[0-9a-f:]+\]:\d+/gi;
// Absolute POSIX / Windows paths, e.g. /data/cells/u1 or C:\Users\x\app.
const ABS_PATH_RE = /(?:[A-Za-z]:[\\/]|\/)(?:[^\s/:*?"<>|]+\/)+[^\s/:*?"<>|]+/g;

export function redactDetail(value) {
  return String(value ?? "")
    .replace(URL_RE, "<url>")
    .replace(HOST_PORT_RE, "<host:port>")
    .replace(V6_PORT_RE, "<host:port>")
    .replace(ABS_PATH_RE, "<path>");
}

export function publicError(err, { message = "internal error", code, label = "error" } = {}) {
  console.error(`[${label}] ${redactDetail(err?.message ?? err)}`);
  const errCode = typeof err?.code === "string" && err.code ? err.code : "internal_error";
  return { error: message, code: code ?? errCode };
}
