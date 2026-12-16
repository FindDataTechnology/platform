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
// Any other verdict records the event and leaves the task status untouched.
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
import { buildGithubCiProbe } from "../server/tide-gate-probes.js";
import { resolveBrowserBaseUrl } from "../server/browser-steps-probe.js";
import { runTideGate } from "../server/tide-gate.js";
import { configureWaveLedgerDb, getTask, getWaveDb, listReviews, recordReview, recordTaskEvent, refreshEvidenceGate, completeTask, taskTransitionById } from "../lib/wave-ledger.js";
import { runCwdOf } from "../server/tide-task-card.js";

function arg(flags, name) {
  const i = flags.indexOf(`--${name}`);
  return i >= 0 ? flags[i + 1] : null;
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
    if (!ancestorOf("gitee/main") && !ancestorOf("HEAD")) {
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
    const acceptanceTreeDeclOf = (t) => {
      try {
        const changeId = String(t?.changeId ?? task.changeId ?? "").trim();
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
          if (decl?.ok && Array.isArray(decl.scenarios) && decl.scenarios.length > 0) return decl.scenarios;
        }
        return null;
      } catch { return null; }
    };
    probes = await gateProbesOf({ task: { ...task, repo: treeRoot }, evidence, cwd: treeRoot, acceptanceTreeDeclOf });
    // CI: judge the collection commit directly; a never-pushed sha falls through
    // to the repo's pushed base, same as the dispatch path. --ci-snapshot pins
    // the judge to ONE public snapshot sha instead of the moving gitee/main
    // fallback: the snapshot is the public mirror of the whole tree at cut
    // time, so "its CI is green" covers every collection sha below it — and
    // peers pushing mid-settle can no longer strand half the batch on unknown.
    const ciSnapshot = arg(flags, "ci-snapshot");
    if (ciSnapshot) {
      const slug = githubSlugOfRemote(treeRoot);
      if (!slug) {
        console.error("--ci-snapshot: cannot resolve the repo's github remote");
        process.exit(2);
      }
      // `gh run list --commit` needs the full 40-char sha (see tide-gate-probes
      // header); resolve short input via the API first.
      let snapFull = String(ciSnapshot);
      if (snapFull.length < 40) {
        try {
          snapFull = execFileSync("gh", ["api", `repos/${slug}/commits/${snapFull}`, "--jq", ".sha"], { encoding: "utf8", timeout: 30_000 }).trim();
        } catch {
          console.error(`--ci-snapshot ${ciSnapshot}: cannot resolve to a full sha`);
          process.exit(2);
        }
      }
      probes.ci = buildGithubCiProbe({ slug, sha: snapFull });
    } else {
      const slug = githubSlugOfRemote(treeRoot);
      if (slug) probes.ci = buildGithubCiProbe({ slug, sha: mergedSha, fallbackSha: giteeBaseOf(treeRoot) });
    }
  } else {
    evidence = evidenceOf(task);
    probes = await gateProbesOf({ task, evidence, cwd: evidence.workspace });
  }
  const gate = await runTideGate({ task, evidence, probes });

  // byRole provenance in the gate detail is what probe-role-dispatch-compliance
  // judges. A coordinator run carries its override reason so a deliberate
  // override reads as reasoned (an unreasoned one is still flagged).
  const detail = { attempt: task.attempt, detail: { verdict: gate.verdict, missing: gate.missing ?? [], checks: gate.checks, byRole, ...(overrideReason ? { overrideReason } : {}) } };
  if (!dryRun) {
    recordTaskEvent(taskId, "task.gate", detail);
    // F33: the re-judged verdict must also reach the snapshot admit reads —
    // a gate event alone left a done card's evidenceRef.gateVerdict stale
    // (mig61 1.1/2.3: regate pass, admit still missing `<task>:gate`).
    refreshEvidenceGate(taskId, { verdict: gate.verdict, missing: gate.missing ?? [], checks: gate.checks });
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
  let review = null;
  if (!dryRun && (task.kind === "verify" || (task.kind === "review" && gate.verdict === "pass")) && task.changeId && gate.verdict !== "env_gated_pending") {
    try {
      review = fileVerifyReviewRow(task, gate, { byRole, overrideReason });
    } catch (e) {
      console.error(`[tide-regate] review row NOT filed: ${e?.message ?? e} — admit will keep missing ${taskId}:verify`);
    }
  }

  // A verifier run leaves a durable evidence note next to the change (the
  // 验证岗's "记录命令与真实返回" — carried into the repo, not just the ledger).
  let notePath = null;
  if (!dryRun && byRole === "verifier" && task.changeId) {
    try {
      const fs = await import("node:fs");
      const path = await import("node:path");
      // An ARCHIVED change keeps its notes next to the archive entry; writing
      // under openspec/changes/<id>/ would RESURRECT the active directory
      // (measured 2026-12-11: decouple-local-from-registry came back as an
      // untracked notes/ tree after a verifier regate on the archived card).
      const active = path.join(process.cwd(), "openspec", "changes", String(task.changeId));
      let root;
      if (fs.existsSync(active)) {
        root = path.join(active, "notes");
      } else {
        // A REAL archive entry carries proposal/tasks; a notes-only directory is
        // a ghost (born when an earlier note write mis-targeted the archive
        // path for an active change, 2026-12-11). Ghosts neither attract notes
        // nor count as "already archived".
        const archiveDir = path.join(process.cwd(), "openspec", "changes", "archive");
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
        root = hit ? path.join(archiveDir, hit, "notes") : path.join(active, "notes");
      }
      fs.mkdirSync(root, { recursive: true });
      notePath = path.join(root, `verify-${Date.now()}.md`);
      const checks = (gate.checks ?? []).map((c) => `- ${c.id}: ${c.status}${c.reason ? ` — ${c.reason}` : ""}`).join("\n");
      fs.writeFileSync(notePath, `# Verifier evidence — ${taskId}\n\n- verdict: **${gate.verdict}**\n- byRole: verifier (deterministic tide-regate --role verifier)\n- at: ${new Date().toISOString()}\n\n## checks\n${checks}\n\n## reproduce\n\`node scripts/tide-regate.mjs ${taskId} --role verifier\`\n`);
    } catch (e) { notePath = null; console.error(`[tide-regate] note write skipped: ${e?.message ?? e}`); }
  }

  let settled = null;
  // `offered` settles too (20:00): a pre-dispatch regate runs right before the
  // turn, when the card is already offered — an all-pass verdict proves the
  // card is done regardless of that intermediate status (completeTask moves
  // offered → done through the legal cache edges).
  const settledStatuses = new Set(["ready", "offered", "queued"]);
  if (!dryRun && gate.verdict === "pass" && (task.status === "offered" || task.status === "queued")) {
    // completeTask requires ready; offered→ready and queued→ready are legal
    // edges. queued included (b7 00:12): a needs-chain card regated early gets
    // its pass honored instead of burning another dispatch to re-judge.
    taskTransitionById(taskId, "ready", { reason: "pre_dispatch_regate" });
  }
  if (!dryRun && gate.verdict === "pass" && settledStatuses.has(task.status)) {
    settled = completeTask(taskId, { gate });
  }

  if (asJson) {
    process.stdout.write(JSON.stringify({ taskId, status: task.status, gate, review, settled, dryRun }, null, 2) + "\n");
  } else {
    console.log(`${taskId} [${task.status}] → verdict ${gate.verdict}${gate.missing?.length ? ` (missing: ${gate.missing.join(",")})` : ""}`);
    for (const c of gate.checks) console.log(`  ${c.id}: ${c.status}${c.reason ? ` — ${c.reason}` : ""}`);
    if (review?.filed) console.log(`  review row filed: ${review.row.verdict} · round ${review.row.round} · reviewer=${review.row.reviewer}`);
    else if (review?.row) console.log(`  review row: already ${review.row.verdict} (round ${review.row.round}) — no duplicate filed`);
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
