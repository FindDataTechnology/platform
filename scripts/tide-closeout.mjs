// ── tide-closeout: deterministic closeout for landed changes ────────────────
//
// A change whose landed_sha is already an ancestor of main does NOT need an LLM
// session to finish: archiving its openspec change directory and closing the
// evidence rows are facts on disk + PG. This runner is the deterministic
// executor for the `tide-closeout` flow template (usesLlm=false,
// occupiesSlot=false). It never opens a worker, never force-pushes, and never
// mutates a change whose landed_sha is not proven on main.
//
// Default: dry-run (validates + archives inside a throwaway worktree, prints
// what would change, writes nothing). `--apply` commits/pushes the archive
// commit, writes phase=archived, and closes the merge card via the existing
// `task.reconciled` path (tide-reconcile.applyClassification).

import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { homedir, tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import * as ledger from "../lib/wave-ledger.js";
import { configureWaveLedgerDb } from "../lib/wave-ledger.js";
import { listChanges, writebackArchivedChange } from "../lib/tide-change-store.js";
import { applyClassification } from "./tide-reconcile.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_REPO = path.resolve(__dirname, "..");

/** Pure: what to do for one landed change, given facts read from main + PG. */
export function closeoutActionFor({ phase, landedSha, activeOnMain, archivedOnMain, ancestorOfMain } = {}) {
  if (!phase) return { ok: false, action: "blocked", reason: "missing-phase" };
  if (phase === "archived") return { ok: true, action: "skip", reason: "already-archived-phase" };
  if (phase !== "landed") return { ok: false, action: "skip", reason: "not-landed" };
  if (archivedOnMain && !activeOnMain) return { ok: true, action: "mark-archived", reason: "already-archived-on-main" };
  if (!landedSha) return { ok: false, action: "blocked", reason: "missing-landed-sha" };
  if (!ancestorOfMain) return { ok: false, action: "blocked", reason: "landed-sha-not-on-main" };
  if (!activeOnMain && !archivedOnMain) return { ok: false, action: "blocked", reason: "change-dir-not-on-main" };
  return { ok: true, action: "archive", reason: "landed-on-main" };
}

/** Pure: may this merge card be closed by closeout? Never touch a live run. */
export function mergeCardCloseoutAction(status) {
  const s = String(status ?? "").toLowerCase();
  if (s === "done") return { close: false, reason: "already-done" };
  if (s === "cancelled" || s === "failed") return { close: false, reason: `terminal-${s}` };
  if (s === "running" || s === "leased") return { close: false, reason: `live-${s}` };
  if (["queued", "blocked", "ready", "offered"].includes(s)) return { close: true, reason: "archived-change" };
  return { close: false, reason: `unknown-${s || "empty"}` };
}

function run(cmd, args, { cwd = null, allowFail = false, timeout = 120_000 } = {}) {
  const r = spawnSync(cmd, args, { cwd, encoding: "utf8", timeout });
  const out = `${r.stdout ?? ""}${r.stderr ?? ""}`.trim();
  if (r.error) {
    if (allowFail) return { status: 1, out: r.error.message };
    throw r.error;
  }
  if (r.status !== 0 && !allowFail) {
    throw new Error(`${cmd} ${args.join(" ")} failed (exit ${r.status}): ${out}`);
  }
  return { status: r.status ?? 1, out };
}

function parseMainRef(ref) {
  const parts = String(ref || "gitee/main").split("/");
  if (parts.length >= 2) return { remote: parts[0], branch: parts.slice(1).join("/") };
  return { remote: "gitee", branch: ref || "main" };
}

function flagValue(argv, name) {
  const i = argv.indexOf(`--${name}`);
  return i >= 0 ? argv[i + 1] ?? null : null;
}

function archiveBasename(changeId, dirPath) {
  const base = path.basename(String(dirPath || ""));
  return base === changeId || base.endsWith(`-${changeId}`);
}

function listArchivedOnRef(repo, mainRef) {
  const r = run("git", ["-C", repo, "ls-tree", "-d", "--name-only", mainRef, "openspec/changes/archive/"], { allowFail: true });
  return r.status === 0 ? r.out.split("\n").map((s) => s.trim()).filter(Boolean) : [];
}

function archiveChangeInWorktree({ repo, mainRef, changeId, apply, remote, branch }) {
  const wt = mkdtempSync(path.join(tmpdir(), `tide-closeout-${changeId}-`));
  const cleanup = () => {
    try { run("git", ["-C", repo, "worktree", "remove", "--force", wt], { allowFail: true }); } catch { /* best effort */ }
    try { rmSync(wt, { recursive: true, force: true }); } catch { /* best effort */ }
  };
  const added = run("git", ["-C", repo, "worktree", "add", "--detach", wt, mainRef], { allowFail: true });
  if (added.status !== 0) {
    cleanup();
    return { ok: false, reason: "worktree-add-failed", detail: added.out };
  }
  try {
    const ensureScript = path.join(repo, "scripts", "openspec-ensure-purpose.mjs");
    if (existsSync(ensureScript)) {
      const ensured = run(process.execPath, [ensureScript, "--root", wt, "--change", changeId], { cwd: wt, allowFail: true });
      if (ensured.status !== 0) {
        // Purpose fill is best effort, matching the steward one-shot; strict
        // validate below is the authority that can actually stop the archive.
      }
    }
    const validated = run("openspec", ["validate", changeId, "--strict"], { cwd: wt, allowFail: true });
    if (validated.status !== 0) {
      cleanup();
      return { ok: false, reason: "openspec-validate-failed", detail: validated.out };
    }
    const archived = run("openspec", ["archive", changeId, "-y"], { cwd: wt, allowFail: true });
    if (archived.status !== 0) {
      cleanup();
      return { ok: false, reason: "openspec-archive-failed", detail: archived.out };
    }
    const status = run("git", ["-C", wt, "status", "--porcelain"], { allowFail: true });
    const files = status.out.split("\n").map((s) => s.trim()).filter(Boolean);
    if (files.length === 0) {
      cleanup();
      return { ok: false, reason: "archive-produced-no-changes" };
    }
    if (!apply) {
      cleanup();
      return { ok: true, dryRun: true, files, detail: archived.out };
    }
    const addedFiles = run("git", ["-C", wt, "add", "-A"], { allowFail: true });
    if (addedFiles.status !== 0) {
      cleanup();
      return { ok: false, reason: "git-add-failed", detail: addedFiles.out };
    }
    const commit = run("git", ["-C", wt, "-c", "user.name=tide-closeout", "-c", "user.email=tide-closeout@finddata.local", "commit", "-m", `tide(closeout): archive ${changeId}`], { allowFail: true });
    if (commit.status !== 0) {
      cleanup();
      return { ok: false, reason: "git-commit-failed", detail: commit.out };
    }
    const sha = run("git", ["-C", wt, "rev-parse", "HEAD"], { allowFail: true }).out.trim();
    const push = run("git", ["-C", wt, "push", remote, `HEAD:refs/heads/${branch}`], { allowFail: true, timeout: 180_000 });
    if (push.status !== 0) {
      // Keep the worktree on push rejection so a human can retry without losing
      // the validated archive; report the path in the summary.
      return { ok: false, reason: "git-push-failed", detail: push.out, worktree: wt, commit: sha };
    }
    cleanup();
    run("git", ["-C", repo, "fetch", remote, branch, "-q"], { allowFail: true });
    return { ok: true, sha, files, detail: archived.out };
  } catch (e) {
    cleanup();
    return { ok: false, reason: "exception", detail: String(e?.message ?? e) };
  }
}

function closeMergeCards(changeId, { apply, archivePath, now = Date.now() } = {}) {
  let tasks = [];
  try { tasks = ledger.listTaskLedgerByChange(changeId) ?? []; } catch { return { candidates: [], closed: 0 }; }
  const mergeTasks = tasks.filter((t) => String(t.taskId ?? "").endsWith("--merge"));
  const candidates = mergeTasks.map((t) => ({ taskId: t.taskId, status: t.status, ...mergeCardCloseoutAction(t.status) }));
  const toClose = candidates.filter((c) => c.close && c.status !== "done");
  if (!apply || toClose.length === 0) return { candidates, closed: 0 };
  const items = toClose.map((c) => ({
    taskId: c.taskId,
    changeId,
    archivePath: archivePath ?? null,
    checkedAt: now,
  }));
  applyClassification({ archived: items }, ledger, { now });
  return { candidates, closed: toClose.length };
}

export async function closeoutMain(argv = []) {
  const apply = argv.includes("--apply");
  const json = argv.includes("--json");
  const repo = path.resolve(flagValue(argv, "repo") ?? DEFAULT_REPO);
  const mainRef = flagValue(argv, "main-ref") ?? "gitee/main";
  const { remote, branch } = parseMainRef(mainRef);
  const only = flagValue(argv, "change");
  const dbPath = path.resolve(flagValue(argv, "db") ?? process.env.TIDE_DB ?? path.join(homedir(), ".facet", "tide.db"));
  configureWaveLedgerDb(dbPath);

  const rows = await listChanges({ phase: "landed" });
  const targets = only ? rows.filter((r) => r.change_id === only) : rows;
  if (only && targets.length === 0) {
    const err = { ok: false, error: `landed change not found: ${only}` };
    if (json) console.log(JSON.stringify(err, null, 2));
    else console.error(`tide-closeout: 没有 phase=landed 的 change ${only}`);
    return 2;
  }
  if (apply) await run("git", ["-C", repo, "fetch", remote, branch, "-q"], { allowFail: true });
  run("git", ["-C", repo, "rev-parse", "--verify", mainRef], { allowFail: false });

  const results = [];
  let failed = 0;
  let changed = 0;
  for (const row of targets) {
    const changeId = row.change_id;
    const landedSha = row.landed_sha ? String(row.landed_sha) : null;
    const ancestor = landedSha ? run("git", ["-C", repo, "merge-base", "--is-ancestor", landedSha, mainRef], { allowFail: true }).status === 0 : false;
    const activeOnMain = run("git", ["-C", repo, "cat-file", "-e", `${mainRef}:openspec/changes/${changeId}`], { allowFail: true }).status === 0;
    const archivedOnMain = listArchivedOnRef(repo, mainRef).some((p) => archiveBasename(changeId, p));
    const action = closeoutActionFor({
      phase: row.phase,
      landedSha,
      activeOnMain,
      archivedOnMain,
      ancestorOfMain: ancestor,
    });
    let result = { changeId, landedSha, activeOnMain, archivedOnMain, ancestorOfMain: ancestor, ...action };
    if (!action.ok || action.action === "skip") {
      if (!action.ok) failed++;
      results.push(result);
      continue;
    }
    let archivePath = archivedOnMain ? listArchivedOnRef(repo, mainRef).find((p) => archiveBasename(changeId, p)) : null;
    if (action.action === "archive") {
      const arch = archiveChangeInWorktree({ repo, mainRef, changeId, apply, remote, branch });
      result = { ...result, archive: arch };
      if (!arch.ok) {
        failed++;
        results.push(result);
        continue;
      }
      const archiveLine = arch.files?.find((f) => f.includes("openspec/changes/archive/"));
      if (archiveLine) archivePath = archiveLine.replace(/^.{2}\s+/, "").replace(/\/$/, "");
    }
    if (apply) {
      try {
        await writebackArchivedChange(changeId, { db: undefined });
      } catch (e) {
        result = { ...result, phaseWriteback: { ok: false, error: String(e?.message ?? e) } };
        failed++;
        results.push(result);
        continue;
      }
    }
    const cards = closeMergeCards(changeId, { apply, archivePath, now: Date.now() });
    if (apply) changed++;
    results.push({ ...result, phaseWriteback: apply ? { ok: true } : { ok: true, dryRun: true }, mergeCards: cards });
  }

  const summary = { ok: failed === 0, mode: apply ? "apply" : "dry-run", repo, mainRef, total: targets.length, changed, failed, results };
  if (json) {
    console.log(JSON.stringify(summary, null, 2));
  } else {
    console.log(`tide-closeout (${summary.mode}): ${summary.total} landed change(s), ${summary.changed} closed, ${summary.failed} failed`);
    for (const r of results) {
      const arch = r.archive ? ` archive=${r.archive.ok ? (r.archive.dryRun ? `dry-run(${r.archive.files.length} files)` : r.archive.sha) : r.archive.reason}` : "";
      const cards = r.mergeCards ? ` mergeCards=${r.mergeCards.candidates.map((c) => `${c.taskId.slice(-24)}:${c.status}${c.close ? "→done" : `(${c.reason})`}`).join(",") || "none"}` : "";
      console.log(`  ${r.ok ? "✓" : "✗"} ${r.changeId} [${r.action}/${r.reason}]${arch}${cards}`);
      if (r.archive && !r.archive.ok && r.archive.detail) console.log(`      ${String(r.archive.detail).split("\n").slice(-4).join("\n      ")}`);
      if (!r.ok && r.reason === "landed-sha-not-on-main") console.log(`      landed_sha=${r.landedSha} 不是 ${mainRef} 的祖先——不归档`);
    }
  }
  return failed === 0 ? 0 : 1;
}

const selfEntry = fileURLToPath(import.meta.url);
const isMain = process.argv[1] && path.resolve(process.argv[1]) === selfEntry;
if (isMain) {
  const code = await closeoutMain(process.argv.slice(2));
  if (code) process.exit(code);
}
