// ── Tide gate probes (wire-tide-gate-verdict-into-settle 2.3) ────────────────
//
// `runTideGate` judges four machine checks, and the settle path must hand it a
// REAL verdict wherever the host already has one. Two of those verdicts live
// outside the dispatcher's own process, so they get one probe each:
//
//   · openspec — the change's own contract still validates. The probe runs
//     `openspec validate <changeId> --strict --json` in the project root and
//     reads the PARSED item verdict. Exit codes alone are not trusted: the CLI
//     exits 0 both for a valid change and for an unknown item (it reports the
//     latter as a `status` block), and a non-zero exit for a change with
//     validation errors is not guaranteed either — the JSON item is the one
//     signal that distinguishes pass from fail.
//   · ci — a CI verdict written by the CI lane into a file the host names
//     (`TIDE_CI_VERDICT_FILE` or the dispatcher's `ciVerdictFile`). No file is
//     not "green": the closest honest answer when nobody wrote a verdict is
//     `unknown`, which the gate refuses to fold into pass.
//
// Both probes are honest in the one direction that matters: an absent tool, an
// absent root, an unreadable file or unparseable output degrades to `unknown`
// and never to `pass` or to a fabricated `fail`.

import { execFile } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { promisify } from "node:util";
import { TASK_FIELDS } from "./tide-task-fields.js";

const execFileAsync = promisify(execFile);

const OPENSPEC_TIMEOUT_MS = 30_000;
const OPENSPEC_MAX_BUFFER = 8 * 1024 * 1024;
const TAIL_CHARS = 400;

/** Keep only the tail of a CLI blob: evidence is a sample, not a transcript. */
function tail(value, n = TAIL_CHARS) {
  const text = typeof value === "string" ? value : "";
  return text.length > n ? `…${text.slice(-n)}` : text;
}

function errorText(err) {
  return String(err?.message ?? err ?? "unknown error");
}

/**
 * Build the `probes.openspecValidate` hook for one task run.
 *
 * `root` is the OpenSpec project root (a worktree checkout carries `openspec/`).
 * A route that cannot locate it — no cwd, no root, missing directory, missing
 * CLI — returns `unknown` with the reason, so the gate reports the openspec
 * check as unjudged instead of silently green.
 */
export function buildOpenSpecProbe({
  root = null,
  timeoutMs = OPENSPEC_TIMEOUT_MS,
  exec = execFileAsync,
} = {}) {
  return async function openspecValidate(task) {
    const changeId = task?.[TASK_FIELDS.changeId];
    if (!changeId || typeof changeId !== "string") {
      return { status: "unknown", reason: "task carries no changeId" };
    }
    if (!root || typeof root !== "string") {
      return { status: "unknown", reason: "openspec root not configured (no worktree cwd)" };
    }
    if (!existsSync(root)) {
      return { status: "unknown", reason: `openspec root missing: ${root}` };
    }

    let stdout = "";
    try {
      const r = await exec("openspec", ["validate", String(changeId), "--strict", "--json", "--no-interactive"], {
        cwd: root,
        timeout: timeoutMs,
        maxBuffer: OPENSPEC_MAX_BUFFER,
        encoding: "utf8",
        stdio: ["ignore", "pipe", "pipe"],
      });
      stdout = r?.stdout ?? "";
    } catch (err) {
      // A spawn failure never ran anything; a killed run never finished judging.
      // Neither may be read as a verdict.
      if (err?.code === "ENOENT") return { status: "unknown", reason: "openspec CLI not installed" };
      if (err?.killed === true || err?.signal) return { status: "unknown", reason: "openspec validate timed out" };
      stdout = err?.stdout ?? "";
      // A non-zero exit may still carry the JSON item; without one there is no
      // verdict to read.
      if (!stdout.trim()) {
        return { status: "unknown", reason: `openspec validate could not run: ${errorText(err)}` };
      }
    }
    return openspecVerdict(stdout, String(changeId));
  };
}

/**
 * The JSON→verdict mapping, split out so it has one definition. Only a parsed
 * item's `valid` flag can produce pass/fail; anything else is unknown.
 */
export function openspecVerdict(stdout, changeId) {
  let parsed;
  try {
    parsed = JSON.parse(String(stdout ?? ""));
  } catch {
    return { status: "unknown", reason: "openspec output is not JSON" };
  }

  if (Array.isArray(parsed?.items)) {
    const items = parsed.items;
    // One requested change normally returns exactly one item; a single-item
    // response is accepted when the ids do not match verbatim (older CLI).
    const item = items.find((i) => i?.id === changeId) ?? (items.length === 1 ? items[0] : null);
    if (!item) return { status: "unknown", reason: `openspec reported no verdict for ${changeId}` };
    if (item.valid === true) return { status: "pass", output: "valid" };
    if (item.valid === false) {
      const issues = Array.isArray(item.issues) ? item.issues : [];
      const errors = issues.filter((i) => String(i?.level ?? i?.severity ?? "").toUpperCase() === "ERROR");
      const named = (errors.length > 0 ? errors : issues).map((i) => i?.message).filter(Boolean);
      return {
        status: "fail",
        reason: named.length > 0 ? named.join("; ") : `openspec rejected ${changeId}`,
        output: tail(JSON.stringify(issues)),
      };
    }
    return { status: "unknown", reason: "openspec returned an item without a valid flag" };
  }

  // The CLI's non-item shape: `{status:[{severity,code,message}]}`. An unknown
  // item means the contract could not be located here, which is not a failure.
  const statuses = Array.isArray(parsed?.status) ? parsed.status : [];
  const first = statuses[0];
  return {
    status: "unknown",
    reason: first?.message ?? "openspec returned no item verdict",
    code: first?.code ?? null,
  };
}

/**
 * Build the `probes.ci` hook from a verdict file the CI lane writes:
 *
 *   { "status": "pass"|"fail", "runId": "...", "url": "...", "reason": "..." }
 *
 * Anything other than a readable file carrying pass|fail is `unknown` — a
 * verdict nobody wrote is not a green run.
 */
export function buildCiProbe({ file = null, read = readFileSync } = {}) {
  return async function ciProbe() {
    if (!file || typeof file !== "string") {
      return { status: "unknown", reason: "CI verdict file not configured" };
    }
    let raw;
    try {
      raw = read(file, "utf8");
    } catch (err) {
      return { status: "unknown", reason: `CI verdict unreadable: ${path.basename(file)}`, error: errorText(err) };
    }
    let verdict;
    try {
      verdict = JSON.parse(String(raw ?? ""));
    } catch {
      return { status: "unknown", reason: "CI verdict file is not JSON" };
    }
    const status = verdict?.status;
    if (status !== "pass" && status !== "fail") {
      return { status: "unknown", reason: `CI verdict status '${String(status)}' is not pass|fail` };
    }
    return {
      status,
      runId: verdict.runId ?? null,
      url: verdict.url ?? null,
      reason: verdict.reason ?? null,
      at: verdict.at ?? null,
    };
  };
}
