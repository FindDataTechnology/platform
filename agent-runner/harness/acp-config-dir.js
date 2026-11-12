// ── ACP harness config-dir guard (harden-acp-credential-channel) ─────────────
//
// An ACP harness reads its credentials from the process environment (the
// Claude Agent SDK inside claude-code-acp takes ANTHROPIC_API_KEY /
// ANTHROPIC_AUTH_TOKEN), and the runner injects them per spawn — that is the
// channel, and add-harness-adapter D9 chose it deliberately. A settings file
// that carries the same values is therefore a SECOND copy with none of the
// upsides: the directory CLAUDE_CONFIG_DIR points at lives on the runner's
// persistent volume, so the copy outlives the process, is readable by anything
// in the pod, and rides volume backups. Measured 2026-11-12 on
// agent-runner-serving: /data/.claude-acp/settings.json at mode 0644 carried
// the live token (same sha256 prefix as the injected one), written by hand on
// 2026-10-14 and never touched since — drift, not code.
//
// So: at every spawn, strip credential values out of that settings file and
// tighten it to 0600. Non-credential settings (model, base URL) stay — dropping
// them would change behavior and buy nothing. The guard NEVER fails a spawn: a
// dirty file is a disclosure to log, not a reason to take the agent down, and
// an unparseable file is reported by path rather than silently rewritten.

import { chmodSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";

// Values that ARE credentials. Deliberately narrow: ANTHROPIC_BASE_URL and the
// model names are configuration, not secrets.
const CREDENTIAL_ENV_KEYS = ["ANTHROPIC_AUTH_TOKEN", "ANTHROPIC_API_KEY"];
const CREDENTIAL_TOP_KEYS = ["apiKey", "primaryApiKey"];

// Which keys in a parsed settings.json hold credentials — pure, so the policy is
// testable without touching a filesystem.
export function credentialKeysIn(settings) {
  if (!settings || typeof settings !== "object") return [];
  const found = [];
  const env = settings.env;
  if (env && typeof env === "object") {
    for (const key of CREDENTIAL_ENV_KEYS) if (key in env) found.push(`env.${key}`);
  }
  for (const key of CREDENTIAL_TOP_KEYS) if (key in settings) found.push(key);
  return found;
}

// The directory the child will read — ONLY when the spawn names it explicitly.
//
// Deliberately no $HOME fallback. The CLI's own default ($HOME/.claude) is where
// a DEVELOPER's config lives too, and it carries env.ANTHROPIC_AUTH_TOKEN in the
// exact shape this guard strips: any code path that ran the guard over
// `process.env` on a workstation — a unit test that builds the registry with the
// ambient environment, say — would quietly delete the operator's own live
// credential and chmod their settings file. Measured 2026-11-12: this machine's
// ~/.claude/settings.json is exactly that shape. So the guard acts only where
// the runner itself pointed the child; a deployment that does not set
// CLAUDE_CONFIG_DIR is out of scope by construction (and the production ACP env
// does set it — it is an AGENT_RUNNER_ACP_ENV key).
export function configDirFor(env = {}) {
  const explicit = String(env.CLAUDE_CONFIG_DIR ?? "").trim();
  return explicit || null;
}

function withoutCredentials(settings) {
  const next = { ...settings };
  const env = settings.env && typeof settings.env === "object" ? { ...settings.env } : null;
  if (env) {
    for (const key of CREDENTIAL_ENV_KEYS) delete env[key];
    if (Object.keys(env).length) next.env = env;
    else delete next.env;
  }
  for (const key of CREDENTIAL_TOP_KEYS) delete next[key];
  return next;
}

// Strip and report. Returns a small receipt so callers/tests can assert what
// happened without parsing logs:
//   { ok, checked, present?, dropped?, path?, reason? }
export function sanitizeAcpConfigDir(env = {}, { log = console } = {}) {
  const warn = log.warn ?? log.log ?? (() => {});
  const note = log.info ?? log.log ?? (() => {});
  const dir = configDirFor(env);
  if (!dir) return { ok: true, checked: false };

  const file = path.join(dir, "settings.json");
  let raw;
  try {
    raw = readFileSync(file, "utf8");
  } catch (e) {
    // Absent is the normal case on a runner that never carried the drift.
    if (e.code === "ENOENT") return { ok: true, checked: true, present: false, path: file };
    warn(`[acp] harness config at ${file} is unreadable (${e.code ?? e.message}); spawn continues`);
    return { ok: false, checked: true, present: true, path: file, reason: e.code ?? "read_failed" };
  }

  let settings;
  try {
    settings = JSON.parse(raw);
  } catch {
    // Never rewrite a file we cannot parse: a blind write would drop the
    // operator's other settings, and a silent skip would read as "clean".
    warn(`[acp] harness config at ${file} is not valid JSON; leaving it untouched`);
    return { ok: false, checked: true, present: true, path: file, reason: "invalid_json" };
  }

  const dropped = credentialKeysIn(settings);
  if (dropped.length === 0) return { ok: true, checked: true, present: true, path: file, dropped: [] };

  try {
    writeFileSync(file, `${JSON.stringify(withoutCredentials(settings), null, 2)}\n`, { mode: 0o600 });
    // writeFileSync's mode only applies when it CREATES the file; an existing
    // 0644 settings file keeps its mode without this.
    chmodSync(file, 0o600);
  } catch (e) {
    warn(
      `[acp] harness config at ${file} carries ${dropped.join(", ")} but could not be rewritten (${e.code ?? e.message}); spawn continues`,
    );
    return { ok: false, checked: true, present: true, path: file, dropped, reason: e.code ?? "write_failed" };
  }

  note(`[acp] dropped credential keys from ${file}: ${dropped.join(", ")}`);
  return { ok: true, checked: true, present: true, path: file, dropped };
}
