#!/usr/bin/env node
// ── tide-regate: re-judge a settled task with today's evidence ──────────────
//
// electrify-tide-gate 4.1/4.2: a task that settled BEFORE the CI bridge
// existed carries `verdict: unknown, missing: ["ci"]` forever — its worktree
// was judged when "ci" had no predicate source. Now that gateProbesOf knows
// the gitee→snapshot mapping, re-running the gate on the SAME worktree with
// the SAME probes the dispatch path uses is the honest way to turn that
// unknown into a verdict (or confirm it stays unknown).
//
// What this does NOT do: invent evidence. changedFiles is a real git read of
// base_sha..worktree; ci is a real GitHub query; openspec is the real CLI.
// A probe that cannot judge stays `unknown` — re-gating never upgrades a
// verdict it cannot prove.
//
// USAGE
//   node scripts/tide-regate.mjs <taskId> [--json] [--dry-run] [--db path]
//        [--role verifier] [--merged <sha>]
//        [--ci-snapshot <sha>] [--ci-snapshot-base <sha>]
//        [--evidence-bundle <path>]
//
// --evidence-bundle <path>: override the verify-evidence-bundle manifest read
// by the verify-evidence-bundle gate check (default:
// openspec/changes/<change>/notes/verify-evidence/bundle.json inside the
// judged worktree). Verify + combined judge cards are blocked when that bundle
// is missing, invalid, tampered, or pins another commit; --merged mode skips
// the check so historical landed changes are not retroactively blocked.
//
// --merged <sha>: the task's worktree was COLLECTED into main (merge/cherry-pick
// commit <sha> exists in this repo's object store) and the worktree is gone.
// Judging the dead directory can only ever answer `unknown`. In this mode the
// merged tree IS the evidence: acceptance and openspec read the current tree
// (everything collected so far), and the CI probe judges <sha> directly — or,
// when <sha> was never pushed, falls back to the repo's pushed gitee/main the
// snapshot carried. Two checks prove the merge itself: the sha is reachable
// from HEAD, and the task's changed paths still exist in the merged tree.
//
// Appends a `task.gate` event (audit) and, on a PASS for a ready task, settles
// via completeTask (the 2.4 evidence guard enforces the full four-check set).
// A BLOCK for a ready, non-merge task walks the same ready→blocked edge
// completeTask uses (settleGateBlock — tide-regate-block-transition 1.1): a
// verdict that never moved the state left 19 cards permanently un-reworkable
// (measured 2026-12-14: rework only collects `status='blocked'`). `unknown`
// records the event and leaves the status untouched.
//
// F21: when the re-judged task is a VERIFY card, the verdict is ALSO filed as a
// `wave_reviews` row (`recordReview`, reviewer=tide-verifier). `admit` reads
// `latestReviewFor(taskId)` for each verify card, so a green gate with no row
// left `:verify` answering "missing" forever. pass files pass; block/unknown
// files block with the missing/failing checks as reasons — never a pass.
// Only kind=verify cards file: their task id IS the `:verify` segment admit
// asks for; filing from an implement/review card would land a verdict no
// reader asks for (and on a merge placeholder it would fake a merge review).

import { execFileSync } from "node:child_process";
import { createRequire } from "node:module";

// F27: a CommonJS-style `require` for the few dynamic readers below (they were
// written as require() while this file is ESM — every call threw and the bare
// catch hid it).
const requireNode = createRequire(import.meta.url);
import path from "node:path";
import { pathToFileURL } from "node:url";
import { gateProbesOf, githubSlugOfRemote, giteeBaseOf } from "../server/tide-dispatch.js";
import { buildCiProbe, buildGithubCiProbe, githubWorkflowNamesOf } from "../server/tide-gate-probes.js";
import { resolveBrowserBaseUrl } from "../server/browser-steps-probe.js";
import { snapshotRelation, parseSnapshotBaseFromMessage, ciVerdictForRelation, makeGitIsAncestor } from "../server/tide-snapshot-pin.js";
import { runTideGate } from "../server/tide-gate.js";
import { applyVerifyEvidenceGateCheck, evaluateVerifyEvidenceGate } from "../lib/verify-evidence-bundle.js";
import { writeVerifyNoteOnce } from "../lib/tide-verify-notes.js";
import { configureWaveLedgerDb, getTask, getWaveDb, listReviews, recordReview, recordTaskEvent, refreshEvidenceGate, completeTask, settleGateBlock, taskTransitionById, listTaskEvents, listTaskLedgerByChange } from "../lib/wave-ledger.js";
import { runCwdOf } from "../server/tide-task-card.js";

function arg(flags, name) {
  const i = flags.indexOf(`--${name}`);
  return i >= 0 ? flags[i + 1] : null;
}

/**
 * Read a flag that MUST carry a value. `arg()` alone answers null for a missing
 * value, and `null`/`""`/a following `--flag` would make the caller's
 * `if (value)` block vanish: `--ci-snapshot "$SNAP"` with SNAP unset expands to
 * a bare trailing flag, and the pin would be skipped while the CI judge silently
 * fell back to the moving gitee/main — a green from another tree that still
 * looks pinned. Refuse (exit 2) before any ledger work and name the flag.
 */
function requiredValue(flags, name) {
  const i = flags.indexOf(`--${name}`);
  if (i < 0) return null;
  const value = flags[i + 1];
  if (typeof value !== "string" || value.trim() === "" || value.startsWith("--")) {
    console.error(`--${name}: missing value — expected a sha, got ${value === undefined ? "nothing" : JSON.stringify(value)}`);
    console.error(`  remedy: pass --${name} <sha>; a bare or empty flag would otherwise leave the CI judge on the moving gitee/main, i.e. judgement of another tree`);
    process.exit(2);
  }
  return value;
}

/**
 * Commits that all prove the same code state as HEAD: HEAD itself plus any
 * tail of commits whose diff is confined to this change's own directory
 * (openspec/changes/<change>/). tide commits the verifier's notes/evidence
 * bundle AFTER the gate pass, so an auto-regate sees HEAD = notes commit one
 * step above the commit the bundle pinned; walking that notes-only tail keeps
 * the pin honest without forcing the verifier to amend history.
 */
export function bundleCommitCandidates(cwd, changeId) {
  const head = gitHeadOf(cwd);
  if (!head) return [];
  const out = [head];
  const change = String(changeId ?? "").trim();
  if (!change || !cwd) return out;
  const prefix = `openspec/changes/${change}/`;
  let cur = head;
  for (let i = 0; i < 20; i += 1) {
    let parent;
    let files;
    try {
      parent = execFileSync("git", ["-C", cwd, "rev-parse", "--verify", `${cur}^`], { encoding: "utf8", timeout: 5000, stdio: ["ignore", "pipe", "pipe"] }).trim();
      files = execFileSync("git", ["-C", cwd, "diff-tree", "--no-commit-id", "--name-only", "-r", cur], { encoding: "utf8", timeout: 5000 }).split("\n").map((l) => l.trim()).filter(Boolean);
    } catch { break; }
    if (!parent || parent === cur) break;
    if (files.length === 0 || !files.every((f) => f.startsWith(prefix))) break;
    out.push(parent);
    cur = parent;
  }
  return out;
}

function gitHeadOf(cwd) {
  if (!cwd) return null;
  try {
    return execFileSync("git", ["-C", cwd, "rev-parse", "HEAD"], { encoding: "utf8", timeout: 5000 }).trim() || null;
  } catch {
    return null;
  }
}

