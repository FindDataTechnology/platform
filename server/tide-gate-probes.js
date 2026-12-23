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
//
// One case is NOT `unknown` (tide-runtime-truth 1.1): a repo with no git remote
// at all. CI has nowhere to run there, so "nobody wrote a verdict" is not a
// missing judge — there is no judge to miss. That third word is
// `not_applicable`, and it is only ever emitted when ALL three predicate
// sources are absent (no verdict file, no ci-snapshot, no remote) so a repo
// that CAN be judged never loses its judge to this path.

import { execFile, execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { fileURLToPath } from "node:url";
import { TASK_FIELDS } from "./tide-task-fields.js";
import { imageSurfaceOf, imageTreeDigest, normalizeRepoPath } from "../scripts/lib/image-gate.mjs";
import { branchPointProof } from "./tide-snapshot-pin.js";

const execFileAsync = promisify(execFile);

// The ancestry check needs a checkout holding the gitee history. Derive it from
// this module instead of the host's cwd: callers do not pass repoRoot, and a
// service/regate process is not guaranteed to start in the repo.
const DEFAULT_REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

const OPENSPEC_TIMEOUT_MS = 30_000;
const OPENSPEC_MAX_BUFFER = 8 * 1024 * 1024;
const TAIL_CHARS = 400;
const SNAPSHOT_LIMIT = 20;
const SNAPSHOT_BASE_RE = /\bsnapshot:\s*paas\s+gitee\/main\s+([0-9a-f]{7,40})\b/i;

/** Keep only the tail of a CLI blob: evidence is a sample, not a transcript. */
function tail(value, n = TAIL_CHARS) {
  const text = typeof value === "string" ? value : "";
  return text.length > n ? `…${text.slice(-n)}` : text;
}

function errorText(err) {
  return String(err?.message ?? err ?? "unknown error");
}

/** The gitee base named by a public snapshot commit's first message line. */
export function snapshotBaseOf(message) {
  return String(message ?? "").split("\n")[0].match(SNAPSHOT_BASE_RE)?.[1] ?? null;
}

/** Parse the `gh api .../commits --jq` tab lines once, for mapping AND ancestry. */
export function snapshotCommitsOf(stdout) {
  return String(stdout ?? "")
    .split("\n")
    .map((line) => line.split("\t"))
    .filter(([sha]) => /^[0-9a-f]{40}$/.test(sha ?? ""))
    .map(([sha, message]) => ({ sha, baseSha: snapshotBaseOf(message), message: message ?? "" }));
}

/**
 * Judge CI runs the same way for the card and for a candidate snapshot.
 * Ancestry passes ALL of the snapshot's runs (no workflow filter): a snapshot's
 * greenness is its full CI, so a workflow filter would silently shrink the
 * evidence. The real shape is pinned in tide-gate-probes.ancestry.test.js.
 */
export function ciVerdictOfRuns({ runs = [], slug = null } = {}) {
  const mine = Array.isArray(runs) ? runs : [];
  if (mine.length === 0) return { status: "unknown", reason: "no CI runs to judge" };
  // A cancelled run is not a verdict on the code: GitHub cancels the run of a
  // superseded snapshot push, and the tiering reader already treats it as a
  // non-failure (scripts/test-tide-ci-reader-tiering.mjs). Counting it as fail
  // let a cancelled snapshot whose message names the judged sha hide the newer
  // GREEN snapshot covering the same tree (measured 2026-12-22: snapshot
  // 08581de cut from ff08bd712a had its CI cancelled by the superseding
  // snapshot ff1c537; the message map picked 08581de and read "fail").
  const NEUTRAL = new Set(["cancelled", "neutral"]);
  const bad = mine.filter((r) => r?.conclusion && r.conclusion !== "success" && r.conclusion !== "skipped" && !NEUTRAL.has(r.conclusion));
  const pending = mine.filter((r) => !r?.conclusion || r?.status !== "completed");
  const pick = (r) => ({
    runId: r.databaseId ?? null,
    url: r.databaseId ? `https://github.com/${slug}/actions/runs/${r.databaseId}` : null,
    reason: `${r.workflowName ?? r.name ?? "CI"}: ${r.conclusion || r.status}`,
  });
  if (bad.length) return { status: "fail", ...pick(bad[0]), failures: bad.map((r) => `${r.workflowName ?? r.name}:${r.conclusion}`) };
  if (pending.length) return { status: "unknown", reason: `CI still running (${pending.length})`, ...pick(pending[0]) };
  // Only neutral outcomes (cancelled/neutral) → no green run, no verdict.
  if (mine.every((r) => NEUTRAL.has(r?.conclusion))) return { status: "unknown", reason: `CI run has no verdict (${mine.length} neutral)`, ...pick(mine[0]) };
  return { status: "pass", ...pick(mine[0]), runs: mine.length };
}

/** 0/1 are git's answer; anything else (including a spawn error) is "cannot judge". */
async function gitIsAncestorOf({ candidate, base, repoRoot, gitExec, git }) {
  if (!candidate || !base || String(candidate).length < 7 || String(base).length < 7) return null;
  if (typeof repoRoot !== "string" || repoRoot.trim() === "") return null;
  try {
    await gitExec(git, ["-C", repoRoot, "merge-base", "--is-ancestor", String(candidate), String(base)], {
      timeout: 10_000,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    });
    return true;
  } catch (err) {
    if (err?.status === 1 || err?.code === 1) return false;
    return null;
  }
}

/**
 * After both run paths miss: scan green snapshots and judge pass only when the
 * card commit is an ancestor of one of their bases. A newer snapshot that
 * excludes the card is not evidence against an older one that included it —
 * the spec says "any green baseline", so keep looking.
 */
async function ancestryVerdictOf({ candidate, snapshots, listMine, gitExec, git, repoRoot, slug }) {
  if (!candidate || String(candidate).length < 7) return null;
  for (const snap of snapshots.slice(0, SNAPSHOT_LIMIT)) {
    if (!snap.baseSha) continue;
    // Local git first: a base that does not contain the card can never judge
    // it, so do not spend a remote run-list call on it (up to SNAPSHOT_LIMIT
    // sequential gh calls when runs are fetched before ancestry is known).
    const ancestor = await gitIsAncestorOf({ candidate, base: snap.baseSha, repoRoot, gitExec, git });
    if (ancestor !== true) continue;
    let runs;
    try {
      runs = await listMine(snap.sha);
    } catch {
      continue; // an unreadable CI verdict is not a green snapshot
    }
    const verdict = ciVerdictOfRuns({ runs, slug });
    if (verdict.status !== "pass") continue;
    if (!runs.some((r) => r?.conclusion === "success")) continue; // skipped-only is not green
    return { ...verdict, reason: `${verdict.reason} (ancestry: ${String(candidate).slice(0, 9)} ⊆ ${snap.baseSha.slice(0, 9)})` };
  }
  return null;
}

function withResolvedVia(verdict, via) {
  return { ...verdict, resolvedVia: via };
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

    // Directory completeness BEFORE validate (2026-12-13): a change dir holding
    // only notes/ still passes `openspec validate` reporting "No deltas found" —
    // the collector kept half the tree and every reader saw a valid change.
    // A deliverable change must carry its contract: legacy = proposal.md +
    // specs/; plan change = proposal.md + tasks.yaml. Anything else fails here
    // with the real story instead of a downstream "No deltas" shrug.
    {
      const dir = path.join(root, "openspec", "changes", String(changeId));
      if (existsSync(dir)) {
        // A ghost dir (notes/ left behind after the change was archived) is not
        // a half-collected tree: when the change already sits in archive/, the
        // completeness rule does not apply — let validate fall through to its
        // archived face below. Measured 2026-12-23: after the merge landed the
        // archive commit on main, a leftover untracked
        // `openspec/changes/<id>/notes/` in the checkout made the merge card's
        // openspec gate fail with "change directory incomplete".
        let archivedEntry = false;
        try {
          const archDir = path.join(root, "openspec", "changes", "archive");
          archivedEntry = existsSync(archDir) && readdirSync(archDir).some((d) => String(d).endsWith(`-${changeId}`));
        } catch { archivedEntry = false; }
        const has = (n) => existsSync(path.join(dir, n));
        const withSpecs = has("proposal.md") && has("specs");
        const withPlan = has("proposal.md") && (has("tasks.yaml") || has("tasks.md"));
        if (!archivedEntry && !withSpecs && !withPlan) {
          return {
            status: "fail",
            reason: `change directory incomplete: ${changeId} lacks proposal.md/specs/tasks — collector kept half the tree (收编不完整)`,
          };
        }
      }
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
    const verdict = openspecVerdict(stdout, String(changeId));
    // Archived changes read as ambiguous to the active-face validate; retry on
    // the archived face before giving up (the gate must not kill a card whose
    // archival IS its success state — 2026-12-11).
    // Two active-face symptoms both mean "this change may have been archived":
    //   · "Ambiguous item …"  — an archived change AND a same-named spec exist;
    //   · "Unknown item …"    — only the archived change exists (no spec
    //     collision), which is the COMMON case (measured 2026-12-11 on
    //     decouple-local-from-registry: the ambiguity-only trigger missed it).
    // A genuine typo also lands here; the archived face just won't match it and
    // the verdict honestly stays unknown.
    // A THIRD active-face symptom: an archived change whose specs were synced
    // at archive time now fails with "No deltas found" (the active face sees
    // the leftover change dir's specs/ as empty deltas). Same remedy — ask the
    // archived face; a live change genuinely missing deltas will still fail
    // there (archived face reports it invalid), so this cannot launder a real
    // contract error.
    const archivedSymptom = verdict.status === "unknown" && /ambiguous|unknown item/i.test(String(verdict.reason ?? ""))
      || verdict.status === "fail" && /no deltas found/i.test(String(verdict.reason ?? ""));
    if (archivedSymptom) {
      // Ambiguous = a ghost `openspec/changes/<id>/` (notes/ only, left over
      // from before the archive) collides with the archived change's synced
      // spec. A clean checkout validates that spec; resolve the ambiguity the
      // CLI itself suggests (--type spec) before falling into --archived —
      // whose verdict fails on the archived entry's unchecked task boxes and
      // would block a merge card whose archive DID land (measured 2026-12-23:
      // tide-landing-truthful archived tasks.md 1/4 ticked → archived face
      // invalid; clean lane wt passed via the spec face).
      if (/ambiguous/i.test(String(verdict.reason ?? ""))) {
        try {
          const s = await exec("openspec", ["validate", String(changeId), "--type", "spec", "--strict", "--json", "--no-interactive"], {
            cwd: root,
            timeout: timeoutMs,
            maxBuffer: OPENSPEC_MAX_BUFFER,
            encoding: "utf8",
            stdio: ["ignore", "pipe", "pipe"],
          });
          const specVerdict = openspecVerdict(s?.stdout ?? "", String(changeId));
          if (specVerdict.status !== "unknown") return specVerdict;
        } catch (err) {
          const specVerdict = openspecVerdict(err?.stdout ?? "", String(changeId));
          if (specVerdict.status !== "unknown") return specVerdict;
        }
      }
      // `validate --archived` exits 1 whenever ANY archived entry has
      // unfinished tasks — the JSON we need is still on stdout, so read the
      // error's stdout too (the first live run swallowed it and stayed
      // unknown against a perfectly archived change).
      let archivedOut = "";
      try {
        const a = await exec("openspec", ["validate", "--archived", "--json", "--no-interactive"], {
          cwd: root,
          timeout: timeoutMs,
          maxBuffer: OPENSPEC_MAX_BUFFER,
          encoding: "utf8",
          stdio: ["ignore", "pipe", "pipe"],
        });
        archivedOut = a?.stdout ?? "";
      } catch (err) {
        archivedOut = err?.stdout ?? "";
      }
      if (archivedOut.trim()) {
        const archived = archivedVerdict(archivedOut, String(changeId));
        if (archived.status !== "unknown") return archived;
      }
    }
    return verdict;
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
 * The ARCHIVED fallback, split out for one caller shape: a change that has been
 * archived makes `validate <id>` answer `ambiguous_item` (archive renamed it to
 * `<date>-<id>` while the merged spec now carries the bare id) — the archived
 * change then LOOKS dead to the gate even though its archival is exactly the
 * success state (measured 2026-12-11, audit-ledger-plugin; b5's equivalent
 * manual judgment confirmed valid:true). Falls back to `--archived --json` and
 * matches the id by its `<date>-` prefix; tasks-all-ticked is part of valid.
 */
export function archivedVerdict(stdout, changeId) {
  let parsed;
  try {
    parsed = JSON.parse(String(stdout ?? ""));
  } catch {
    return { status: "unknown", reason: "openspec --archived output is not JSON" };
  }
  const items = Array.isArray(parsed?.items) ? parsed.items : [];
  const item = items.find((i) => i?.id === changeId || String(i?.id ?? "").endsWith(`-${changeId}`));
  if (!item) return { status: "unknown", reason: `no archived entry matches ${changeId}` };
  if (item.valid === true) return { status: "pass", output: `archived as ${item.id}` };
  return { status: "fail", reason: `archived entry ${item.id} is invalid`, output: tail(JSON.stringify(item.issues ?? [])) };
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

// ── ci `not_applicable`: a repo with no remote has no CI to judge ───────────
//
// G8 sub-item (tide-runtime-truth 1.1). A local-only repo (b7's jobseeker-presets
// was the first) has no GitHub slug, no snapshot commit and no verdict file, so
// every CI predicate source is absent. The old probe answered `unknown`, which
// is the word for "cannot judge" — but nothing here is unjudgeable: the judge
// does not exist. Reading that as unknown keeps the card permanently
// undecidable (a ci check that can never become pass), while reading it as
// `pass` would be a fabricated green. The honest third word is
// `not_applicable`.
//
// The decision is pure and takes its observations as arguments (remotes read by
// `gitRemoteNamesOf`), so the three-condition rule is testable without a repo:
//   file  — a CI verdict file exists (`TIDE_CI_VERDICT_FILE` / `ciVerdictFile`)
//   snapshotSha — a ci-snapshot commit was handed in (`tide-regate --ci-snapshot`)
//   remotes — the repo's git remotes; ANY remote keeps the old path
// Absent means ABSENT: an unreadable repo returns remotes=null and this answers
// null (never "no remote") — a probe must not launder "could not read" into
// "not applicable".

/** The one reason a `not_applicable` ci check carries (tasks.md 1.1 wording). */
export const NO_CI_PREDICATE_REASON = "no CI predicate source for a remote-less repo";

/** Why a repo with a remote but no CI-shaped workflow reads `not_applicable`. */
export const NO_CI_WORKFLOW_REASON = "no CI-shaped workflow exists in this repo";

/**
 * The `not_applicable` verdict for a repo whose workflow inventory contains NO
 * workflow the ci filter could ever match, or null when one can.
 *
 * 2026-12-18 (logto-manifest-in-infra): fd-infra-deploy has a github remote but
 * its workflows are mirror-to-gitee / substrate-kernel-health — nothing named
 * "CI" or containing "ci", so `gh run list --commit` filtered to [] forever and
 * every deploy-repo card answered ci=unknown permanently (a check that can
 * never become pass). Same shape as the remote-less case above: the judge does
 * not exist. null when the inventory is unreadable — never launder "could not
 * read" into "not applicable".
 */
export function ciWorkflowAbsentOf({ workflowNames = null, workflow = DEFAULT_CI_WORKFLOW } = {}) {
  if (!Array.isArray(workflowNames)) return null;
  const wf = String(workflow ?? "").toLowerCase();
  if (!wf) return null;
  const hit = workflowNames.some((n) => {
    const s = String(n ?? "").toLowerCase();
    return s === wf || s.includes(wf);
  });
  if (hit) return null;
  return { status: "not_applicable", reason: NO_CI_WORKFLOW_REASON };
}

/** A repo's workflow names via gh, or null when the query fails (unreadable). */
export function githubWorkflowNamesOf(slug, { gh = "gh", exec = null } = {}) {
  if (!slug) return null;
  try {
    const run = exec ?? execFileSync;
    const out = run(gh, ["workflow", "list", "--repo", slug, "--json", "name", "--jq", ".[].name"], {
      encoding: "utf8",
      timeout: 20_000,
      stdio: ["ignore", "pipe", "ignore"],
    });
    return String(out ?? "").split("\n").map((l) => l.trim()).filter(Boolean);
  } catch {
    return null;
  }
}

/**
 * A repo's git remote names, or null when they cannot be read (no path, not a
 * repo, git missing). null is "cannot tell" and must never be read as [].
 */
export function gitRemoteNamesOf(loc, { exec = execFileSync } = {}) {
  if (typeof loc !== "string" || loc.trim() === "") return null;
  try {
    const out = exec("git", ["-C", loc, "remote"], {
      encoding: "utf8",
      timeout: 5_000,
      stdio: ["ignore", "pipe", "ignore"],
    });
    return String(out ?? "").split("\n").map((l) => l.trim()).filter(Boolean);
  } catch {
    return null;
  }
}

/**
 * The `not_applicable` verdict for a card whose ci predicate cannot exist, or
 * null when a predicate source is present (the normal chain judges then).
 *
 * ALL THREE must be absent; one source is enough to keep the old path, so a
 * repo that CAN be judged never silently loses its judge.
 */
export function ciNotApplicableOf({ file = null, snapshotSha = null, remotes = null } = {}) {
  if (file) return null;
  if (snapshotSha) return null;
  if (!Array.isArray(remotes)) return null;
  if (remotes.length > 0) return null;
  return { status: "not_applicable", reason: NO_CI_PREDICATE_REASON };
}

/**
 * Build the `probes.ci` hook for a remote-less repo, or NULL when this card has
 * a CI predicate source after all.
 *
 * Returning null (not a probe that answers `unknown`) is deliberate: the caller
 * must leave the existing chain untouched for every other repo — a wire that
 * always overrides ci would replace the github/snapshot bridge with a weaker
 * probe, which is how a working judge gets lost.
 */
export function buildCiNotApplicableProbe({
  repoLoc = null,
  file = null,
  snapshotSha = null,
  envFile = process.env.TIDE_CI_VERDICT_FILE ?? null,
  exec = execFileSync,
} = {}) {
  const verdict = ciNotApplicableOf({
    file: file ?? envFile ?? null,
    snapshotSha,
    remotes: gitRemoteNamesOf(repoLoc, { exec }),
  });
  if (!verdict) return null;
  return async function ciNotApplicable() {
    return { ...verdict };
  };
}

/**
 * Build the `probes.ci` hook that asks GITHUB for the real CI verdict on a
 * commit — not a locally-written file nobody produces. When the task's repo is
 * a GitHub slug (owner/name) and a commit sha is known, `gh run list --commit`
 * answers "did CI pass on this exact commit". Anything else (not GitHub, gh
 * missing, no runs yet) is `unknown` — a verdict we did not read is never green.
 *
 * This is what makes "GitHub CI 作判据" true: the gate queries the remote CI,
 * rather than trusting a verdict file some lane would have to write.
 *
 * @param {{ slug: string, sha: string, workflow?: string|null, gh?: string }} opts
 *   slug — "owner/name"; sha — the commit; workflow — optional workflow file name
 */
// The `ci` check's NAME promises "this card's CI is green". It used to judge
// EVERY workflow run on the snapshot commit (CI, image, image-build-check,
// miniapp-ci, app-build, app-e2e) — so one flaky TCR 504 in image-build-check
// or one unrelated e2e red judged every waiting card in the ledger block
// (measured 2026-12-14: ~60 cards blocked by one shard-4 flake, finddata-39's
// "judge domain wider than its name"). The default narrows to the code suite;
// callers that legitimately care about another workflow pass `workflow`
// explicitly (the reader's judge-fix path already enumerates failing runs
// per workflow on its own).
export const DEFAULT_CI_WORKFLOW = "CI";

export function buildGithubCiProbe({ slug, sha, fallbackSha = null, workflow = DEFAULT_CI_WORKFLOW, gh = "gh", exec = null, repoRoot = DEFAULT_REPO_ROOT, git = "git", gitExec = execFileAsync, isAncestor = null, workflowNamesOf = null } = {}) {
  return async function githubCiProbe() {
    if (!slug || !sha) return { status: "unknown", reason: "repo slug or commit sha not provided for CI probe", resolvedVia: null };
    const run = exec ?? promisify(execFile);
    let resolvedVia = null;
    let relation;
    let base;
    const judged = String(sha);
    // `gh run list --commit` matches the FULL 40-char sha only; a short sha (from
    // the task card) returns []. Resolve it first when we were handed a short one.
    let full = String(sha);
    // Map a gitee-side sha (a task baseSha, or a repo's gitee/main) to the
    // public SNAPSHOT commit that names it, via the commit message. Returns the
    // 40-char snapshot sha or null. Commit messages carry 7-char gitee shas; task
    // cards carry 9-40 — match both prefixes. The SAME snapshot list also feeds
    // the ancestry fallback below, so no second API shape is invented.
    let snapshots = [];
    try {
      // jq needs ESCAPED \t and \n inside its string literal — a real tab or
      // newline (what a plain JS "\t" becomes) makes jq reject the program,
      // and the catch below would silently eat the whole mapping.
      const jqProgram = '.[] | "\\(.sha)\\t\\(.commit.message | split("\\n")[0])"';
      const { stdout: snapOut } = await run(gh, ["api", `repos/${slug}/commits?per_page=60`, "--jq", jqProgram], { timeout: 30_000, maxBuffer: 8 << 20 });
      snapshots = snapshotCommitsOf(snapOut);
    } catch { /* no snapshot list: mapping and ancestry both stay honest */ }
    const mapThroughSnapshot = (candidate) => {
      if (String(candidate).length < 7) return null;
      const prefixes = [String(candidate).slice(0, 9), String(candidate).slice(0, 7)];
      const hit = snapshots.find(({ message }) => message && prefixes.some((pfx) => message.includes(pfx)));
      return hit?.sha ?? null;
    };
    const mapped = mapThroughSnapshot(full);
    if (mapped) {
      full = mapped;
      resolvedVia = "snapshot-message";
    }
    // Resolve a short sha to its full 40 onto the public mirror. A worktree HEAD
    // that was never pushed does NOT resolve here — that is the electrify 4.x
    // gap, and it must fall THROUGH to the pushed-base fallback below, not
    // return early (the early return was a real bug: the fallback only fired on
    // "resolved but no run", never on "cannot resolve at all").
    let resolveError = null;
    if (full.length < 40) {
      try {
        const { stdout } = await run(gh, ["api", `repos/${slug}/commits/${full}`, "--jq", ".sha"], { timeout: 20_000 });
        const resolved = String(stdout ?? "").trim();
        if (/^[0-9a-f]{40}$/.test(resolved)) full = resolved;
      } catch (err) {
        resolveError = `cannot resolve commit ${String(sha).slice(0, 9)}: ${String(err?.message ?? err).slice(0, 120)}`;
      }
    }
    // A resolve error used to return `unknown` here (before the ancestry
    // fallback below), which skipped the very judge this change exists to add:
    // an unpushed worktree's short sha cannot be resolved on the mirror, yet
    // local git can still prove it is an ancestor of a green snapshot base.
    // Keep the error for the final unknown; let ancestry judge first.
    const listMine = async (commit, { allRuns = false } = {}) => {
      const args = ["run", "list", "--repo", slug, "--commit", commit, "--limit", "20", "--json", "name,status,conclusion,workflowName,databaseId,headSha"];
      const { stdout } = await run(gh, args, { timeout: 30_000, maxBuffer: 8 << 20 });
      let runs;
      try { runs = JSON.parse(stdout || "[]"); } catch { runs = []; }
      if (!Array.isArray(runs)) return [];
      // Preserve the caller's workflow filter on the card path (spec: main path
      // unchanged); ancestry asks for allRuns to judge the snapshot's full CI.
      if (allRuns || !workflow) return runs;
      // Case-insensitive: platform's workflow is "CI", the engine repos ship
      // "ci" — an exact-match filter silently dropped every engine run and the
      // gate answered "no CI run" forever (measured 2026-12-16, freshness 2.1).
      const wf = String(workflow).toLowerCase();
      return runs.filter((r) => String(r.workflowName ?? "").toLowerCase() === wf || String(r.name ?? "").toLowerCase().includes(wf));
    };
    let mine = [];
    if (!resolveError) {
      try {
        mine = await listMine(full);
      } catch (err) {
        // A failed list on the card's own commit must NOT short-circuit the
        // ancestry fallback: snapshot runs are fetched separately and may still
        // prove this card green. Keep the error for the final unknown instead.
        resolveError = `gh run list failed: ${String(err?.message ?? err).slice(0, 160)}`;
      }
    }
    // A task dispatched from an unpushed worktree carries the worktree HEAD as
    // baseSha — a commit the public mirror never saw and CI never ran. That is
    // the ELECTRIFY 4.x structural gap (measured 2026-12-11: 20 ready tasks,
    // none of their baseShas map to a CI run). The honest bridge: when the
    // primary commit has no run, judge the repo's PUSHED base (gitee/main →
    // snapshot) instead — a green there means the code the task branched from
    // passed CI. Only a run we actually read becomes a verdict.
    if (mine.length === 0 && fallbackSha && String(fallbackSha) !== full) {
      let precomputedAncestor = null;
      if (typeof isAncestor !== "function") {
        // The gate asks exactly one question — is the pushed base an ancestor
        // of the judged commit (B ≤ J)? Ask it with THIS probe's async git
        // helper; makeGitIsAncestor's spawnSync `status` read never matches the
        // promisified gitExec (every check would answer null → "unproven").
        precomputedAncestor = await gitIsAncestorOf({ candidate: String(fallbackSha), base: sha, repoRoot, gitExec, git });
      }
      // gate-snapshot-pin-discipline R2: adopting the pushed base's run is the
      // WEAK relation — PROVE base ≤ judged in the task repo first, then label
      // it `branch_point`, never `covers`. Unrelated/unreadable stays unknown
      // and names both shas (measured 2026-12-12: a green from an older tree).
      // The oracle must be the ASYNC question this probe already asks
      // (gitIsAncestorOf); makeGitIsAncestor reads spawnSync's `status`, which
      // the promisified gitExec never returns — every check would answer null
      // and the fallback path would dead-end at "unproven" (fail-safe, but the
      // ancestry judge this feature exists for never fires).
      const ancestorAnswer = typeof isAncestor === "function"
        ? isAncestor
        : (() => precomputedAncestor);
      const proof = branchPointProof({
        baseSha: fallbackSha,
        judgedSha: sha,
        isAncestor: ancestorAnswer,
      });
      if (proof.relation !== "branch_point") {
        return {
          status: "unknown",
          reason: `pushed base ${String(fallbackSha).slice(0, 9)} cannot stand for judged ${String(sha).slice(0, 9)}: ${proof.reason}`,
          relation: proof.relation,
          base: String(fallbackSha),
          judged: String(sha),
        };
      }
      const mappedFallback = mapThroughSnapshot(fallbackSha);
      const fallbackFull = mappedFallback ?? String(fallbackSha);
      try {
        const fbMine = await listMine(fallbackFull);
        if (fbMine.length > 0) {
          mine = fbMine;
          full = fallbackFull;
          base = String(fallbackSha);
          relation = "branch_point";
          resolvedVia = mappedFallback ? "snapshot-message" : null;
        }
      } catch { /* fallback is best-effort; stay unknown below */ }
    }
    if (mine.length === 0) {
      const ancestry = await ancestryVerdictOf({
        candidate: String(sha),
        snapshots,
        listMine: (commit) => listMine(commit, { allRuns: true }),
        gitExec, git, repoRoot, slug,
      });
      if (ancestry) {
        const a = withResolvedVia(ancestry, "ancestry");
        return { ...a, relation, base, judged, snapshotPin: relation === "branch_point" ? { snapshotSha: full, snapshotBaseSha: base, judgedSha: judged, relation } : null };
      }
      if (resolveError) return { status: "unknown", reason: resolveError, resolvedVia, relation, base, judged, snapshotPin: null };
      // A repo with a remote but NO CI-shaped workflow can never produce a run
      // the filter matches — that is the judge not existing, not evidence
      // pending (2026-12-18 fd-infra-deploy). The ancestry path above still
      // runs first: a green snapshot covering the tree remains a real verdict.
      const absent = ciWorkflowAbsentOf({
        workflowNames: typeof workflowNamesOf === "function" ? await workflowNamesOf() : null,
        workflow,
      });
      if (absent) return { ...absent, resolvedVia, relation, base, judged, snapshotPin: null };
      return {
        status: "unknown",
        reason: `no CI run for commit ${full.slice(0, 9)} yet${fallbackSha ? ` (nor for its pushed base ${String(fallbackSha).slice(0, 9)})` : ""}`,
        resolvedVia,
        relation,
        base,
        judged,
        snapshotPin: null,
      };
    }
    const verdict = withResolvedVia(ciVerdictOfRuns({ runs: mine, slug }), resolvedVia);
    if (verdict.status === "unknown" && mine.length > 0) {
      // The run we mapped cannot judge (cancelled by a superseding snapshot /
      // neutral / incomplete). A GREEN snapshot covering the card still can:
      // the ancestry judge is the same one the no-run path uses, and it only
      // ever returns a pass read from a green snapshot's runs.
      const ancestry = await ancestryVerdictOf({
        candidate: String(sha),
        snapshots,
        listMine: (commit) => listMine(commit, { allRuns: true }),
        gitExec, git, repoRoot, slug,
      });
      if (ancestry) {
        const a = withResolvedVia(ancestry, "ancestry");
        return { ...a, relation, base, judged, snapshotPin: relation === "branch_point" ? { snapshotSha: full, snapshotBaseSha: base, judgedSha: judged, relation } : null };
      }
    }
    const snapshotPin = relation === "branch_point" ? { snapshotSha: full, snapshotBaseSha: base, judgedSha: judged, relation } : null;
    return { ...verdict, relation, base, judged, snapshotPin };
  };
}

/**
 * Build an acceptance probe kind `http-status` — a REMOTE surface check for a
 * deployed/browser target (ego-driven pages hit the same URL). Returns
 * pass when the URL answers with the expected status, fail on a definite wrong
 * status, unknown when it cannot be reached (a network blip is not a code fail).
 *
 *   acceptance: [{ kind: "http-status", target: "https://.../api/config", expect: 200 }]
 */
export function buildHttpStatusProbe({ fetchImpl = globalThis.fetch, timeoutMs = 15_000 } = {}) {
  return async function httpStatus(item) {
    const url = typeof item?.target === "string" ? item.target : null;
    if (!url) return { id: item?.id, status: "unknown", reason: "http-status needs a target URL" };
    const want = Number(item?.expect ?? 200);
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), timeoutMs);
    try {
      const res = await fetchImpl(url, { method: item?.method ?? "GET", signal: ctrl.signal, redirect: "manual" });
      const status = res.status === want ? "pass" : "fail";
      return { id: item?.id, status, evidence: { url, got: res.status, want } };
    } catch (err) {
      return { id: item?.id, status: "unknown", reason: `unreachable: ${String(err?.message ?? err).slice(0, 120)}` };
    } finally {
      clearTimeout(timer);
    }
  };
}

/**
 * Source digest of a worktree's IMAGE SURFACE (D2), including uncommitted and
 * untracked files. The temporary index is the point: probing an in-flight
 * worker worktree must not disturb its real staging area.
 */
export function worktreeImageDigestOf({
  cwd = null,
  dockerfileText = null,
  readFile = readFileSync,
  exec = execFileSync,
  env = process.env,
} = {}) {
  if (!cwd || typeof cwd !== "string") return null;
  let tmp = null;
  try {
    const text = dockerfileText ?? readFile(path.join(cwd, "Dockerfile"), "utf8");
    tmp = mkdtempSync(path.join(os.tmpdir(), "tide-image-gate-"));
    const gitEnv = { ...env, GIT_INDEX_FILE: path.join(tmp, "index") };
    const git = (args, opts = {}) => exec("git", ["-C", cwd, ...args], {
      encoding: "utf8", env: gitEnv, stdio: ["ignore", "pipe", "pipe"], timeout: 30_000, ...opts,
    });
    git(["add", "-A"]);
    const tree = String(git(["write-tree"])).trim();
    const listing = String(git(["ls-tree", "-r", "-z", tree], { maxBuffer: 64 << 20 }));
    const entries = [];
    for (const row of listing.split("\0")) {
      if (!row) continue;
      const [meta, file] = row.split("\t");
      if (!meta || !file) continue;
      entries.push({ path: normalizeRepoPath(file), blobSha: meta.trim().split(/\s+/)[2] });
    }
    const surface = imageSurfaceOf({ changedFiles: entries.map((e) => e.path), dockerfileText: text });
    if (!surface.relevant) return null;
    const keep = new Set(surface.matches.map((m) => m.file));
    return imageTreeDigest(entries.filter((e) => keep.has(e.path)));
  } catch {
    return null;
  } finally {
    if (tmp) { try { rmSync(tmp, { recursive: true, force: true }); } catch { /* best effort */ } }
  }
}

/**
 * Fifth gate check. Never fabricates a verdict: an unread worktree, a missing
 * Dockerfile or a doc-only diff returns `applicable:false` and the gate keeps
 * its four checks. An image-relevant diff with no matching verdict returns
 * `unknown` (fail-closed), naming the request command that produces one.
 */
export function buildImageGateProbe({
  task = null,
  evidence = null,
  cwd = null,
  digestOf = null,
  readVerdict = null,
  readFile = readFileSync,
  env = process.env,
} = {}) {
  return async function imageGateProbe(currentTask = task) {
    const skip = (reason) => ({ applicable: false, status: "not_applicable", reason, sourceDigest: null });
    if (env.TIDE_IMAGE_GATE === "off") return skip("TIDE_IMAGE_GATE=off — image check disabled");
    const changed = evidence?.changedFiles;
    if (!Array.isArray(changed)) return skip("changedFiles not supplied — cannot judge image surface");
    let dockerfileText;
    try {
      if (!cwd || typeof cwd !== "string") return skip("no worktree cwd — cannot read Dockerfile");
      dockerfileText = readFile(path.join(cwd, "Dockerfile"), "utf8");
    } catch (err) {
      return skip(`Dockerfile unreadable: ${errorText(err)}`);
    }
    const surface = imageSurfaceOf({ changedFiles: changed, dockerfileText });
    if (!surface.relevant) return skip("diff not image-relevant");
    const computed = typeof digestOf === "function"
      ? await digestOf({ cwd, changedFiles: changed, dockerfileText })
      : worktreeImageDigestOf({ cwd, dockerfileText, env });
    const sourceDigest = typeof computed === "string" ? computed : computed?.sourceDigest ?? null;
    if (!sourceDigest) {
      return { applicable: true, status: "unknown", reason: "sourceDigest unavailable — cannot judge the image verdict", sourceDigest: null, matches: surface.matches };
    }
    const changeId = currentTask?.[TASK_FIELDS.changeId] ?? task?.[TASK_FIELDS.changeId] ?? "<changeId>";
    const requestCommand = `node scripts/tide-image-gate.mjs request --change ${changeId} --worktree .`;
    if (typeof readVerdict !== "function") {
      return { applicable: true, status: "unknown", reason: `image verdict reader not wired for ${sourceDigest}; run ${requestCommand}`, sourceDigest, matches: surface.matches };
    }
    const detail = await readVerdict(sourceDigest);
    const conclusion = detail?.conclusion ?? detail?.status ?? null;
    if (!conclusion) {
      return { applicable: true, status: "unknown", reason: `no image verdict for sourceDigest ${sourceDigest}; run ${requestCommand}`, sourceDigest, matches: surface.matches };
    }
    const status = conclusion === "success" || conclusion === "pass" ? "pass" : "fail";
    return {
      applicable: true,
      status,
      reason: status === "pass" ? null : `image build ${conclusion} for sourceDigest ${sourceDigest}`,
      sourceDigest,
      verdict: detail,
      matches: surface.matches,
    };
  };
}
