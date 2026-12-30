// ── ADM sidecar client (synchronous, opt-in) ───────────────────────────────
//
// The option-scorer sidecar only PROPOSES; assembly stays synchronous on the
// rule kernel and this client adds one bounded round-trip when FACET_ADM is
// not off. Two transports are supported (operator-configured env):
//
//   FACET_ADM_SIDECAR_URL   HTTP endpoint: POST JSON (adm-proposal-request/1),
//                           response body is the proposal JSON (adm-proposal/1).
//                           A tiny node fetch helper is spawned synchronously so
//                           callers stay sync across CLI / mobile / goal-loop.
//   FACET_ADM_SIDECAR_CMD   Executable command (run via shell): request JSON on
//                           stdin, proposal JSON on stdout. Useful for local
//                           adapter processes / tests.
//
//   FACET_ADM_TIMEOUT_MS    Hard timeout (default 2000 ms; generous enough for
//                           one node helper spawn under load). A timeout kills
//                           the helper and maps to fallback.reason="timeout"; it
//                           NEVER blocks declare/assembly.
//
// Failure reasons map onto adm-decision/1 ADM_FALLBACK_REASONS:
//   no transport configured / binary missing → scorer_unavailable
//   killed after timeout                      → timeout
//   malformed or non-object response body     → invalid_proposal
//   non-zero exit / HTTP non-2xx              → error

import { spawnSync } from "node:child_process";

export const ADM_SIDECAR_URL_ENV = "FACET_ADM_SIDECAR_URL";
export const ADM_SIDECAR_CMD_ENV = "FACET_ADM_SIDECAR_CMD";
export const ADM_TIMEOUT_ENV = "FACET_ADM_TIMEOUT_MS";
export const ADM_DEFAULT_TIMEOUT_MS = 2000;

const MAX_BUFFER_BYTES = 4 * 1024 * 1024;

const FETCH_HELPER = `
let body = "";
process.stdin.setEncoding("utf8");
process.stdin.on("data", (chunk) => { body += chunk; });
process.stdin.on("end", async () => {
  try {
    const res = await fetch(process.argv[1], {
      method: "POST",
      headers: { "content-type": "application/json" },
      body,
    });
    const text = await res.text();
    process.stdout.write(text);
    process.exit(res.ok ? 0 : 3);
  } catch (err) {
    process.stderr.write(String(err && err.message ? err.message : err));
    process.exit(4);
  }
});
`;

export function admTimeoutMsFromEnv(env = process.env) {
  const raw = Number(env?.[ADM_TIMEOUT_ENV]);
  return Number.isFinite(raw) && raw > 0 ? Math.floor(raw) : ADM_DEFAULT_TIMEOUT_MS;
}

/**
 * Request one proposal from the configured sidecar. Always resolves (never
 * throws): `{ok:true, proposal}` or `{ok:false, reason, detail?}` where reason
 * is one of the adm-decision/1 fallback reasons.
 */
export function requestAdmProposal({ request, env = process.env } = {}) {
  const url = typeof env?.[ADM_SIDECAR_URL_ENV] === "string" ? env[ADM_SIDECAR_URL_ENV].trim() : "";
  const cmd = typeof env?.[ADM_SIDECAR_CMD_ENV] === "string" ? env[ADM_SIDECAR_CMD_ENV].trim() : "";
  if (!url && !cmd) return { ok: false, reason: "scorer_unavailable" };
  const timeout = admTimeoutMsFromEnv(env);
  const input = JSON.stringify(request ?? {});
  let result;
  try {
    result = url
      ? spawnSync(process.execPath, ["-e", FETCH_HELPER, url], {
          input,
          encoding: "utf8",
          timeout,
          maxBuffer: MAX_BUFFER_BYTES,
          stdio: ["pipe", "pipe", "pipe"],
        })
      : spawnSync(cmd, {
          shell: true,
          input,
          encoding: "utf8",
          timeout,
          maxBuffer: MAX_BUFFER_BYTES,
          stdio: ["pipe", "pipe", "pipe"],
        });
  } catch (err) {
    return { ok: false, reason: "error", detail: String(err?.message ?? err) };
  }
  if (result.error) {
    if (result.error.code === "ETIMEDOUT") return { ok: false, reason: "timeout" };
    if (result.error.code === "ENOENT") return { ok: false, reason: "scorer_unavailable" };
    return { ok: false, reason: "error", detail: String(result.error.message ?? result.error.code ?? "spawn failed") };
  }
  if (result.signal) return { ok: false, reason: "timeout" };
  if (result.status !== 0) {
    const stderr = String(result.stderr ?? "").trim().slice(0, 240);
    return { ok: false, reason: "error", detail: `sidecar exited ${result.status}${stderr ? `: ${stderr}` : ""}` };
  }
  const text = String(result.stdout ?? "").trim();
  if (!text) return { ok: false, reason: "invalid_proposal", detail: "empty sidecar response" };
  try {
    const proposal = JSON.parse(text);
    if (!proposal || typeof proposal !== "object" || Array.isArray(proposal)) {
      return { ok: false, reason: "invalid_proposal", detail: "proposal is not a JSON object" };
    }
    return { ok: true, proposal };
  } catch {
    return { ok: false, reason: "invalid_proposal", detail: "sidecar response is not valid JSON" };
  }
}