/**
 * Cards that owe a verification evidence bundle: a plan verify card
 * (kind=verify) and the combined review+verify judge card (kind=review but its
 * task id ends with --review-verify and it files the verifier-grade gate).
 */
export function isVerifyEvidenceCard(task) {
  return task?.kind === "verify" || String(task?.taskId ?? "").endsWith("--review-verify");
}

function gitFiles(cwd, baseSha) {
  if (!cwd || !baseSha) return null;
  try {
    const out = execFileSync("git", ["-C", cwd, "diff", "--name-only", baseSha, "--"], { encoding: "utf8", timeout: 20_000 });
    const untracked = execFileSync("git", ["-C", cwd, "ls-files", "--others", "--exclude-standard"], { encoding: "utf8", timeout: 20_000 });
    const files = [...new Set(`${out}\n${untracked}`.split("\n").map((l) => l.trim()).filter(Boolean))];
    return files.length ? files : null;
  } catch {
    return null;
  }
}

function evidenceOf(task) {
  // runCwd 的真值在 card.source.tide.runCwd（buildTideTaskCard 写入处）；
  // 旧读法 task.runCwd ?? task.card?.runCwd 落在 plan 卡上恒 null —— regate 便
  // 以主树为工作树判 lane 交付（acceptance 全红→重派→再超时的死循环，实测
  // 2026-12-15 facet-slot-policy-by-pack 1.1）。runCwdOf 是仓内唯一读取器。
  const cwd = runCwdOf(task) ?? task.repo ?? null;
  const baseSha = task.baseSha ?? task.base_sha ?? task.card?.baseSha ?? null;
  const changedFiles = gitFiles(cwd, baseSha);
  return {
    changedFiles,
    workspace: cwd,
    exitCode: 0, // the worktree's deliverable landed; only files+ci+openspec are re-judged
    output: "",
    artifacts: [],
  };
}

// ── ledger-repo-repoint 1.2: park task_ledger.repo on the canonical tree ────
//
// A lane worktree is ephemeral (收编 = worktree remove), but repo was frozen at
// dispatch and never fell back. Any row still ending in "-wt" makes regate and
// the acceptance probe judge a directory that may no longer exist.
export function canonicalRepoOf(repo, canonicalRepo) {
  return typeof repo === "string" && repo.endsWith("-wt") ? canonicalRepo : repo;
}

// The canonical tree is the non-worktree repo already carrying most ledger
// rows (the tide checkout). Data-derived so no machine-specific path is baked
// into the script; ties resolve lexically.
export function canonicalRepoFromRows(rows) {
  const counts = new Map();
  for (const row of rows ?? []) {
    const repo = typeof row === "string" ? row : row?.repo;
    if (typeof repo === "string" && repo && !repo.endsWith("-wt")) {
      counts.set(repo, (counts.get(repo) ?? 0) + 1);
    }
  }
  return [...counts.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))[0]?.[0] ?? null;
}

export function repointLedgerRepos({ db = getWaveDb(), canonicalRepo = null, now = Date.now() } = {}) {
  const rows = db.prepare("SELECT task_id, repo FROM task_ledger WHERE repo LIKE '%-wt'").all();
  const target = canonicalRepo ?? canonicalRepoFromRows(
    db.prepare("SELECT repo FROM task_ledger WHERE repo NOT LIKE '%-wt'").all()
  );
  if (!target) throw new Error("repoint-ledger: no canonical repo found in task_ledger");
  const update = db.prepare("UPDATE task_ledger SET repo = ?, updated_at = ? WHERE task_id = ?");
  const repointed = rows.map((row) => ({
    task_id: row.task_id,
    repo: canonicalRepoOf(row.repo, target),
  })).filter((row, i) => row.repo !== rows[i].repo);
  db.transaction(() => {
    for (const row of repointed) update.run(row.repo, now, row.task_id);
  })();
  return { scanned: rows.length, updated: repointed.length, canonicalRepo: target };
}

// ── F21: a verify card's verdict is a wave_reviews ROW ──────────────────────
//
// The ledger's verdict vocabulary is pass|block (`REVIEW_VERDICTS`). A gate
// `unknown` (e.g. ci has no run yet) is filed as `block` with the real
// missing/failing checks as reasons — the row must never read as a pass the
// gate did not prove. A coordinator override keeps its provenance in the
// reviewer name instead of impersonating the verifier role.
function reviewRecordOf(gate, { byRole = "verifier", overrideReason = null } = {}) {
  const reviewer = byRole === "coordinator" ? "tide-coordinator" : "tide-verifier";
  if (gate?.verdict === "pass") return { reviewer, verdict: "pass", reasons: [] };
  const reasons = [];
  const missing = Array.isArray(gate?.missing) ? gate.missing : [];
  if (missing.length > 0) reasons.push(`missing: ${missing.join(", ")}`);
  for (const c of gate?.checks ?? []) {
    if (c?.status === "pass") continue;
    reasons.push(`${c.id}: ${c.status}${c.reason ? ` — ${c.reason}` : ""}`);
  }
  if (reasons.length === 0) reasons.push(`gate verdict: ${gate?.verdict ?? "unknown"} (no failing check named)`);
  if (overrideReason) reasons.push(`coordinator override: ${overrideReason}`);
  return { reviewer, verdict: "block", reasons };
}

/**
 * File the verify card's row. Idempotent for the settle hook: auto-regate
 * re-judges every card, and a second identical conclusion must not mint a
 * second round on the same row (round noise, not new evidence).
 */
function fileVerifyReviewRow(task, gate, { byRole, overrideReason = null } = {}) {
  const rec = reviewRecordOf(gate, { byRole, overrideReason });
  let latest = null;
  try {
    latest = listReviews(task.waveId, { changeId: task.changeId })
      .filter((r) => r.taskId === task.taskId)
      .sort((a, b) => Number(b.round ?? 0) - Number(a.round ?? 0))[0] ?? null;
  } catch { /* unreadable history is not a reason to withhold a real verdict */ }
  if (latest && latest.verdict === rec.verdict && latest.reviewer === rec.reviewer) {
    return { filed: false, reason: "already-filed", row: latest };
  }
  const row = recordReview(task.waveId, {
    changeId: task.changeId,
    reviewer: rec.reviewer,
    verdict: rec.verdict,
    reasons: rec.reasons,
    taskId: task.taskId,
  });
  return { filed: true, row };
}

// ── verify-evidence-required 2.1: remote steel is the preferred browser ─────
//
// tide-dispatch wires the browser-steps runner ONLY when FACET_BROWSER_BASE_URL
// exists. When the caller leaves it unset, resolve it here before building the
// probes: cluster steel (fd-prod/steel :9223) first, local 127.0.0.1:3155 only
// as a logged fallback, and when neither answers leave the env unset so
// browser-steps answer unknown — never a fake pass.
export async function wireBrowserBaseUrl({ env = process.env, logger = console, isReachable } = {}) {
  if (String(env?.FACET_BROWSER_BASE_URL ?? "").trim()) {
    return { injected: false, reason: "env-set", baseUrl: env.FACET_BROWSER_BASE_URL, source: "env" };
  }
  const resolved = await resolveBrowserBaseUrl({ env, logger, ...(isReachable ? { isReachable } : {}) });
  if (!resolved.baseUrl) {
    return { injected: false, reason: "unreachable", baseUrl: null, source: resolved.source, warning: resolved.warning };
  }
  env.FACET_BROWSER_BASE_URL = resolved.baseUrl;
  return {
    injected: true,
    reason: "resolved",
    baseUrl: resolved.baseUrl,
    source: resolved.source,
    remote: resolved.remote,
    warning: resolved.warning,
  };
}

