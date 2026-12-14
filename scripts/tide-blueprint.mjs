#!/usr/bin/env node
// tide blueprint — the CLI thin face over the story aggregator
// (openspec: story-driven-blueprint 5.1/5.2, capability `blueprint-coauthoring`
// CLI 薄面). Reached as `tide blueprint …` (scripts/tide.mjs delegates here) or
// directly: `node scripts/tide-blueprint.mjs list`.
//
//   tide blueprint list [--json] [--product <id>] [--gates <file>]
//   tide blueprint show <storyId> [--json] [--gates <file>]
//   tide blueprint board [--out <file>] [--gates <file>]   # the JSON the panel eats
//   tide blueprint audit [--json]                          # story: none exemptions
//
// Cross-repo flags (openspec: tide-cross-repo-story-links D3/D5):
//   --repo <id>=<path>   repeatable; where a story-declared repo lives
//                        (no `--repo` ⇒ sibling `<root>/../<id>`)
//   --self <id>          which id means THIS repo (default paas-tide)
//   --ref <ref|sha>      which commit of each declared repo is read
//                        (default origin/main; the gate never fetches)
//   Dispatch cards use `--repos "id:path[:branch]"` — a different syntax; the
//   usage error names both spellings so nobody half-mixes them.
//
// Same source of truth as the dashboard: `lib/story-verdict.js`. The CLI does
// not compute a verdict the panel would compute differently — it renders the
// same board document (task 4.3/5.2).
//
// Gate verdicts come from one of:
//   · the tide ledger — BOTH faces of it (openspec: tide-board-gate-verdict-source):
//       - `task.gate*` events = the LANE's convergence self-check (执行面);
//       - `wave_reviews` rows = the REVIEWER's verdict (审核面), read through
//         `listReviews`. They answer different questions and are never ranked
//         against each other; a reviewer block stands until a re-review passes.
//   · `--gates <json>` — a fixture/snapshot, used by tests and by a job whose
//     ledger lives elsewhere;
//   · otherwise "未判": every story stays ready and the reason is printed on
//     stderr. An unreadable ledger is NEVER silently read as "all passed" —
//     including an unreadable REVIEW face: half the answer is not an answer.
import { existsSync, readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { homedir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { load as loadYaml } from "js-yaml";

import { auditExemptions, parseChangeStoryDeclaration, REPO_ID_RE, validateBlueprint } from "../lib/blueprint-rules.js";
import { boardDocument, evidenceFromGate } from "../lib/story-verdict.js";
import { loadChanges, loadRepoChanges, loadSources } from "./check-product-blueprint.mjs";

const SELF_DIR = path.dirname(fileURLToPath(import.meta.url));

// Root of the workspace this code runs against. In the source tree that is the
// repo root (SELF_DIR/..). In a BUNDLED install (facet dashboard from npm
// 0.5.5) this module is inlined into facet/cli/dist/board/index.js — SELF_DIR
// then points at the dist dir, which has no product-blueprints/, and every
// blueprint-reading command died with NO_BLUEPRINT (measured 2026-12-14, user
// report「本地 facet dashboard 和 tide 命令都不行」). Resolution order:
// explicit env override → nearest ancestor of SELF_DIR that HAS
// product-blueprints/ → cwd → SELF_DIR/.. (old behaviour, honest fallback).
function resolveWorkspaceRoot() {
  const envRoot = process.env.FACET_WORKSPACE_ROOT || process.env.TIDE_WORKSPACE_ROOT;
  if (envRoot && existsSync(envRoot)) return envRoot;
  let dir = SELF_DIR;
  for (let i = 0; i < 8; i++) {
    if (existsSync(path.join(dir, "product-blueprints"))) return dir;
    const parent = path.dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  if (existsSync(path.join(process.cwd(), "product-blueprints"))) return process.cwd();
  return path.resolve(SELF_DIR, "..");
}
export const DEFAULT_ROOT = resolveWorkspaceRoot();

// ── cross-repo gate keys (openspec: tide-cross-repo-story-links D5) ────────
//
// A gate belongs to one `(repo, changeId)` pair, not to an id alone: the same
// change id can exist in two repos and the two verdicts must never be read as
// one. The ledger stores a repo PATH (each wave runs in its own worktree), so
// the lookup key is `repoId::changeId` after mapping that path to a repo id —
// the `--repo` mapping first, then this repo (every worktree of it is `self`),
// then the checkout's directory name, and only when none of those apply the
// full path verbatim (never silently dropped).

/** `repoId::changeId` — composite key; the bare `changeId` is a fallback only. */
export function gateKey(repoId, changeId) {
  return `${repoId}::${changeId}`;
}

/** Keys a gate for one row may be stored under, most specific first. */
function gateKeysFor({ changeId, repo }, self) {
  return [gateKey(repo ?? self, changeId), changeId];
}

/**
 * Gate for one board row: `(repo, changeId)` first, then the bare `changeId`
 * (written only when the id is unique across repos — see gatesFromLedger).
 */
function gateForRow(gateMap, row, self) {
  for (const key of gateKeysFor(row, self)) {
    const gate = gateMap.get(key);
    if (gate) return gate;
  }
  return null;
}

const gitDirCache = new Map();

/** The repo's common `.git` (a worktree's `.git` file points into the main one). */
function commonGitDir(repoPath) {
  const resolved = path.resolve(String(repoPath));
  if (gitDirCache.has(resolved)) return gitDirCache.get(resolved);
  let common = null;
  try {
    const dotGit = path.join(resolved, ".git");
    const stat = statSync(dotGit);
    if (stat.isDirectory()) {
      common = dotGit;
    } else {
      // Worktree: `.git` is a file containing `gitdir: <main>/.git/worktrees/<n>`.
      const m = readFileSync(dotGit, "utf8").match(/^gitdir:\s*(.+)$/m);
      if (m) {
        const gitdir = path.resolve(resolved, m[1].trim());
        const wt = gitdir.match(/^(.*)\/worktrees\/[^/]+$/);
        common = wt ? wt[1] : gitdir;
      }
    }
  } catch {
    common = null;
  }
  gitDirCache.set(resolved, common);
  return common;
}

/**
 * Ledger repo path → repo id.
 *
 * The ledger keeps the path each wave was dispatched from (`task_ledger.repo`),
 * and one repo has many worktrees (`paas-tide`, `paas-tide-f18c-wt`, …) — all
 * of those are the SAME repo and must share one id, otherwise a change's gate
 * would be keyed by a worktree name nobody else knows.
 */
export function repoIdForPath(repoPath, { repos = new Map(), self = "paas-tide", root = null } = {}) {
  if (typeof repoPath !== "string" || !repoPath.trim()) return null;
  const resolved = path.resolve(repoPath.trim());
  for (const [id, mapped] of repos) {
    if (path.resolve(mapped) === resolved) return id;
  }
  const rootResolved = root ? path.resolve(root) : null;
  if (rootResolved) {
    if (resolved === rootResolved) return self;
    const rootCommon = commonGitDir(rootResolved);
    if (rootCommon && commonGitDir(resolved) === rootCommon) return self;
  }
  if (path.basename(resolved) === self) return self;
  const common = commonGitDir(resolved);
  // Sibling checkouts (`fd-recruitment-mcp`) read as the repo id the blueprint
  // vocabulary uses; anything else keeps the path verbatim (D5: 无法归一的保留全路径).
  if (common) {
    const base = path.basename(path.dirname(common));
    if (base) return base;
  }
  return String(repoPath);
}

function readJson(file) {
  try {
    return JSON.parse(readFileSync(file, "utf8"));
  } catch {
    return null;
  }
}

/**
 * `--gates` fixture: [{changeId, repo?, gate}] | {changes:[…]} | {changeId: gate}.
 *
 * Entries are keyed `repoId::changeId` when the row names a repo, bare
 * `changeId` otherwise — the same two-key convention `gatesFromLedger` writes,
 * so a fixture can pin the two-repos-same-id case (design V10).
 *
 * A fixture row carries the same two faces the ledger does: `gateVerdict`
 * (执行面) and `reviewVerdict` (审核面); the headline `verdict` is composed from
 * them, so a fixture cannot pin `verdict: pass` beside `reviewVerdict: block`
 * and quietly disagree with the real merge rule.
 */
export function normalizeGateFile(doc) {
  const out = new Map();
  const put = (id, repo, gate) => {
    const verdicts = {
      gateVerdict: gate?.gateVerdict ?? gate?.verdict ?? null,
      reviewVerdict: gate?.reviewVerdict ?? gate?.review?.verdict ?? null,
    };
    const value = {
      ...gate,
      ...verdicts,
      changeId: id,
      repo: repo ?? null,
      verdict: composeGateVerdict(verdicts),
    };
    if (repo) out.set(gateKey(repo, id), value);
    else out.set(id, value);
  };
  const rows = Array.isArray(doc) ? doc : Array.isArray(doc?.changes) ? doc.changes : null;
  if (rows) {
    for (const row of rows) {
      const id = String(row?.changeId ?? row?.change_id ?? "").trim();
      if (!id) continue;
      const repo = typeof row?.repo === "string" && row.repo.trim() ? row.repo.trim() : null;
      const gateRow = row.gate ?? { verdict: row.verdict ?? null, checks: row.checks ?? [] };
      // A fixture may put the review face beside `gate` instead of inside it;
      // either spelling lands on the composed row.
      const withReview = row.reviewVerdict != null || row.review != null
        ? { ...gateRow, ...(row.reviewVerdict != null ? { reviewVerdict: row.reviewVerdict } : {}), ...(row.review != null ? { review: row.review } : {}) }
        : gateRow;
      put(id, repo, withReview);
    }
    return out;
  }
  if (doc && typeof doc === "object") {
    for (const [id, gate] of Object.entries(doc.changes ?? doc)) {
      if (gate && typeof gate === "object") put(id, null, gate);
    }
  }
  return out;
}

/**
 * Compose the board's headline verdict from the two faces of one change.
 *
 * `task.gate*` events are the LANE's own convergence self-check (执行面);
 * `wave_reviews` rows are the REVIEWER's verdict (审核面). They are different
 * judgements and are never ranked against each other: the board used to read
 * only the lane face, so `career-wave1-compat-entry` printed `pass` while the
 * reviewer's newest row was `block` (2026-12-12, measured — `tide admit`
 * refused the same change, i.e. the board was the face that lied).
 *
 * Rules:
 *   · either face block/fail             → block  (审核打回是结论，直到重审通过)
 *   · execution env_gated_pending        → env_gated_pending (kept; never pass)
 *   · execution pass, review pass | none → pass   (review 通过只说明审核面过)
 *   · execution unjudged, review pass    → unknown (审核过 ≠ 执行过)
 *   · neither face                       → null   (未判)
 */
export function composeGateVerdict({ gateVerdict = null, reviewVerdict = null } = {}) {
  const gate = gateVerdict == null || gateVerdict === "" ? null : String(gateVerdict);
  const review = reviewVerdict == null || reviewVerdict === "" ? null : String(reviewVerdict);
  const failing = (v) => v === "block" || v === "fail";
  if (failing(gate) || failing(review)) return "block";
  if (gate === "env_gated_pending") return "env_gated_pending";
  if (gate === "pass") return "pass";
  if (gate === null) return review === "pass" ? "unknown" : null;
  return gate;
}

/**
 * Which of two wave_reviews rows is newer. `round` is per `(wave, change)` and
 * cannot order two waves' rows, so `at` leads; round and row id break ties.
 */
export function reviewIsNewer(a, b) {
  const byAt = Number(a?.at ?? 0) - Number(b?.at ?? 0);
  if (byAt !== 0) return byAt > 0;
  const byRound = Number(a?.round ?? 0) - Number(b?.round ?? 0);
  if (byRound !== 0) return byRound > 0;
  return Number(a?.id ?? 0) > Number(b?.id ?? 0);
}

/** The newest row of one change's review stream (`null` = never reviewed). */
export function latestReview(reviews) {
  let best = null;
  for (const row of Array.isArray(reviews) ? reviews : []) {
    if (!row) continue;
    if (!best || reviewIsNewer(row, best)) best = row;
  }
  return best;
}

/**
 * Latest gate per `(repo, changeId)` from the tide ledger — BOTH faces.
 *
 * 执行面: the verdict is persisted on the task's EVENT trail (`task.gate_settled`
 * / `task.gate_unknown`) — the row only keeps a summary — and events are also
 * the only place that carries the acceptance items, i.e. the story evidence.
 *
 * 审核面: `wave_reviews` rows, read through `listReviews`. Not reading them was
 * the bug this change fixes: a lane self-report (even one written
 * `byRole=reviewer`) is NOT the reviewer's verdict — only `wave_reviews` is
 * (用户纪律: gate pass ≠ reviewer verdict).
 *
 * RANK applies ONLY inside one task's gate-event stream (same source, same
 * task): a stray `unknown` re-check must not erase a judged `pass`. It is never
 * used to compare the two faces — that comparison is `composeGateVerdict`'s
 * explicit rule, where a block always wins and a reviewer pass never overrules
 * a failing gate.
 *
 * Cross-repo (D5): `task_ledger.repo` is the PATH the wave ran in, so it is
 * normalized to a repo id (`--repo` mapping → this repo → checkout dir name →
 * the path verbatim). Each gate is stored under `repoId::changeId` and, only
 * when that change id is unique across repos, under the bare `changeId` — a
 * bare key for a colliding id would let one repo's pass answer the other's row.
 *
 * Merge placeholder cards (`bl-<change>--merge`) are skipped: their acceptance
 * IS `tide admit`, so their gate events describe the admission process, not the
 * implementation (see `isMergeAdmissionCard` in lib/wave-ledger.js).
 */
export async function gatesFromLedger({ dbPath = null, repos = new Map(), self = "paas-tide", root = DEFAULT_ROOT } = {}) {
  let ledger;
  try {
    ledger = await import("../lib/wave-ledger.js");
  } catch (err) {
    return { ok: false, reason: `台账模块不可用：${String(err?.message ?? err)}`, changes: new Map(), storyEvidence: [] };
  }
  // Half a read face is not a read face: without the review reader the board
  // would answer for a judgement it never saw (the 2026-12-12 divergence), so
  // an old module counts as unavailable — never as "nothing said".
  if (typeof ledger.listReviews !== "function") {
    return { ok: false, reason: "台账模块缺 listReviews 读面——审核判词不可读，gate 按「未判」处理", changes: new Map() };
  }
  // Merge placeholder cards (`bl-<change>--merge`, acceptance = `tide admit
  // --change <id>`) are the admission judge's OWN card: their gate events say
  // "admit has not passed yet" — a process state, not an implementation
  // verdict. Ranking them as execution evidence let one merge card's
  // self-referential fail override every plan card's pass (7e, 2026-12-12:
  // merge 卡 acceptance=admit 自指失败压过全部 plan 卡 pass). They are dropped
  // here AND in `tide admit`; a module without the predicate is unavailable,
  // never "nothing to filter".
  if (typeof ledger.isMergeAdmissionCard !== "function") {
    return { ok: false, reason: "台账模块缺 isMergeAdmissionCard 读面——merge 占位卡的 gate 事件无法与实现判定区分，gate 按「未判」处理", changes: new Map() };
  }
  try {
    // The standalone CLI must point the ledger at the SAME default db the rest
    // of tide reads (~/.facet/tide.db, TIDE_DB override) — without this it ran
    // before configureWaveLedgerDb and every gate fell back to 未判 (caught
    // 2026-12-11 when `tide blueprint board` silently lost all verdicts).
    ledger.configureWaveLedgerDb(dbPath ?? process.env.TIDE_DB ?? path.join(homedir(), ".facet", "tide.db"));
    const execution = new Map(); // `${repoId}::${changeId}` → {at, verdict, checks}
    // F28: dotted story evidence from ANY card's gate acceptance (the merge
    // placeholder is only the most common carrier; a plan card whose tree
    // declaration was merged carries them too). Deduped on (story, scenario,
    // change) keeping the latest `at`.
    const storyEvidence = [];
    const storyEvidenceIndex = new Map();
    const harvestStoryEvidence = (changeId, detail, at) => {
      const acc = Array.isArray(detail?.checks) ? detail.checks.find((c) => c?.id === "acceptance") : null;
      const items = Array.isArray(acc?.evidence?.items) ? acc.evidence.items : [];
      for (const item of items) {
        if (item?.status !== "pass") continue;
        const id = String(item?.id ?? "");
        const dot = id.indexOf(".");
        if (dot <= 0) continue;
        const storyId = id.slice(0, dot), scenarioId = id.slice(dot + 1);
        if (!storyId || !scenarioId) continue;
        // ISO string, not epoch ms: storyVerdict's evidenceValidity runs
        // Date.parse(entry.at), which answers NaN for a raw number — every
        // harvested item then reads "unbound" and the scenario stays uncovered
        // (measured 2026-12-12: career-wave1's dotted items existed but scored
        // stale until this conversion).
        const row = { storyId, scenarioId, changeId, kind: "gate-acceptance", path: null, at: new Date(Number(at) || Date.now()).toISOString() };
        const key = `${storyId}\u0000${scenarioId}\u0000${changeId}`;
        const prev = storyEvidenceIndex.get(key);
        if (prev == null) { storyEvidenceIndex.set(key, storyEvidence.length); storyEvidence.push(row); }
        else if ((storyEvidence[prev].at ?? 0) < at) storyEvidence[prev] = row;
      }
    };
    const reviewRows = new Map(); // `${repoId}::${changeId}` → newest wave_reviews row
    for (const waveId of ledger.listWaves()) {
      const tasks = ledger.listTaskLedger(waveId);
      // `wave_reviews` carries no repo (it is written from a wave, not a
      // worktree): a reviewed change's repo is the one its task rows ran in.
      const repoByChange = new Map();
      for (const task of tasks) {
        // The merge placeholder card is the admission judge's own card (its
        // acceptance runs `tide admit`): reading its gate event would let "still
        // waiting on admit" masquerade as an implementation fail. Skip it as a
        // VERDICT source — including its repo, which is the integration
        // checkout, not where the change ran.
        //
        // F28 (2026-12-12): "skip the verdict" is not "skip the card". The merge
        // placeholder is the ONE card whose acceptance probe merges the change's
        // story-scenario declaration (acceptance.yaml) — its gate carries the
        // dotted story evidence (`<storyId>.<scenarioId>`) that the board needs.
        // Skipping the whole card silently dropped every story declaration,
        // measured as perpetual `evidence_missing` on career-wave1 after its
        // archive declaration was read correctly (the dotted items were in the
        // ledger, just never harvested).
        if (ledger.isMergeAdmissionCard(task)) {
          const mergeEvents = ledger.listTaskEvents(task.taskId);
          for (const e of mergeEvents) {
            if (typeof e?.kind !== "string" || !e.kind.startsWith("task.gate") || !e?.detail?.verdict) continue;
            const changeId = String(task?.changeId ?? "").trim();
            if (!changeId) continue;
            harvestStoryEvidence(changeId, e.detail, Number(e.at ?? 0));
          }
          continue;
        }
        const changeId = String(task?.changeId ?? "").trim();
        if (!changeId) continue;
        const repoId = repoIdForPath(task?.repo, { repos, self, root }) ?? self;
        if (!repoByChange.has(changeId)) repoByChange.set(changeId, repoId);
        const key = gateKey(repoId, changeId);
        const events = ledger.listTaskEvents(task.taskId);
        // A LATER gate event does not always supersede an earlier one: a
        // post-settlement re-check that comes back `unknown` (e.g. ci not yet
        // resolvable) must not erase a judged `pass` — unknown is "cannot
        // judge", not "failed" (measured 2026-12-11: a stray unknown at 18:57
        // overwrote the regate pass at 18:56 and the story silently fell from
        // verified to ready). Prefer pass > fail/block > unknown within a task,
        // then take the newest of the winning verdict class.
        // env_gated_pending is a JUDGED outcome (four checks ran, one tail is owed),
        // ranked just under pass — a later bare unknown must not erase it either.
        const RANK = { pass: 4, env_gated_pending: 3, fail: 2, block: 2, unknown: 1 };
        const gateEvents = events
          .filter((e) => typeof e?.kind === "string" && e.kind.startsWith("task.gate") && e?.detail?.verdict)
          .sort((a, b) => (RANK[String(b.detail.verdict)] ?? 0) - (RANK[String(a.detail.verdict)] ?? 0) || Number(b.at ?? 0) - Number(a.at ?? 0));
        const gateEvent = gateEvents[0];
        if (!gateEvent?.detail?.verdict) continue;
        const at = Number(gateEvent.at ?? task.updatedAt ?? 0);
        const prev = execution.get(key);
        // F26 (2026-12-12): the CROSS-card selection used "newest event wins",
        // which let a stale parent card's `unknown` re-check (the legacy
        // `bl-<change>` card survives a plan change as metadata) overwrite a
        // newer plan card's judged `pass` (measured: parent unknown at 10:48
        // beat 3.1's pass at 10:07 and the board read unknown). The same
        // RANK discipline the per-task stream already follows applies across
        // cards: a judged pass is not erased by a later "cannot judge".
        const rankOf = (v) => RANK[String(v)] ?? 0;
        if (prev && rankOf(gateEvent.detail.verdict === "fail" ? "block" : gateEvent.detail.verdict) < rankOf(prev.verdict)) continue;
        if (prev && rankOf(gateEvent.detail.verdict === "fail" ? "block" : gateEvent.detail.verdict) === rankOf(prev.verdict) && at < prev.at) continue;
        harvestStoryEvidence(changeId, gateEvent.detail, at);
        execution.set(key, {
          at,
          changeId,
          repo: repoId,
          // The ledger spells a judged failure `fail`; the gate's own verdict
          // vocabulary spells it `block`. Normalize so every face prints one word.
          verdict: gateEvent.detail.verdict === "fail" ? "block" : gateEvent.detail.verdict,
          checks: Array.isArray(gateEvent.detail.checks) ? gateEvent.detail.checks : [],
        });
      }
      // 审核面 — every review row of this wave. The change-level face is the
      // newest row across waves (round is per (wave, change); `at` leads).
      for (const row of ledger.listReviews(waveId)) {
        const changeId = String(row?.changeId ?? "").trim();
        if (!changeId) continue;
        const repoId = repoByChange.get(changeId) ?? self;
        const key = gateKey(repoId, changeId);
        const prev = reviewRows.get(key);
        if (prev && !reviewIsNewer(row, prev)) continue;
        reviewRows.set(key, {
          at: Number(row.at ?? 0),
          id: Number(row.id ?? 0),
          round: Number(row.round ?? 0),
          changeId,
          repo: repoId,
          verdict: String(row.verdict ?? ""),
          reviewer: row.reviewer ?? null,
          reasons: Array.isArray(row.reasons) ? row.reasons : [],
        });
      }
    }
    // One row per (repo, change), both faces named on it.
    const composed = new Map();
    for (const key of new Set([...execution.keys(), ...reviewRows.keys()])) {
      const exec = execution.get(key) ?? null;
      const review = reviewRows.get(key) ?? null;
      const changeId = exec?.changeId ?? review?.changeId;
      const repo = exec?.repo ?? review?.repo ?? self;
      const gateVerdict = exec?.verdict ?? null;
      const reviewVerdict = review?.verdict ?? null;
      const verdict = composeGateVerdict({ gateVerdict, reviewVerdict });
      if (!verdict) continue;
      composed.set(key, {
        changeId,
        repo,
        gate: {
          verdict,
          // The two faces, named: board rows print both and the story
          // aggregator requires BOTH to pass (lib/story-verdict.js).
          gateVerdict,
          reviewVerdict,
          review: review
            ? {
              verdict: review.verdict,
              reviewer: review.reviewer,
              round: review.round,
              at: review.at ? new Date(review.at).toISOString() : null,
              reasons: review.reasons,
            }
            : null,
          checks: exec?.checks ?? [],
          // The EXECUTION face's time only: gate acceptance items are proved
          // when the gate ran, so a later review must not make old evidence
          // look fresh (evidence validity compares this with `updated`).
          settledAt: exec?.at ? new Date(exec.at).toISOString() : null,
        },
      });
    }
    // How many repos claim each change id: the bare key is only written when
    // the answer cannot come from the wrong repo.
    const idCounts = new Map();
    for (const row of composed.values()) idCounts.set(row.changeId, (idCounts.get(row.changeId) ?? 0) + 1);
    const changes = new Map();
    for (const [key, row] of composed) {
      const gate = { ...row.gate, changeId: row.changeId, repo: row.repo };
      changes.set(key, gate);
      if (idCounts.get(row.changeId) === 1) changes.set(row.changeId, gate);
    }
    return { ok: true, changes, storyEvidence };
  } catch (err) {
    return { ok: false, reason: `台账读取失败：${String(err?.message ?? err)}`, changes: new Map(), storyEvidence: [] };
  }
}

/** Blueprint files + their optional `<name>.evidence.json` sidecar (story probes). */
export function loadBlueprintDocs(root = DEFAULT_ROOT, { product = null } = {}) {
  const dir = path.join(root, "product-blueprints");
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .filter((n) => n.endsWith(".yaml") || n.endsWith(".yml"))
    .sort()
    .map((n) => path.join(dir, n))
    .filter((file) => (product ? path.basename(file).replace(/\.ya?ml$/, "") === product : true))
    .map((file) => {
      const base = file.replace(/\.ya?ml$/, "");
      const evidenceFile = `${base}.evidence.json`;
      const sidecar = existsSync(evidenceFile) ? readJson(evidenceFile) : null;
      const evidence = Array.isArray(sidecar) ? sidecar : Array.isArray(sidecar?.evidence) ? sidecar.evidence : [];
      return { file, product: path.basename(base), evidence };
    });
}

/** Parse + validate every blueprint (same loader the checker uses). */
export function collectBlueprints(root = DEFAULT_ROOT, opts = {}) {
  const sources = loadSources(root);
  return loadBlueprintDocs(root, opts).map((row) => {
    let doc = null;
    let parseError = null;
    try {
      doc = loadYaml(readFileSync(row.file, "utf8"));
    } catch (err) {
      parseError = String(err?.message ?? err);
    }
    return {
      ...row,
      doc,
      parseError,
      validation: doc ? validateBlueprint(doc, { file: path.relative(root, row.file), sources }) : null,
    };
  });
}

/** JSON-safe copy: YAML 1.1 dates become Date objects, the panel expects JSON. */
function jsonSafe(doc) {
  if (!doc || typeof doc !== "object") return doc ?? {};
  return JSON.parse(JSON.stringify(doc));
}

/**
 * Board + verdict inputs for one root: declarations from openspec/changes,
 * verdicts from the ledger (or a fixture), evidence from gate acceptance items
 * plus the blueprint's sidecar probes.
 *
 * Cross-repo (D5): every story may declare `links.repos`; those repos are read
 * at `ref` (a commit, never a working tree) through `loadRepoChanges` and their
 * change rows join the same `changes[]` list, carrying `repo`. A repo we cannot
 * read is listed in `unresolvedRepos` and passed down so the stories naming it
 * stay ready (`STORY_LINK_REPO_UNRESOLVED`) instead of passing on partial data.
 *
 * Short-circuit (D3): no story declares `links.repos` ⇒ zero git subprocesses.
 * A `--repo` mapping alone never widens the scan — only a story declaration
 * does, and the scanned set is the union of all stories' declarations.
 */
export async function buildBoard({ root = DEFAULT_ROOT, gates = null, dbPath = null, product = null, now = null, repos = new Map(), self = "paas-tide", ref = "origin/main", federate = true } = {}) {
  const repoTargets = repos instanceof Map ? repos : new Map();
  let gateMap = gates;
  let gateSource = "fixture";
  let ledgerStoryEvidence = [];
  if (!gateMap) {
    const fromLedger = await gatesFromLedger({ dbPath, repos: repoTargets, self, root });
    gateMap = fromLedger.changes;
    ledgerStoryEvidence = Array.isArray(fromLedger.storyEvidence) ? fromLedger.storyEvidence : [];
    gateSource = fromLedger.ok ? "ledger" : `unavailable: ${fromLedger.reason}`;
  }

  const docs = collectBlueprints(root, { product });
  const loadRows = (rowList, repo) => rowList.map((row) => {
    const decl = parseChangeStoryDeclaration(row.proposalText);
    return {
      changeId: row.changeId,
      // null = this repo; a repo id = read from that repo at `ref`/`sha`.
      repo,
      archived: row.archived,
      created: row.created,
      stories: decl.stories,
      storyNone: decl.storyNone,
      storyExemptReason: decl.storyExemptReason,
      hasSection: decl.section.present,
    };
  });
  const localRows = loadRows(loadChanges(root), null);

  // Federation set = the union of the loaded stories' own `links.repos`, minus
  // this repo (a `--self` id resolves here and must not spawn a git read).
  const loadedStories = docs.flatMap((bp) => (Array.isArray(bp.doc?.user_stories) ? bp.doc.user_stories : []));
  const declaredRepoIds = federate
    ? [...new Set(
      loadedStories
        .flatMap((story) => (Array.isArray(story?.links?.repos) ? story.links.repos : []))
        .filter((id) => typeof id === "string" && REPO_ID_RE.test(id.trim()))
        .map((id) => id.trim()),
    )].filter((id) => id !== self)
    : [];

  const federatedRows = [];
  const federation = [];
  const unresolvedRepos = [];
  if (declaredRepoIds.length) {
    const storyIds = new Set(loadedStories.map((s) => String(s?.id ?? "").trim()).filter(Boolean));
    const wanted = new Set(loadedStories.flatMap((s) => (Array.isArray(s?.links?.changes) ? s.links.changes.map(String) : [])));
    for (const repoId of declaredRepoIds) {
      const repoPath = repoTargets.get(repoId) ?? path.resolve(root, "..", repoId);
      const loaded = loadRepoChanges({ repoId, repoPath, ref, wanted, storyIds });
      if (loaded.error) {
        // Unreadable is RED at the verdict layer, never "no relation found".
        unresolvedRepos.push({ repo: repoId, path: repoPath, error: loaded.error });
        federation.push({ repo: repoId, path: repoPath, ref, error: loaded.error });
        continue;
      }
      federatedRows.push(...loadRows(loaded.changes, repoId));
      federation.push({ repo: repoId, ref: loaded.ref, sha: loaded.sha, changes: loaded.changes.length, skippedForeign: loaded.skippedForeign });
    }
  }

  const changeRows = [...localRows, ...federatedRows];
  const changes = changeRows.map((row) => {
    const gate = gateForRow(gateMap, row, self);
    return {
      changeId: row.changeId,
      repo: row.repo,
      status: row.archived ? "archived" : "open",
      gate,
      // 执行面 — the lane's own `task.gate*` convergence self-check.
      gateVerdict: gate?.gateVerdict ?? gate?.verdict ?? null,
      // 审核面 — the reviewer's newest `wave_reviews` row (null = never reviewed,
      // which stays neutral: a missing review card is not a rejection).
      reviewVerdict: gate?.reviewVerdict ?? null,
      // 合并结论 — what the story aggregator judges on (block wins, see
      // composeGateVerdict).
      verdict: gate?.verdict ?? null,
    };
  });

  // Evidence comes from real gates only. A gate reachable through both its
  // composite and bare key is one gate — dedupeEvidence collapses the repeat.
  const gateEvidence = [];
  const seenGate = new Set();
  for (const [key, gate] of gateMap) {
    const changeId = String(gate?.changeId ?? key).trim();
    const repo = gate?.repo ?? null;
    const identity = `${repo ?? ""}\u0000${changeId}`;
    if (seenGate.has(identity)) continue;
    seenGate.add(identity);
    gateEvidence.push(...evidenceFromGate(changeId, gate, { at: gate?.settledAt ?? null }));
  }
  // F28: dotted story evidence is harvested from EVERY card's gate (the
  // change-level gate alone may be a plan card's, which never carries the
  // change's story declaration). Dedupe collapses overlaps with the loop above.
  if (ledgerStoryEvidence.length > 0) {
    gateEvidence.push(...ledgerStoryEvidence);
  }

  const boards = docs.map((bp) => {
    const sidecarEvidence = bp.evidence.map((entry) => ({ kind: "story-probe", ...entry }));
    const board = boardDocument({
      product: { id: bp.product, name: bp.product },
      blueprint: jsonSafe(bp.doc),
      changes,
      evidence: dedupeEvidence([...gateEvidence, ...sidecarEvidence]),
      generatedAt: now ?? new Date().toISOString(),
      unresolvedRepos: unresolvedRepos.map((row) => row.repo),
    });
    // depth (blueprint-story-depth) needs outcomes/roles/uses — fields that
    // live on the raw doc, which boardDocument deliberately does not emit.
    // Attaching the doc HERE (not re-reading files in the depth verb) keeps
    // one loader and makes computeDepth work on real boards, not only the
    // hand-built fixtures its first tests used (measured 2026-12-14: the
    // merged verb printed [] on every real board).
    return { ...board, blueprint: jsonSafe(bp.doc), sourceFile: path.relative(root, bp.file), parseError: bp.parseError, validation: bp.validation };
  });

  return {
    ok: docs.every((d) => !d.parseError),
    boards,
    changes: changeRows,
    gateSource,
    root,
    // Additive (D3/D5): per-repo read record (`sha` proves what was read; a
    // failed repo carries no sha) and the ids that could not be read.
    federated: federation,
    unresolvedRepos,
  };
}

function dedupeEvidence(entries) {
  const seen = new Set();
  const out = [];
  for (const entry of entries) {
    const key = [entry.storyId, entry.scenarioId, entry.path ?? "", entry.changeId ?? ""].join("\u0000");
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(entry);
  }
  return out;
}

// ── rendering ──────────────────────────────────────────────────────────────

const VERDICT_LABEL = { verified: "verified", blocked: "blocked ", ready: "ready    ", draft: "draft    " };

/**
 * `changeId:verdict@repo` — a cross-repo row names the repo it was judged in.
 * The verdict shown is the MERGED one (execution + review); when a review face
 * exists it rides beside it (`/review=block`) so a reader can see which face
 * carried the verdict instead of guessing why a lane pass reads blocked.
 */
export function changeLabel(change) {
  const verdict = change?.verdict ?? change?.gateVerdict ?? "未判";
  const review = change?.reviewVerdict ? `/review=${change.reviewVerdict}` : "";
  const body = `${change.changeId}:${verdict}${review}`;
  return change?.repo ? `${body}@${change.repo}` : body;
}

function storyLine(row) {
  const changes = row.changes.length ? row.changes.map(changeLabel).join(", ") : "—";
  return `  ${String(row.id).padEnd(32)} ${VERDICT_LABEL[row.verdict] ?? row.verdict}  changes(${row.changes.length}): ${changes}`;
}

function printBoard(board) {
  const k = board.kpis;
  console.log(`\n${board.product.id} — ${k.total} story(ies) · verified ${k.verified}/${k.total} (${k.verifiedRatio}) · blocked ${k.blocked} · ready ${k.ready} · draft ${k.draft}`);
  console.log(`  蓝图 ${board.sourceFile} · 生成于 ${board.generatedAt}`);
  for (const row of board.stories) console.log(storyLine(row));
}

function printStory(row) {
  console.log(`${row.id} — ${row.verdict}${row.tampered ? "（曾手改 status: verified，数据不支持）" : ""}`);
  if (row.title) console.log(`  ${row.title}`);
  console.log(`  作为 ${row.asA}`);
  console.log(`  想要 ${row.iWant}`);
  console.log(`  以便 ${row.soThat}`);
  console.log(`  关联 change：${row.changes.length ? "" : "—"}`);
  for (const c of row.changes) {
    const ambiguous = Array.isArray(c.ambiguousRepos) && c.ambiguousRepos.length > 1
      ? `  ambiguous=${c.ambiguousRepos.join("/")}`
      : "";
    console.log(`    ${changeLabel(c)}  gate=${c.gateVerdict ?? "未判"}${c.reviewVerdict ? `  review=${c.reviewVerdict}` : ""}${c.failingChecks?.length ? `  fail=${c.failingChecks.join("/")}` : ""}${ambiguous}`);
  }
  console.log("  acceptance：");
  for (const s of row.scenarios ?? []) {
    const ev = (s.evidence ?? []).map((e) => e.path ?? e.kind ?? "?").join(", ");
    console.log(`    ${s.id}  ${s.covered ? `✔ 证据 ${ev}` : "✘ 缺证据"}`);
  }
  if (row.reasons?.length) {
    console.log("  还差：");
    for (const r of row.reasons) console.log(`    - ${r.message}`);
  }
}

function allStories(boards) {  return boards.flatMap((b) => b.stories.map((s) => ({ ...s, product: b.product.id })));
}

/**
 * The story's full implementation chain, assembled from the ledger. Pure read:
 * one query per level, every join key already exists in the schema. Exported
 * for tests; the CLI verb `trace` is the only writer of its output.
 */
export function traceStory(story, { dbPath = null } = {}) {
  const changeIds = (story.changes ?? []).map((c) => c.changeId);
  const out = {
    story: { id: story.id, title: story.title, verdict: story.verdict, scenarios: (story.scenarios ?? []).length },
    changes: [],
    ledger: "unavailable",
  };
  if (changeIds.length === 0) return out;
  let db;
  try {
    const Database = createRequire(import.meta.url)("better-sqlite3");
    const file = dbPath ?? process.env.TIDE_DB ?? path.join(homedir(), ".facet", "tide.db");
    if (!existsSync(file)) return out;
    db = new Database(file, { readonly: true });
    out.ledger = "read";
  } catch {
    return out;
  }
  try {
    for (const gate of story.changes ?? []) {
      const row = {
        changeId: gate.changeId,
        gateVerdict: gate.gateVerdict ?? null,
        failingChecks: gate.failingChecks ?? [],
        tasks: [],
      };
      const tasks = db
        .prepare("SELECT task_id, wave_id, status FROM task_ledger WHERE change_id = ?")
        .all(gate.changeId);
      for (const t of tasks) {
        const sessions = db
          .prepare("SELECT session_id, parent_id, agent, opened_at, closed_at FROM session_budget WHERE task_id = ? ORDER BY opened_at")
          .all(t.task_id);
        const events = db
          .prepare("SELECT kind, at FROM task_events WHERE task_id = ? ORDER BY id DESC LIMIT 12")
          .all(t.task_id);
        row.tasks.push({
          taskId: t.task_id,
          waveId: t.wave_id,
          status: t.status,
          sessions: sessions.map((s) => ({
            sessionId: s.session_id,
            parentId: s.parent_id ?? null,
            agent: s.agent ?? null,
            openedAt: s.opened_at ?? null,
            closedAt: s.closed_at ?? null,
          })),
          recentEvents: events.map((e) => ({ kind: e.kind, at: e.at })),
        });
      }
      out.changes.push(row);
    }
  } finally {
    db.close();
  }
  return out;
}

/** Human-readable rendering of traceStory's output. Exported for tests. */
export function formatTrace(trace) {
  const lines = [`${trace.story.id}  (${trace.story.title})`, `  verdict: ${trace.story.verdict} · ${trace.story.scenarios} scenario(s) · ledger: ${trace.ledger}`];
  for (const c of trace.changes) {
    lines.push(`├─ change ${c.changeId}  gate=${c.gateVerdict ?? "未判"}${c.failingChecks.length ? ` fail=${c.failingChecks.join("/")}` : ""}`);
    for (const t of c.tasks) {
      lines.push(`│  ├─ task ${t.taskId}  wave=${t.waveId}  status=${t.status}`);
      for (const s of t.sessions) {
        const dur = s.openedAt && s.closedAt ? `${Math.round((s.closedAt - s.openedAt) / 60000)}min` : s.openedAt ? "open" : "?";
        lines.push(`│  │  └─ session ${s.sessionId}  agent=${s.agent ?? "?"}  ${dur}`);
      }
      if (t.sessions.length === 0) lines.push("│  │  └─ （台账无 session 记录——该 task 未经过 ACP 派发或 session_budget 未记）");
    }
  }
  return lines.join("\n");
}

function printTrace(trace) {
  console.log(formatTrace(trace));
}

// ── depth (openspec: blueprint-story-depth) ────────────────────────────────

/**
 * Per-domain depth metrics from one board document.
 *
 * For each domain (from `blueprint.uses.domains`), count stories, sum their
 * acceptance scenarios, and compute entryFaces = outcomes + roles. The target
 * is entryFaces × 2 (each entry face should yield ~2 stories). depthGap =
 * target − stories (positive = under-target, negative = over-target).
 * Sorted by depthGap descending — biggest gap first for the proposer pump.
 */
export function computeDepth(board) {
  const bp = board?.blueprint ?? {};
  const domainIds = (Array.isArray(bp?.uses?.domains) ? bp.uses.domains : []).map(String);
  const outcomes = Array.isArray(bp?.outcomes) ? bp.outcomes.length : 0;
  const roles = Array.isArray(bp?.roles) ? bp.roles.length : 0;
  const entryFaces = outcomes + roles;

  // Group stories by domain
  const byDomain = new Map();
  for (const story of board?.stories ?? []) {
    const domains = Array.isArray(story?.domains) ? story.domains.map(String) : [];
    const scenarios = (story?.scenarios ?? []).length;
    for (const dom of domains) {
      if (!domainIds.includes(dom)) continue;
      if (!byDomain.has(dom)) byDomain.set(dom, { stories: 0, scenarios: 0 });
      byDomain.get(dom).stories += 1;
      byDomain.get(dom).scenarios += scenarios;
    }
  }

  const rows = domainIds.map((dom) => {
    const m = byDomain.get(dom) ?? { stories: 0, scenarios: 0 };
    const target = entryFaces * 2;
    return {
      domain: dom,
      stories: m.stories,
      scenarios: m.scenarios,
      entryFaces,
      target,
      depthGap: target - m.stories,
    };
  });

  // Sort: biggest positive gap first (most under-served domain)
  rows.sort((a, b) => b.depthGap - a.depthGap);
  return rows;
}

/** render depth rows as JSON */
function printDepth(rows) {
  console.log(JSON.stringify(rows, null, 2));
}

// ── command ────────────────────────────────────────────────────────────────

export async function blueprintMain(argv = [], { root = DEFAULT_ROOT, dbPath = null } = {}) {
  const args = [...argv];
  // `--flag value` pairs carry values, so they must leave argv before the verb
  // and subject are read (a repo path read as a verb is a silent no-op).
  const valueFlag = (name) => {
    const i = args.indexOf(`--${name}`);
    if (i === -1) return null;
    const value = args[i + 1] ?? null;
    args.splice(i, 2);
    return value;
  };
  // `--repo` is repeatable, so it leaves argv first, in both spellings.
  // Syntax here is `--repo <id>=<path>`; dispatch cards use `--repos
  // "id:path[:branch]"` (each repo may carry its own branch) — `--ref` is one
  // global commit. Mixing the two silently would pick the wrong path.
  const repoSpecs = [];
  for (let i = 0; i < args.length; i += 1) {
    const inline = args[i].match(/^--repo=([\s\S]*)$/);
    if (inline) {
      repoSpecs.push(inline[1]);
      args.splice(i, 1);
      i -= 1;
      continue;
    }
    if (args[i] === "--repo") {
      repoSpecs.push(args[i + 1] ?? "");
      args.splice(i, 2);
      i -= 1;
    }
  }
  const repoMap = new Map();
  for (const spec of repoSpecs) {
    const eq = spec.indexOf("=");
    if (eq <= 0 || eq === spec.length - 1) {
      console.error('--repo 语法是 --repo <id>=<path>（如 --repo fd-recruitment-mcp=/code/fd-recruitment-mcp）；派发卡那边是 --repos "id:path[:branch]"，两者不是同一种写法');
      process.exitCode = 2;
      return 2;
    }
    const id = spec.slice(0, eq).trim();
    const repoPath = spec.slice(eq + 1).trim();
    if (repoMap.has(id)) {
      // One id, one path: picking one silently is how a gate reads the wrong repo.
      console.error(`--repo ${id} 给了两次——同一个 repo 不静默取一个，请只给一次`);
      process.exitCode = 2;
      return 2;
    }
    repoMap.set(id, path.resolve(repoPath));
  }
  // Read once: valueFlag() consumes the pair, so a second call returns null.
  const rootFlag = valueFlag("root");
  const rootDir = rootFlag ? path.resolve(rootFlag) : root;
  const gatesFile = valueFlag("gates");
  const outFile = valueFlag("out");
  const product = valueFlag("product");
  const dbFlag = valueFlag("db");
  const selfFlag = valueFlag("self");
  const self = selfFlag ?? "paas-tide";
  const ref = valueFlag("ref") ?? "origin/main";
  const json = args.includes("--json");
  const verb = args.find((a) => !a.startsWith("--")) ?? "list";
  const subject = args.filter((a) => !a.startsWith("--"))[1] ?? null;

  if (verb === "audit") {
    const changes = loadChanges(rootDir).map((row) => {
      const decl = parseChangeStoryDeclaration(row.proposalText);
      return { changeId: row.changeId, storyNone: decl.storyNone, storyExemptReason: decl.storyExemptReason, created: row.created };
    });
    const rows = auditExemptions(changes);
    if (json) {
      console.log(JSON.stringify({ exemptions: rows }, null, 2));
      return 0;
    }
    if (rows.length === 0) {
      console.log("没有 story: none 豁免（全仓 change 都登记了用户故事）");
      return 0;
    }
    console.log(`story: none 豁免（${rows.length} 条）：`);
    for (const row of rows) console.log(`  ${row.changeId}${row.created ? ` (${row.created})` : ""}: ${row.reason ?? "（缺理由）"}`);
    return 0;
  }

  const gates = gatesFile ? normalizeGateFile(readJson(path.resolve(rootDir, gatesFile))) : null;
  const built = await buildBoard({ root: rootDir, gates, dbPath: dbFlag ?? dbPath, product, repos: repoMap, self, ref });

  if (built.gateSource.startsWith("unavailable") && !json) {
    // "No ledger" must never read as "nothing failed".
    console.error(`tide blueprint: ${built.gateSource} —— gate 状态按「未判」处理（故事不会 verified）`);
  }
  // stderr, never stdout: JSON consumers must keep parsing, but a repo nobody
  // read cannot be silent (D5: 打印未解析 repo 清单).
  if (built.unresolvedRepos?.length) {
    const list = built.unresolvedRepos.map((row) => `${row.repo}（${row.path}）`).join("、");
    console.error(`tide blueprint: repo 未解析，引用它的故事不判绿：${list} —— ${built.unresolvedRepos[0].error}`);
  }
  for (const board of built.boards) {
    if (board.parseError) {
      console.error(`tide blueprint: ${board.sourceFile} YAML 解析失败：${board.parseError}`);
      return 1;
    }
  }

  if (verb === "board") {
    const payload = built.boards.length === 1 ? built.boards[0] : { boards: built.boards };
    const text = JSON.stringify(payload, null, 2);
    if (outFile) {
      writeFileSync(path.resolve(rootDir, outFile), `${text}\n`);
      console.log(`wrote ${outFile}`);
    } else {
      console.log(text);
    }
    return 0;
  }

  if (verb === "show") {
    if (!subject) {
      console.error("tide blueprint show <storyId>");
      return 2;
    }
    const row = allStories(built.boards).find((r) => r.id === subject);
    if (!row) {
      console.error(`tide blueprint: 没有故事「${subject}」（tide blueprint list 看全部）`);
      return 1;
    }
    if (json) {
      console.log(JSON.stringify(row, null, 2));
      return 0;
    }
    printStory(row);
    return 0;
  }

  if (verb === "trace") {
    // story → changes → tasks → ACP sessions → gate events, in one read.
    // WHY (2026-12-11, user): "一个蓝图可能涉及多个 acp 会话，有机制包含他们的
    // 关系吗？调试的时候需要知道到底一个蓝图是怎么实现的。" Every join key
    // already exists (story.links.changes → task_ledger.change_id →
    // session_budget.task_id → task_events) — only the read face was missing.
    if (!subject) {
      console.error("tide blueprint trace <storyId> [--json]");
      return 2;
    }
    const row = allStories(built.boards).find((r) => r.id === subject);
    if (!row) {
      console.error(`tide blueprint: 没有故事「${subject}」（tide blueprint list 看全部）`);
      return 1;
    }
    const trace = traceStory(row, { dbPath: dbFlag ?? dbPath });
    if (json) {
      console.log(JSON.stringify(trace, null, 2));
      return 0;
    }
    printTrace(trace);
    return 0;
  }

  if (verb === "depth") {
    // One row per DOMAIN. Several boards can name the same domain (facet appears
    // in facet-core and tide-dashboard); per-board rows double-counted it and
    // the operator could not tell which gap was real (measured 2026-12-14).
    // Merge by domain: stories/scenarios SUM (each board's stories carry that
    // domain's depth), entryFaces/target take the MAX board (the densest face
    // claims the highest bar).
    const byDomain = new Map();
    for (const board of built.boards) {
      for (const row of computeDepth(board)) {
        const prev = byDomain.get(row.domain);
        if (!prev) { byDomain.set(row.domain, { ...row }); continue; }
        prev.stories += row.stories;
        prev.scenarios += row.scenarios;
        prev.entryFaces = Math.max(prev.entryFaces, row.entryFaces);
        prev.target = Math.max(prev.target, row.target);
        prev.depthGap = prev.target - prev.stories;
      }
    }
    const rows = [...byDomain.values()];
    rows.sort((a, b) => b.depthGap - a.depthGap);
    printDepth(rows);
    return 0;
  }

  if (verb !== "list") {
    console.error(`tide blueprint: 未知子命令「${verb}」——list | show <story> | trace <story> | board | audit | depth`);
    return 2;
  }

  if (json) {
    console.log(JSON.stringify({ gateSource: built.gateSource, boards: built.boards }, null, 2));
    return 0;
  }
  for (const board of built.boards) printBoard(board);
  return 0;
}

const invokedDirectly = process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));
if (invokedDirectly) {
  process.exitCode = await blueprintMain(process.argv.slice(2));
}
