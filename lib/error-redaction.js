// Client-facing errors must not carry transport internals. A transport error
// can name an upstream URL (sometimes with an access_token in the query), a
// loopback host:port, or an absolute filesystem path. Callers get a generic
// message plus a stable code; the detail goes to the operator log redacted.
//
// Two shapes, one rule:
//   redactDetail(text)   — keep a reason the caller needs, mask the internals
//   publicError(err)     — raw driver/transport error: generic body + code
//   publicErrorFor(err)  — same, but preserves a 4xx validation message
const URL_RE = /\b[a-z][a-z0-9+.-]*:\/\/[^\s"'<>]+/gi;
const CRED_QUERY_RE = /([?&](?:access_token|token|api[_-]?key|apikey|key|secret|signature|sig|auth|password)=)[^\s&"']+/gi;
const HOST_PORT_V4_RE = /\b(?:\d{1,3}\.){3}\d{1,3}:\d+\b/g;
// Bracketed IPv6, including IPv4-mapped forms: [::ffff:127.0.0.1]:8080.
const HOST_PORT_V6_RE = /\[[0-9a-f:.%]+\]:\d+/gi;
// Bare IPv6 (two or more colons). A clock like 12:30:45 must survive, so the
// token counts only when it has `::`, a hex letter, or three-plus colons.
const BARE_V6_RE = /\b(?:[0-9a-f]{0,4}:){2,}[0-9a-f]{0,4}\b/gi;
// Absolute POSIX / Windows paths (spaces allowed inside a component, not in
// the final one) — but not a date fragment: the char before the root slash
// must not be word/./slash, so `12/04/2026` stays intact.
const PATH_RE = /(?<![\w./])(?:[A-Za-z]:[\\/]|\\\\|\/)(?:[^\n\\/:*?"<>|]+[\\/])+[^\s\\/:*?"<>|]+/g;

// Codes that are already public vocabulary; anything else is internal and is
// replaced with `internal_error` before it reaches a client.
const SAFE_CODES = new Set([
  "AbortError", "EACCES", "EAI_AGAIN", "ECONNREFUSED", "ECONNRESET", "ENOENT",
  "ENOSPC", "ENOTFOUND", "EPERM", "EPIPE", "ETIMEDOUT", "FETCH_TIMEOUT",
  // The platform's own request vocabulary, already public to clients.
  "busy", "duplicate", "invalid", "invalid_request", "not_found", "only_provider",
  "demo_capacity", "gateway_unreachable",
  // Login IdP degraded boot (platform-idp-degraded-boot): the 503 login/callback
  // refusals name idp_unreachable so the client can show "identity service
  // unavailable, retrying" instead of a generic error.
  "idp_unreachable",
  // Resource API vocabulary (server/routes/resources.js + resources.js): the
  // store's structured 4xx refusals carry these fixed codes and the client
  // renders them; the redaction pass must not flatten them to `invalid_request`.
  "file_not_found", "not_a_file", "invalid_path", "invalid_title",
  "resource_not_found", "binding_not_attached", "candidate_not_found",
  // Chart data-binding refusals (chart-bindings.js) the UI localizes from.
  "invalid_rule",
  // Client-consumed domain refusals (check-error-code-contract audit 2026-12-11):
  // every code below is assigned server-side and branched on by name in the web
  // client. Without this set they were flattened to internal_error, so the
  // client branch was dead and users saw generic copy. Keep alphabetical-ish
  // grouping by subsystem; the audit script pins membership.
  "BILLING_KEY_INVALID", "BILLING_KEY_REQUIRED", "billing-account-required",
  "capacity_exceeded", "cadence_confirmation_required", "card_blocked",
  "credential-required", "criteria_failed", "no_criteria",
  "demo_limit", "sandbox_limit",
  "INSUFFICIENT_BALANCE", "insufficient-balance",
  "memory_not_configured", "MODEL_LANE_REJECTED", "MODEL_NOT_IN_ROSTER",
  "NO_SUB2API_ACCOUNT", "official_en_coverage_incomplete",
  "params-invalid", "permission_denied",
  "promote_channel_unconfigured", "promote_no_origin",
  "run_domain_conflict", "run_domain_unreachable", "run_member_unaligned",
  "settlement-failed", "INSTALL_IS_A_BASE_SURFACE", "ORG_AUTHORITY_RUN_DOMAIN",
  "EDGE_KIND_RUN_DOMAIN",
  // Trial-domain degradation code the studio routes surface honestly.
  "trial_channel_pending",
  // Pack market / offline-bundle vocabulary returned by the pack routes —
  // public surface (server/offline-bundle.js, server/pack-manifest-source.js).
  "market-unavailable", "market-purchase-required", "pack-downgrade-refused",
  // Script-bearing pack install confirmation gate (pack-store.js) — the client
  // branches on this code to render the confirmation prompt.
  "script-confirm-required",
  "bundle_bad_input", "bundle_empty", "bundle_too_large", "bundle_unreadable",
  "bundle_unlisted_entry", "bundle_meta_missing", "bundle_manifest_missing",
  "bundle_meta_invalid", "bundle_format_unsupported", "bundle_file_missing",
  "bundle_manifest_invalid", "bundle_digest_mismatch", "bundle_target_mismatch",
  "bundle_manifest_unverified", "bundle_manifest_mismatch",
]);

export function redactDetail(value) {
  return String(value ?? "")
    .replace(URL_RE, "<url>")
    .replace(CRED_QUERY_RE, "$1<redacted>")
    .replace(HOST_PORT_V4_RE, "<host:port>")
    .replace(HOST_PORT_V6_RE, "<host:port>")
    .replace(BARE_V6_RE, (token) =>
      token.includes("::") || /[a-f]/i.test(token) || (token.match(/:/g) || []).length >= 3
        ? "<host:port>"
        : token,
    )
    .replace(PATH_RE, "<path>");
}

function publicCode(err, explicit, fallback = "internal_error") {
  if (explicit) return explicit;
  const code = err?.code;
  return typeof code === "string" && SAFE_CODES.has(code) ? code : fallback;
}

export function publicError(err, { message = "internal error", code, label = "error" } = {}) {
  console.error(`[${label}] ${redactDetail(err?.message ?? err)}`);
  return { error: message, code: publicCode(err, code) };
}

// A 4xx is usually our own validation refusal and its message is the useful
// part; a 5xx is a transport/driver failure and gets the generic treatment.
export function publicErrorFor(err, { status: forced, ...opts } = {}) {
  const status = forced ?? (Number.isInteger(err?.status) && err.status >= 400 && err.status <= 599 ? err.status : 500);
  if (status >= 500) {
    const body = publicError(err, opts);
    // Our own structured refusals carry a code from the platform's public
    // vocabulary and a caller-facing message; transport errors stay generic.
    if (err?.code && SAFE_CODES.has(err.code)) body.error = redactDetail(err.message ?? body.error);
    return { status, body };
  }
  return {
    status,
    body: { error: redactDetail(err?.message ?? err), code: publicCode(err, opts.code, "invalid_request") },
  };
}