// ── gate-snapshot-pin-discipline 2.2: prove the snapshot before pinning ─────
//
// `--ci-snapshot` replaces the moving gitee/main fallback with ONE public
// snapshot so a peer push cannot strand half a settle batch. That pin is only
// honest when the snapshot is PROVEN to contain the judged commit: the snapshot
// subject `snapshot: paas <ref> <sha>` names its base B, and the snapshot may
// judge J only when J ≤ B (`equal|covers`). The reverse — B ≤ J, measured
// 2026-12-12: base 2440f93fa is an ANCESTOR of collection HEAD d764789bf — means
// the green is about an OLDER tree and must never be filed as pass.

function fullShaOrNull(value) {
  const sha = String(value ?? "").trim().toLowerCase();
  return /^[0-9a-f]{40}$/.test(sha) ? sha : null;
}

/**
 * Resolve a sha spelling to ONE exact commit in this repository. A 7-40 hex
 * token is the only accepted form — a ref (`HEAD`, `gitee/main`) is the moving
 * target this pin exists to stop, and a short prefix can name a different
 * commit in another clone. Returns the canonical 40-char sha, or null when git
 * cannot read that object here.
 */
function canonicalCommitSha({ repo, value }) {
  const token = String(value ?? "").trim().toLowerCase();
  if (!/^[0-9a-f]{7,40}$/.test(token)) return null;
  try {
    const out = execFileSync("git", ["-C", repo, "rev-parse", "--verify", `${token}^{commit}`], {
      encoding: "utf8", timeout: 10_000, stdio: ["ignore", "pipe", "ignore"],
    });
    return fullShaOrNull(out);
  } catch { return null; }
}

/**
 * A pin is a permanent audit handle: every sha it records must name one exact
 * commit that the relation query could actually read. Refuse before the gate
 * (exit 2 → no `task.gate` event, nothing settled) and say which value was
 * rejected, instead of filing a truncated spelling or blaming coverage for an
 * object that was never there.
 */
function refuseNotACommit({ flag, value, judged, snapshot }) {
  console.error(`${flag} "${value}": not a commit — this worktree's git cannot read it as one exact commit object (refs move; a short prefix can name a different commit elsewhere)`);
  console.error(`  judged ${judged} · snapshot ${snapshot}`);
  console.error(`  remedy: pass the full 40-char sha of a commit present in this repository (the snapshot base must be readable here because the ancestor proof runs against this object store)`);
  process.exit(2);
}

/**
 * The base a snapshot commit NAMES IN ITS OWN SUBJECT, read from this
 * repository's object store. `null` when the object is not here (a public
 * snapshot normally lives in another repo) or its subject is not the
 * documented `snapshot: paas <ref> <sha>` shape — an absent claim is not a
 * contradiction, so callers must treat null as "nothing to check", never as a
 * refusal. The returned value is canonicalised locally when it resolves; a
 * subject token this repo cannot resolve comes back as the token itself, to be
 * compared as a prefix.
 */
function localSnapshotSubjectBase({ repo, snapshotSha }) {
  if (!fullShaOrNull(snapshotSha)) return null;
  let message;
  try {
    message = execFileSync("git", ["-C", repo, "log", "-1", "--format=%B", snapshotSha], {
      encoding: "utf8", timeout: 10_000, stdio: ["ignore", "pipe", "ignore"],
    });
  } catch { return null; }
  const named = parseSnapshotBaseFromMessage(message);
  if (!named) return null;
  return canonicalCommitSha({ repo, value: named }) ?? named.toLowerCase();
}

/** Same commit spelled at two lengths: full shas compare equal, a short token matches by prefix. */
function sameCommit(a, b) {
  if (!a || !b) return false;
  if (a === b) return true;
  const [short, full] = a.length <= b.length ? [a, b] : [b, a];
  return short.length >= 7 && /^[0-9a-f]+$/.test(short) && full.startsWith(short);
}

/**
 * A caller-stated base is a CLAIM about which tree went green, and a batch
 * settle forwards ONE base to every card — the exact shape where the snapshot
 * moves on and the base stays behind. When the snapshot commit is readable
 * here, its subject is the authority: a base that disagrees would file a green
 * for a tree the snapshot never contained (an unreproducible audit handle),
 * so refuse before the gate instead of recording the caller's tree.
 */
function refuseBaseDisagrees({ stated, declared, judged, snapshot }) {
  console.error(`--ci-snapshot-base ${stated}: snapshot base disagrees — snapshot ${snapshot} names ${declared} in its subject`);
  console.error(`  judged ${judged} · stated base ${stated} · snapshot subject base ${declared}`);
  console.error(`  remedy: omit --ci-snapshot-base (this snapshot's subject already names its base), or pass ${declared}`);
  console.error("  a pin must name the tree the snapshot REALLY contains, not the tree the caller hoped for");
  process.exit(2);
}

/**
 * Resolve the snapshot base and prove the pin, or exit 2 BEFORE the gate runs
 * (a refused pin must leave no `task.gate` event and settle nothing).
 *
 * Base sources, in order: explicit `--ci-snapshot-base <sha>`, else the
 * snapshot commit's subject read from GitHub (ONE `gh api commits/<sha>` call,
 * also canonicalising a short snapshot sha). Unreadable/absent base = unproven:
 * refuse with both shas named and a remedy, never guess a base.
 *
 * An explicit base is checked against the snapshot's OWN subject whenever that
 * object is readable here — the caller may not relabel the tree under a pin.
 *
 * Every sha that reaches the returned pin is canonicalised against THIS
 * repository's object store — the same store `makeGitIsAncestor` queries — so a
 * short or symbolic spelling can never be filed as the audit handle.
 *
 * @returns {{snapshotSha: string, snapshotBaseSha: string, judgedSha: string, relation: string}}
 */
function proveSnapshotPin({ treeRoot, judgedSha, snapshot, snapshotBase = null }) {
  let snapFull = String(snapshot).trim();
  let base = snapshotBase ? String(snapshotBase).trim() : null;
  const statedBase = base !== null;
  let judged = canonicalCommitSha({ repo: treeRoot, value: judgedSha });
  if (!judged) refuseNotACommit({ flag: "--merged", value: judgedSha, judged: judgedSha, snapshot: snapFull });

  if (!fullShaOrNull(snapFull) || !base) {
    const slug = githubSlugOfRemote(treeRoot);
    let info = null;
    let readError = null;
    if (!slug) {
      readError = "cannot resolve the repo's github remote (the snapshot subject is read from GitHub)";
    } else {
      try {
        const raw = execFileSync("gh", ["api", `repos/${slug}/commits/${snapFull}`], { encoding: "utf8", timeout: 30_000 });
        info = JSON.parse(raw);
      } catch (err) {
        readError = `gh api repos/${slug}/commits/${String(snapFull).slice(0, 9)} failed: ${String(err?.message ?? err).split("\n")[0].slice(0, 160)}`;
      }
    }
    if (info) {
      const canonical = fullShaOrNull(info.sha);
      if (canonical) snapFull = canonical;
      if (!base) base = parseSnapshotBaseFromMessage(info?.commit?.message);
    }
    if (!base) {
      console.error(`--ci-snapshot ${snapshot}: snapshot base unproven — judged ${judged} vs snapshot ${snapFull}`);
      console.error(`  ${readError ?? `subject is not "snapshot: paas <ref> <sha>"`}`);
      console.error("  remedy: pass --ci-snapshot-base <sha> explicitly (offline / mirror unreachable), or re-cut a snapshot with the documented subject");
      process.exit(2);
    }
  }
  // The snapshot commit lives in the PUBLIC repo, so it may be unreadable here;
  // what must never be filed is an inexact spelling of it. A full 40-char sha
  // names one commit by construction; anything shorter has to resolve locally.
  if (!fullShaOrNull(snapFull)) {
    const snapCanonical = canonicalCommitSha({ repo: treeRoot, value: snapFull });
    if (!snapCanonical) refuseNotACommit({ flag: "--ci-snapshot", value: snapFull, judged, snapshot: snapFull });
    snapFull = snapCanonical;
  }
  // The base is the tree the relation is judged against, and that query runs on
  // THIS object store — an unresolvable base is not a failed coverage proof, it
  // is a missing object, and it must be named as such.
  const baseCanonical = canonicalCommitSha({ repo: treeRoot, value: base });
  if (!baseCanonical) refuseNotACommit({ flag: "--ci-snapshot-base", value: base, judged, snapshot: snapFull });
  base = baseCanonical;

  const relation = snapshotRelation({
    judgedSha: judged,
    snapshotBaseSha: base,
    isAncestor: makeGitIsAncestor({ repo: treeRoot }),
  });
  if (!relation.ok) {
    console.error(`--ci-snapshot ${snapFull}: snapshot does not cover the judged commit — refusing (relation=${relation.relation})`);
    console.error(`  judged ${judged} · snapshot base ${base}`);
    console.error(`  ${relation.reason}`);
    console.error("  remedy: merge the collection into main first and cut a NEW snapshot (J ≤ B), or pass --ci-snapshot-base <sha> of a tree that contains the judged commit");
    process.exit(2);
  }
  // A stated base that would be ADOPTED must agree with the snapshot's own
  // subject when that subject is readable here. The relation proof above ran
  // against `base`, so a base that is not the snapshot's proves coverage of a
  // DIFFERENT tree and would still file a `pass` — the pin would name a tree
  // the snapshot never carried. A non-covering relation already refuses above
  // (and must keep naming its relation: base_of / unrelated are the honest
  // answers to the caller's pair), so only the adoptable verdict is re-checked.
  if (statedBase) {
    const declared = localSnapshotSubjectBase({ repo: treeRoot, snapshotSha: snapFull });
    if (declared && !sameCommit(declared, base)) {
      refuseBaseDisagrees({ stated: base, declared, judged, snapshot: snapFull });
    }
  }
  return { snapshotSha: snapFull, snapshotBaseSha: base, judgedSha: judged, relation: relation.relation };
}

/**
 * Wrap a CI probe so its verdict only counts under a proven covering relation,
 * and so every adopted verdict carries the four-field `snapshotPin`
 * (snapshotSha / snapshotBaseSha / judgedSha / relation) into the gate event.
 */
function snapshotPinnedCiProbe({ upstream, pin }) {
  return async function snapshotPinnedCi(task) {
    const run = await upstream(task);
    const decided = ciVerdictForRelation(pin.relation, {
      status: run?.status,
      reason: run?.reason,
      snapshotSha: pin.snapshotSha,
      snapshotBaseSha: pin.snapshotBaseSha,
      judgedSha: pin.judgedSha,
    });
    return {
      ...(run && typeof run === "object" ? run : {}),
      status: decided.status,
      reason: decided.reason ?? run?.reason ?? null,
      snapshotPin: decided.snapshotPin,
    };
  };
}

// ── branch-point recompute (tide-regate-branch-point-recompute 1.1) ─────────
//
// The base a card records (and the gitee/main tip the CI fallback reads) is a
// main commit refreshed AFTER the lane forked (refreshCardSnapshot / re-offer).
// It is therefore NOT an ancestor of the delivery, and branchPointProof refuses
// it as "parallel rewrite" — ci stays unknown forever (29 ready cards measured
// 2026-12-17). The true branch point is merge-base(delivery, gitee/main), and
// it is ≤ delivery BY CONSTRUCTION, which is exactly the relation
// `branch_point` accepts. Recompute ONLY when the recorded base is PROVEN not
// an ancestor; when the recompute itself cannot be proven (no common ancestor,
// object missing, no oracle) the existing refusal stands — never a relaxation.
//
// Audit: the adopted base never silently replaces the recorded one — the event
// carries both (originalBaseSha + base) and `baseRecomputed: true`.

const SHA_RE = /^[0-9a-f]{7,40}$/;

function normShaOf(value) {
  if (typeof value !== "string") return null;
  const sha = value.trim().toLowerCase();
  return SHA_RE.test(sha) ? sha : null;
}

/**
 * Decide whether the recorded base must be replaced by the true fork point.
 *
 * @param {{baseSha: string|null, judgedSha: string|null, isAncestor?: Function, mergeBase?: Function}} opts
 *   isAncestor(a, d) → true|false|null; mergeBase(judged) → fork sha|null (bound to gitee/main).
 * @returns {{baseSha: string|null, originalBaseSha: string|null, baseRecomputed: boolean, reason: string|null}}
 */
export function recomputeBranchPoint({ baseSha, judgedSha, isAncestor, mergeBase } = {}) {
  const base = normShaOf(baseSha);
  const judged = normShaOf(judgedSha);
  const keep = (reason = null) => ({ baseSha: base, originalBaseSha: base, baseRecomputed: false, reason });
  if (!base || !judged || base === judged) return keep();
  if (typeof isAncestor !== "function" || typeof mergeBase !== "function") return keep("no ancestor oracle or merge-base reader");
  let drifted;
  try { drifted = isAncestor(base, judged); } catch { drifted = null; }
  // Still an ancestor (the healthy shape) or unprovable (missing object): leave
  // the recorded base alone — unproven is a refusal, never a reason to rewrite.
  if (drifted !== false) return keep();
  let fork = null;
  try { fork = normShaOf(mergeBase(judged)); } catch { fork = null; }
  if (!fork) return keep("recorded base drifted but merge-base(judged, gitee/main) found no common ancestor — refusal stands");
  let proven = null;
  try { proven = isAncestor(fork, judged); } catch { proven = null; }
  if (proven !== true) return keep(`recomputed branch point ${fork.slice(0, 9)} is not a proven ancestor of ${judged.slice(0, 9)} — refusal stands`);
  return {
    baseSha: fork,
    originalBaseSha: base,
    baseRecomputed: true,
    reason: `recorded base ${base.slice(0, 9)} drifted past the lane fork (not an ancestor of ${judged.slice(0, 9)}); judging the true branch point ${fork.slice(0, 9)}`,
  };
}

/** `git merge-base <judged> gitee/main` bound to one repo; null on rc!=0 (no common ancestor). */
export function gitMergeBaseOf({ repo, ref = "gitee/main", timeoutMs = 20_000 } = {}) {
  return function mergeBaseOf(judgedSha) {
    try {
      const out = execFileSync("git", ["-C", repo, "merge-base", judgedSha, ref], {
        encoding: "utf8", timeout: timeoutMs, stdio: ["ignore", "pipe", "ignore"],
      });
      return normShaOf(out);
    } catch { return null; }
  };
}

/**
 * Tag a CI probe's verdict with the recompute: the probe was built with the
 * recomputed fallback, so its `base` already names the fork point — this adds
 * the recorded value back so the gate event carries BOTH, never one silently
 * substituted for the other.
 */
export function branchPointRecomputingCiProbe({ upstream, recompute }) {
  return async function recomputedBranchPointCi(task) {
    const run = await upstream(task);
    if (!recompute?.baseRecomputed) return run;
    const base = run && typeof run === "object" ? run : {};
    const note = `[base recomputed: ${recompute.originalBaseSha.slice(0, 9)} → ${recompute.baseSha.slice(0, 9)}]`;
    return {
      ...base,
      baseRecomputed: true,
      originalBaseSha: recompute.originalBaseSha,
      reason: base.reason ? `${base.reason} ${note}` : null,
    };
  };
}

/**
 * Build the github CI probe with the branch point recomputed when the pushed
 * base has drifted. Returns the probe plus the recompute decision (for the
 * stderr line / event detail).
 */
function buildRecomputedCiProbe({ slug, judgedSha, repoLoc }) {
  const isAncestor = makeGitIsAncestor({ repo: repoLoc });
  const recompute = recomputeBranchPoint({
    baseSha: giteeBaseOf(repoLoc),
    judgedSha,
    isAncestor,
    mergeBase: gitMergeBaseOf({ repo: repoLoc }),
  });
  const upstream = buildGithubCiProbe({
    slug, sha: judgedSha, fallbackSha: recompute.baseSha, isAncestor,
    // Same lazy observation as the dispatch path: a repo with no CI-shaped
    // workflow judges `not_applicable` instead of unknown forever.
    workflowNamesOf: () => githubWorkflowNamesOf(slug),
  });
  return {
    probe: recompute.baseRecomputed ? branchPointRecomputingCiProbe({ upstream, recompute }) : upstream,
    recompute,
  };
}

function buildAcceptanceTreeDeclOf(treeRoot, fallbackChangeId = "") {
  return (t) => {
    try {
      const changeId = String(t?.changeId ?? fallbackChangeId ?? "").trim();
      if (!changeId) return null;
      // F27: this file is ESM — `require` is undefined here, and the bare
      // catch below swallowed the ReferenceError, so the archive declaration
      // was NEVER read on the regate path (measured 2026-12-12: career-wave1
      // regate produced no dotted story evidence while the same merge chain
      // via dispatch did). Node's builtin modules import fine; the local
      // reader needs createRequire, which this file imports at the top.
      const fs = requireNode("node:fs");
      const path = requireNode("node:path");
      const { readAcceptanceDecl } = requireNode("../lib/story-evidence-decl.js");
      const roots = [path.join(treeRoot, "openspec", "changes", changeId)];
      const archiveDir = path.join(treeRoot, "openspec", "changes", "archive");
      if (fs.existsSync(archiveDir)) {
        for (const d of fs.readdirSync(archiveDir)) {
          if (d.endsWith(`-${changeId}`)) roots.push(path.join(archiveDir, d));
        }
      }
      for (const dir of roots) {
        if (!fs.existsSync(dir)) continue;
        const decl = readAcceptanceDecl(dir);
        // readAcceptanceDecl already emits the card vocabulary
        // ({id: "<story>.<scenario>", kind, target, expect, rubric}).
        if (decl?.ok && Array.isArray(decl.scenarios) && decl.scenarios.length > 0) {
          // Change-level scenarios are evidence about the WHOLE delivery.
          // Appending them to EVERY judged card deadlocks a multi-card chain
          // (1.1 waits on a scenario only 1.2 can make pass, while 1.2 needs
          // 1.1 — measured 2026-12-21 on tide-interrupted-task-resume). The
          // dispatch builder rides them on the terminal implement card only;
          // this reader applies the SAME placement rule instead of inventing
          // a second one. A card with no acceptance of its own (legacy
          // whole-change card) still receives the full declaration.
          const own = Array.isArray(t?.acceptance) ? t.acceptance : [];
          if (own.length === 0) return decl.scenarios;
          const { cardMayCarryChangeScenarios } = requireNode("../lib/plan-terminal.js");
          const { loadTaskPlanFile } = requireNode("../server/tide-task-plan.js");
          let planTasks = [];
          try { planTasks = loadTaskPlanFile(path.join(dir, "tasks.yaml"), { changeId }).tasks ?? []; } catch { planTasks = []; }
          const tid = String(t?.taskId ?? "");
          const cardId = tid.includes("--") ? tid.slice(tid.lastIndexOf("--") + 2) : "";
          return cardMayCarryChangeScenarios(cardId, planTasks) ? decl.scenarios : [];
        }
      }
      return null;
    } catch { return null; }
  };
}

async function main() {
  const flags = process.argv.slice(2);
  if (flags.includes("--repoint-ledger")) {
    configureWaveLedgerDb(arg(flags, "db") ?? process.env.TIDE_DB ?? path.join(process.env.HOME ?? "", ".facet", "tide.db"));
    const result = repointLedgerRepos({ canonicalRepo: arg(flags, "canonical-repo") });
    console.log(`repoint-ledger: ${result.updated} row(s) → ${result.canonicalRepo}`);
    process.exit(0);
  }
  const taskId = flags.find((f) => !f.startsWith("--"));
  if (!taskId) {
    console.error("usage: tide-regate <taskId> [--json] [--dry-run] [--db path]");
    process.exit(2);
  }
  const dbFile = arg(flags, "db") ?? process.env.TIDE_DB ?? path.join(process.env.HOME ?? "", ".facet", "tide.db");
  const dryRun = flags.includes("--dry-run");
  const asJson = flags.includes("--json");
  // The two pin flags are hard arguments (see requiredValue): resolved before
  // the ledger opens so a valueless flag cannot silently unpin the run.
  const ciSnapshot = requiredValue(flags, "ci-snapshot");
  const ciSnapshotBase = requiredValue(flags, "ci-snapshot-base");
  const evidenceBundleFlag = requiredValue(flags, "evidence-bundle");
  // tide-regate IS the deterministic verifier (gate + real CI probe +
  // acceptance) — the same checks an LLM verifier lane runs, for when that lane
  // cannot complete in the ACP env (measured 2026-12-11: 2/2 doubao verifier
  // lanes produced 0 notes). Default is therefore verifier provenance; a
  // coordinator rerun is a deliberate override and must say why, or the
  // compliance probe rightly reads it as unverified (default flipped 2026-12-11
  // after coordinators forgetting --role kept going red).
  const roleArg = arg(flags, "role") ?? "verifier";
  const byRole = roleArg === "coordinator" ? "coordinator" : "verifier";
  const overrideReason = byRole === "coordinator" ? arg(flags, "override-reason") : null;
  if (byRole === "coordinator" && !overrideReason) {
    console.error("--role coordinator requires --override-reason \"<why no verifier role>\" (the compliance probe rejects unreasoned overrides)");
    process.exit(2);
  }

  configureWaveLedgerDb(dbFile);
  const task = getTask(taskId);
  if (!task) {
    console.error(`no such task: ${taskId}`);
    process.exit(2);
  }

  const mergedSha = arg(flags, "merged");
  // --ci-snapshot is only implemented in merged mode; in worktree mode the CI
  // probe would silently fall back to the task sha, looking like the flag did
  // nothing (measured by c1 on 2026-12-11). Refuse loudly instead of pretending.
  if (!mergedSha && flags.includes("--ci-snapshot")) {
    console.error("--ci-snapshot requires --merged <sha> (worktree mode judges the task's own commit)");
    process.exit(2);
  }
  // verify-evidence-required 2.1: inject the resolved browser base URL (remote
  // cluster steel preferred) into the process env before gateProbesOf reads it.
  // Unreachable both → env stays unset ⇒ browser-steps stay unknown, not green.
  try {
    const browserWire = await wireBrowserBaseUrl();
    if (browserWire.injected) {
      console.error(`[tide-regate] browser base URL: ${browserWire.baseUrl} (${browserWire.source})`);
    } else if (browserWire.reason === "unreachable") {
      console.error("[tide-regate] browser-steps runner unwired: no browser base URL reachable — browser-steps stay unknown");
    }
  } catch (e) {
    console.error(`[tide-regate] browser base resolution skipped: ${e?.message ?? e}`);
  }

  // --ci-snapshot-base only qualifies a pin; alone it would look like it changed
  // the judge while the moving fallback still answered. Refuse loudly.
  if (!flags.includes("--ci-snapshot") && flags.includes("--ci-snapshot-base")) {
    console.error("--ci-snapshot-base requires --ci-snapshot <sha> (it names the baseline of that snapshot)");
    process.exit(2);
  }
  let evidence;
  let probes;
  if (mergedSha) {
    // Collected-work mode: the worktree is gone; the merged tree is the evidence.
    // Anchor to the script's repo, not the caller's cwd: launchd runs the CI
    // reader with cwd=$HOME, where a bare `git rev-parse` throws and every card
    // died as "exit 3" (12-13: 45-card batch, 0 pass).
    const repoRoot = path.resolve(path.dirname(new URL(import.meta.url).pathname), "..");
    const treeRoot = execFileSync("git", ["-C", repoRoot, "rev-parse", "--show-toplevel"], { encoding: "utf8", timeout: 10_000 }).trim();
    const gitOk = (args) => {
      try { execFileSync("git", ["-C", treeRoot, ...args], { encoding: "utf8", timeout: 10_000, stdio: ["ignore", "pipe", "ignore"] }); return true; } catch { return false; }
    };
    // 祖先检查必须与 judgeTreeOf 同口径（2026-12-16 17:40 六域卡死实测）：
    // judgeTreeOf 认「gitee/main 或 HEAD」任一含交付就判 merged，而这里原来只看
    // HEAD——主树 HEAD 落后 gitee/main 时（协调岗提交/别的会话），reader 派来的
    // 每个 --merged 都被拒（exit 2），六域 change 的 ci 面永远判不出。
    const ancestorOf = (ref) => gitOk(["merge-base", "--is-ancestor", mergedSha, ref]);
    // A pinned judgement (--ci-snapshot) judges the collection against the
    // snapshot's own base, not the local branch heads — the pin proof below is
    // the stronger, relation-naming judge and refuses (exit 2) when it cannot
    // stand. Refusing here first would pre-empt that proof with a weaker
    // message (gate-snapshot-pin-discipline 'unrelated' scenario).
    if (!flags.includes("--ci-snapshot") && !ancestorOf("gitee/main") && !ancestorOf("HEAD")) {
      console.error(`--merged ${mergedSha}: not an ancestor of gitee/main or HEAD in ${treeRoot} — is the collection commit really on this branch?`);
      process.exit(2);
    }
    // The task's changed paths must exist in the merged tree (deleted-after
    // collect is a real signal: the work was reverted, not merged).
    const baseSha = task.baseSha ?? null;
    let changedFiles = [];
    if (baseSha && gitOk(["cat-file", "-e", `${baseSha}^{commit}`])) {
      changedFiles = execFileSync("git", ["-C", treeRoot, "diff", "--name-only", baseSha, mergedSha, "--"], { encoding: "utf8", timeout: 30_000 })
        .split("\n").map((l) => l.trim()).filter(Boolean);
    }
    const missing = changedFiles.filter((f) => !gitOk(["cat-file", "-e", `HEAD:${f}`]));
    evidence = {
      // Empty diff is a FACT (baseSha == mergedSha on a card created at the
      // collection commit), not "changedFiles unknown": passing null made the
      // gate answer file-whitelist: unknown and killed 12 CI-judged regates
      // (2026-12-11). A change-bound card treats outside/empty paths as
      // pass-with-note anyway; only the null shape short-circuited it.
      changedFiles,
      workspace: treeRoot,
      exitCode: missing.length ? 1 : 0,
      output: missing.length ? `collected paths missing from HEAD: ${missing.join(", ")}` : `collected at ${mergedSha}`,
      artifacts: [],
    };
    // Tree-wins acceptance: a change's declaration may postdate the card
    // (equip-proposer-product-blueprint: ac-pb-1/2 added 2026-12-11 21:05, card
    // built 17:49). Read the CURRENT tree's acceptance.yaml — active dir first,
    // then the archive entry — and hand it to the probe so re-judging a done
    // card does not stay blind to declarations that were added later.
    const acceptanceTreeDeclOf = buildAcceptanceTreeDeclOf(treeRoot, task?.changeId ?? "");
    probes = await gateProbesOf({ task: { ...task, repo: treeRoot }, evidence, cwd: treeRoot, acceptanceTreeDeclOf });
    // CI: judge the collection commit directly; a never-pushed sha falls through
    // to the repo's pushed base, same as the dispatch path.
    //
    // --ci-snapshot pins the judge to ONE public snapshot sha instead of the
    // moving gitee/main fallback (peer pushes mid-settle can no longer strand
    // half a batch on unknown). The pin is only adopted after proveSnapshotPin
    // establishes J ≤ B; it is then wrapped by snapshotPinnedCiProbe so the
    // gate event carries the four-field `snapshotPin` and a non-covering
    // snapshot can never be read as pass. A refused pin exits 2 right here —
    // before runTideGate, so no `task.gate` event is written and nothing settles.
    if (ciSnapshot) {
      const verdictFile = process.env.TIDE_CI_VERDICT_FILE ?? null;
      const pin = proveSnapshotPin({
        treeRoot,
        judgedSha: mergedSha,
        snapshot: ciSnapshot,
        snapshotBase: ciSnapshotBase,
      });
      let upstream;
      if (verdictFile) {
        upstream = buildCiProbe({ file: verdictFile });
      } else {
        const slug = githubSlugOfRemote(treeRoot);
        if (!slug) {
          console.error("--ci-snapshot: cannot resolve the repo's github remote");
          process.exit(2);
        }
        upstream = buildGithubCiProbe({ slug, sha: pin.snapshotSha });
      }
      probes.ci = snapshotPinnedCiProbe({ upstream, pin });
      console.error(`  ci pin: judged ${pin.judgedSha.slice(0, 9)} vs snapshot base ${pin.snapshotBaseSha.slice(0, 9)} — relation=${pin.relation}`);
    } else {
      const slug = githubSlugOfRemote(treeRoot);
      if (slug) {
        const { probe, recompute } = buildRecomputedCiProbe({ slug, judgedSha: mergedSha, repoLoc: treeRoot });
        probes.ci = probe;
        if (recompute.baseRecomputed) console.error(`  ci branch point: ${recompute.reason}`);
      }
    }
  } else {
    evidence = evidenceOf(task);
    // Same terminal-card placement rule as merged mode: change-level scenarios
    // ride only the terminal implement / merge card, never every card in the chain.
    const worktreeRoot = evidence.workspace ?? task.repo ?? null;
    probes = await gateProbesOf({
      task,
      evidence,
      cwd: worktreeRoot,
      acceptanceTreeDeclOf: worktreeRoot ? buildAcceptanceTreeDeclOf(worktreeRoot, task?.changeId ?? "") : null,
    });
    // The dispatch-built CI probe uses the recorded gitee/main tip as fallback —
    // the drifted base that refuses as "parallel rewrite". Rebuild it with the
    // branch point recomputed against the lane's own object store. A verdict
    // FILE is the caller's explicit CI source (no github lookup possible in that
    // environment) — never silently swapped for a github probe.
    const repoLoc = task.repo ?? evidence.workspace ?? null;
    const slug = repoLoc ? (githubSlugOfRemote(repoLoc) ?? null) : null;
    const verdictFile = process.env.TIDE_CI_VERDICT_FILE ?? null;
    if (slug && task.baseSha && !verdictFile) {
      const { probe, recompute } = buildRecomputedCiProbe({ slug, judgedSha: task.baseSha, repoLoc });
      probes.ci = probe;
      if (recompute.baseRecomputed) console.error(`  ci branch point: ${recompute.reason}`);
    }
  }
  let gate = await runTideGate({ task, evidence, probes });
  // verify-evidence-bundle gate: every verify/combined card must hand in a
  // portable, integrity-pinned evidence bundle (customer-safe projection
  // included). A missing/invalid/tampered bundle or one pinning another commit
  // turns the verdict into block — the same gate vocabulary the verifier
  // already reports, never a silent pass. Merged-mode regates judge historical
  // landed changes and do not retroactively require the bundle.
  if (!mergedSha && isVerifyEvidenceCard(task)) {
    const evaluation = evaluateVerifyEvidenceGate({
      workspace: evidence.workspace,
      changeId: task.changeId ?? null,
      headSha: gitHeadOf(evidence.workspace),
      acceptableCommits: bundleCommitCandidates(evidence.workspace, task.changeId),
      changedFiles: Array.isArray(evidence.changedFiles)
        ? evidence.changedFiles
        : (Array.isArray(task.fileWhitelist) ? task.fileWhitelist : []),
      bundlePath: evidenceBundleFlag,
    });
    gate = applyVerifyEvidenceGateCheck(gate, evaluation);
    if (!evaluation.ok) console.error(`[tide-regate] verify-evidence-bundle: ${evaluation.detail}`);
  }

  // byRole provenance in the gate detail is what probe-role-dispatch-compliance
  // judges. A coordinator run carries its override reason so a deliberate
  // override reads as reasoned (an unreasoned one is still flagged).
  const detail = { attempt: task.attempt, detail: { verdict: gate.verdict, missing: gate.missing ?? [], checks: gate.checks, byRole, ...(gate.envGatedPending ? { envGatedPending: gate.envGatedPending } : {}), ...(overrideReason ? { overrideReason } : {}) } };
  if (!dryRun) {
    recordTaskEvent(taskId, "task.gate", detail);
    // F33: the re-judged verdict must also reach the snapshot admit reads —
    // a gate event alone left a done card's evidenceRef.gateVerdict stale
    // (mig61 1.1/2.3: regate pass, admit still missing `<task>:gate`).
    // envGatedPending travels with it: tide-env-round reads the tail ids from
    // evidence_ref, and a regate that dropped them disabled the only consumer
    // of env_gated_pending (measured 2026-12-22: all env-round refusals were
    // ENV_ROUND_NOT_ENV_GATED despite a recorded env_gated_pending verdict).
    refreshEvidenceGate(taskId, { verdict: gate.verdict, missing: gate.missing ?? [], checks: gate.checks, envGatedPending: gate.envGatedPending ?? null });
    // env_gated_pending is NOT a failure: the codeable half passed and the card
    // is ready for `tide env-round`. Older regate runs left such cards `blocked`
    // (from an earlier block/unknown verdict), where completeTask refuses them
    // forever — re-open the edge so the env-round consumer can settle them.
    if (gate.verdict === "env_gated_pending" && task.status === "blocked") {
      try {
        const reopened = taskTransitionById(taskId, "ready", {
          now: Date.now(),
          reason: "env_gated_pending",
          detail: { verdict: gate.verdict, envGatedTaskIds: gate.envGatedPending?.taskIds ?? [] },
        });
        if (!reopened?.ok) console.error(`[tide-regate] env-gated reopen FAILED: ${reopened?.code ?? "?"}`);
      } catch (e) {
        console.error(`[tide-regate] env-gated reopen FAILED: ${e?.message ?? e}`);
      }
    }
  }

  // ── tide-regate-block-transition 1.1: a block verdict IS a state change ────
  //
  // MEASURED 2026-12-14: 19 ready cards carried a fresh verifier `block` and
  // were never collected by the rework round, because that round only reads
  // `status='blocked'`. Writing the event alone left the verdicts piling up on
  // an unmoved card (one card 9x). The edge now walks HERE, through the very
  // transition completeTask uses, so regate and settle can never disagree.
  // Merge cards, `unknown`, and already-blocked cards are no-ops by construction
  // (see gateBlockTransitionOf) — their `task.gate` event above is the record.
  let blocked = null;
  if (!dryRun && gate.verdict === "block") {
    try {
      blocked = settleGateBlock(taskId, { gate, byRole });
    } catch (e) {
      console.error(`[tide-regate] block transition FAILED: ${e?.message ?? e} — card stays ${task.status}, the rework round cannot see it`);
    }
  }

  // F21: a verify card files its verdict into the row admit reads. Only
  // kind=verify owns a `:verify` segment; gated so a re-gate of an implement/
  // review/merge card cannot mint a verdict nobody asked for. `env_gated_pending`
  // is not a conclusion (admit accepts the card as a device tail), so it files
  // nothing — a block row would overstate a pending judgement. A filing failure
  // is loud but does not rewrite the gate verdict — admit keeps missing the
  // row, which is the honest state.
  //
  // F29 (2026-12-12): a REVIEW card owns a `:review` segment with the same
  // admittance weight, and it fails the same way when the reviewer lane never
  // ran `tide review-state` (measured: entry-wire 2.1 lane settled done, gate
  // pass, but admit kept missing `2.1:review` because no row was ever filed).
  // A deterministic regate pass on a review card files the same pass row the
  // lane was supposed to file — the judgement is the gate's own four checks,
  // not a fabricated verdict. A block/unknown gate files nothing (the lane's
  // real review may still be owed).
  //
  // tide-landing-truthful 1.2：merge 占位卡（bl-<change>--merge）不落审核行。
  // 它的 `:review` 段不是一张审核卡的判词——mergeGateFor 恰恰把 merge 卡排除在
  // review 段之外（自指会被拒），而 steward 回合自己的 `review-state` 才是这张
  // 卡该落的判词。机械 regate 在这里代填会制造一条「谁都没审」的 pass 行。
  const mergePlaceholderCard = typeof taskId === "string" && taskId.endsWith("--merge");
  let review = null;
  if (!dryRun && !mergePlaceholderCard && (task.kind === "verify" || (task.kind === "review" && gate.verdict === "pass")) && task.changeId && gate.verdict !== "env_gated_pending") {
    try {
      review = fileVerifyReviewRow(task, gate, { byRole, overrideReason });
    } catch (e) {
      console.error(`[tide-regate] review row NOT filed: ${e?.message ?? e} — admit will keep missing ${taskId}:verify`);
    }
  }

  // A verifier run leaves a durable evidence note next to the change (the
  // 验证岗's "记录命令与真实返回" — carried into the repo, not just the ledger).
  if (!dryRun && byRole === "verifier" && task.changeId) {
    try {
      const fs = await import("node:fs");
      const path = await import("node:path");
      // Anchor to the script's repo, not process.cwd(): launchd runs the CI
      // reader with cwd=/ — every note then targeted /openspec/... and ENOENT'd
      // (measured 2026-12-22 in /tmp/tide-ci-reader.err.log, every card).
      const repoAnchor = path.resolve(path.dirname(new URL(import.meta.url).pathname), "..");
      // An ARCHIVED change keeps its notes next to the archive entry; writing
      // under openspec/changes/<id>/ would RESURRECT the active directory
      // (measured 2026-12-11: decouple-local-from-registry came back as an
      // untracked notes/ tree after a verifier regate on the archived card).
      const active = path.join(repoAnchor, "openspec", "changes", String(task.changeId));
      let root;
      if (fs.existsSync(active)) {
        root = path.join(active, "notes");
      } else {
        // A REAL archive entry carries proposal/tasks; a notes-only directory is
        // a ghost (born when an earlier note write mis-targeted the archive
        // path for an active change, 2026-12-11). Ghosts neither attract notes
        // nor count as "already archived".
        const archiveDir = path.join(repoAnchor, "openspec", "changes", "archive");
        let hit = null;
        if (fs.existsSync(archiveDir)) {
          const cands = fs.readdirSync(archiveDir).filter((d) => d.endsWith(`-${task.changeId}`)).sort();
          const real = cands.find((d) => {
            try {
              return fs.readdirSync(path.join(archiveDir, d)).some((f) => f === "proposal.md" || f === "tasks.md" || f === "tasks.yaml" || f.endsWith(".openspec.yaml"));
            } catch { return false; }
          });
          hit = real ?? null;
        }
        root = hit ? path.join(archiveDir, hit, "notes") : null;
      }
      if (!root) {
        // 既不在活跃目录也不在归档（公开快照没有 openspec/changes；或卫星仓的 change
        // 根本不在本仓）：不许回落到 active/notes 去凭空造一个幽灵 change 目录——
        // 2026-12-23 CI shard3 实测就是这条回落路径把 openspec/changes 造出来，
        // 让排在后面的 test-zhiyu-site in-flight 闸判 CHANGE_DIRS_PRESENT>0 而红。
        console.error(`[tide-regate] note write skipped: change ${task.changeId} neither active nor archived in this tree`);
      } else {
        // us-tide-notes-evidence-hygiene: 同卡同轮同内容不重复落盘（重复 regate
        // 不再每次新增一份 verify-<ts>.md）；note 模板与去重都在 lib/tide-verify-notes.js。
        writeVerifyNoteOnce({
          notesDir: root,
          taskId,
          verdict: gate.verdict,
          checks: gate.checks ?? [],
          at: new Date().toISOString(),
          byRole: "verifier",
        });
      }
    } catch (e) { console.error(`[tide-regate] note write skipped: ${e?.message ?? e}`); }
  }

  let settled = null;
  // `offered` settles too (20:00): a pre-dispatch regate runs right before the
  // turn, when the card is already offered — an all-pass verdict proves the
  // card is done regardless of that intermediate status (completeTask moves
  // offered → done through the legal cache edges).
  const settledStatuses = new Set(["ready", "offered", "queued"]);
  // tide-landing-truthful 1.2：merge（steward）卡的 done 必须有硬证据——该
  // change 的交付提交是 main/gitee main 的祖先。admit 绿只证「别的卡全 done」，
  // 从不证交付到了 main；12-22 实测因此把 `bl-…--merge` 假 done 过一次。
  // 判不了/不在 main → 卡保持 ready，交 steward/CI reader 继续等；绝不落 done。
  const isMergeCard = typeof taskId === "string" && taskId.endsWith("--merge");
  let landingProof = null;
  if (!dryRun && gate.verdict === "pass" && isMergeCard) {
    // Lazy: importing the pump module statically added ~80ms to EVERY regate
    // (measured 12-23: 0.08 → 0.15s for an unknown task), and the pump pulls a
    // large dependency graph. The judge is needed only on this branch.
    const { deliveryLandedOnMain, deliveryShaOfTask } = await import("./tide-run-backlog.mjs");
    const evidenceTree = mergedSha
      ? execFileSync("git", ["-C", path.resolve(path.dirname(new URL(import.meta.url).pathname), ".."), "rev-parse", "--show-toplevel"], { encoding: "utf8", timeout: 10_000 }).trim()
      : evidence.workspace;
    const gitAncestor = (sha, ref) => {
      execFileSync("git", ["-C", evidenceTree, "merge-base", "--is-ancestor", sha, ref], {
        stdio: ["ignore", "pipe", "pipe"],
        timeout: 10_000,
      });
      return true;
    };
    landingProof = deliveryLandedOnMain({
      changeId: task.changeId ?? "",
      tasks: listTaskLedgerByChange(task.changeId ?? ""),
      readEvents: (id) => listTaskEvents(id, { kinds: ["task.delivery_landed", "task.prechecked_done"] }),
      resolveSha: (id) => deliveryShaOfTask({ repo: evidenceTree, taskId: id }),
      isAncestor: gitAncestor,
    });
  }
  if (!dryRun && gate.verdict === "pass" && (task.status === "offered" || task.status === "queued")) {
    // completeTask requires ready; offered→ready and queued→ready are legal
    // edges. queued included (b7 00:12): a needs-chain card regated early gets
    // its pass honored instead of burning another dispatch to re-judge.
    taskTransitionById(taskId, "ready", { reason: "pre_dispatch_regate" });
  }
  if (!dryRun && gate.verdict === "pass" && settledStatuses.has(task.status) && (!isMergeCard || landingProof?.landed === true)) {
    settled = completeTask(taskId, { gate });
  }

  if (asJson) {
    process.stdout.write(JSON.stringify({ taskId, status: task.status, gate, review, settled, blocked, dryRun, landingProof }, null, 2) + "\n");
  } else {
    console.log(`${taskId} [${task.status}] → verdict ${gate.verdict}${gate.missing?.length ? ` (missing: ${gate.missing.join(",")})` : ""}`);
    for (const c of gate.checks) console.log(`  ${c.id}: ${c.status}${c.reason ? ` — ${c.reason}` : ""}`);
    if (review?.filed) console.log(`  review row filed: ${review.row.verdict} · round ${review.row.round} · reviewer=${review.row.reviewer}`);
    else if (review?.row) console.log(`  review row: already ${review.row.verdict} (round ${review.row.round}) — no duplicate filed`);
    if (blocked?.transitioned) console.log(`  blocked: ${blocked.from} → ${blocked.to} (task.gate_settled verdict=fail) — the rework round can collect it`);
    else if (blocked) console.log(`  blocked transition skipped: ${blocked.code}`);
    if (isMergeCard && gate.verdict === "pass" && landingProof && landingProof.landed !== true) {
      console.log(`  merge settle refused: 交付不在 main（${landingProof.reason}）——卡保持 ${task.status}，交 steward/CI reader`);
    }
    if (settled) console.log(settled.ok ? "  settled → done" : `  settle refused: ${settled.code}`);
    if (dryRun) console.log("  (dry-run: nothing written)");
  }
  process.exit(gate.verdict === "pass" ? 0 : gate.verdict === "block" || gate.verdict === "fail" ? 1 : 2);
}

// Importable for node --test; only the CLI entrypoint runs main().
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((err) => {
    console.error(`tide-regate: ${err?.stack ?? err}`);
    process.exit(3);
  });
}
