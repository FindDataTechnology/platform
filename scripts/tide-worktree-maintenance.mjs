#!/usr/bin/env node
// ── Tide managed-worktree maintenance (tide-worktree-ownership 1.2/1.3) ─────
//
// Reads ONLY the Tide registry (never scans the filesystem). Safe order:
//   report (default) → retire mark (--retire <path>) → apply (--apply)
// Apply reclaims only retire_requested entries whose token/marker/realpath/root/
// git-merged/no-live-process/no-ledger-ref/quiet-period gates ALL pass; archive
// must succeed before `git worktree remove --force`, branch ref is preserved,
// audit event written to <root>/events.jsonl.
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  assessManagedWorktree,
  defaultWorktreeRoot,
  markRetireRequested,
  readRegistryEntries,
  updateEntry,
  verifyOwnerMarker,
} from "./lib/tide-worktree-registry.mjs";

const DEFAULT_QUIET_MS = 5 * 60_000;

// 2026-12-21（磁盘 98%、107 棵 worktree、单棵 openspec 116MB）：托管 worktree
// 只增不减的老问题——没有任何一条规则会「因为长期没人用」而提出退役，于是
// 一年下来 100+ 棵常驻。这里补的正是这条规则，但它只负责**提出**退役：
// 真正的回收仍然要过 assessManagedWorktree 的全部门（已合入 main、无活
// 进程、台账无引用、静默期、归档成功）。所以按静默天数标记是安全的：
// 没合入的树会被闸门挡住，不会丢产物。
const DEFAULT_IDLE_DAYS = 7;

function lastActivityMs(wtPath) {
  let newest = 0;
  for (const rel of [".", ".git", ".git/index", "openspec"]) {
    try {
      newest = Math.max(newest, fs.statSync(path.join(wtPath, rel)).mtimeMs);
    } catch {
      /* missing is fine */
    }
  }
  return newest;
}

/** 静默够久、且没有任何活进程 cwd 落在里面的托管 worktree。 */
export function idleRetireCandidates({ root, now = Date.now(), idleDays = DEFAULT_IDLE_DAYS, entries = null } = {}) {
  const list = entries ?? readRegistryEntries({ root });
  const minAge = idleDays * 86_400_000;
  const cwds = liveCwdSet();
  if (cwds === null) return { ok: false, why: "live process cwd unreadable — fail-closed", candidates: [] };
  const candidates = [];
  const skipped = [];
  for (const entry of list) {
    if (entry.state === "removed") continue;
    if (entry.state === "retire_requested") continue;
    const wtPath = entry.path;
    if (!wtPath || !fs.existsSync(wtPath)) {
      skipped.push(`${entry.token}: path missing`);
      continue;
    }
    const real = realpathSafe(wtPath);
    const holders = [...cwds].filter((c) => c === real || c.startsWith(real + path.sep));
    if (holders.length) {
      skipped.push(`${entry.token}: held by live process (${path.basename(holders[0])})`);
      continue;
    }
    const idleMs = now - lastActivityMs(wtPath);
    if (idleMs < minAge) {
      skipped.push(`${entry.token}: active ${Math.floor(idleMs / 3600_000)}h ago`);
      continue;
    }
    candidates.push({ token: entry.token, path: wtPath, idleDays: Number((idleMs / 86_400_000).toFixed(1)) });
  }
  return { ok: true, candidates, skipped };
}

function parseArgs(argv = process.argv.slice(2)) {
  const opts = { root: defaultWorktreeRoot(), apply: false, json: false, retire: null, mergeSha: null, changeId: null, mergeTaskId: null, now: Date.now(), quietMs: null, retireIdleDays: null };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    const next = () => argv[++i];
    if (a === "--apply") opts.apply = true;
    else if (a === "--json") opts.json = true;
    else if (a === "--root") opts.root = path.resolve(next());
    else if (a === "--retire") {
      const v = argv[i + 1];
      if (v && !v.startsWith("--")) { opts.retire = v; i += 1; }
      else opts.retire = ".";
    } else if (a === "--path") opts.retire = next();
    else if (a === "--merge-sha") opts.mergeSha = next();
    else if (a === "--change-id") opts.changeId = next();
    else if (a === "--merge-task-id") opts.mergeTaskId = next();
    else if (a === "--now") opts.now = Number(next());
    else if (a === "--quiet-ms") opts.quietMs = Number(next());
    else if (a === "--retire-idle-days") {
      const v = Number(next());
      opts.retireIdleDays = Number.isFinite(v) && v > 0 ? v : DEFAULT_IDLE_DAYS;
    }
    else if (a === "--help" || a === "-h") opts.help = true;
    else throw new Error(`unknown argument: ${a}`);
  }
  if (!Number.isFinite(opts.now)) opts.now = Date.now();
  if (opts.quietMs === null || !Number.isFinite(opts.quietMs)) {
    const envQ = Number(process.env.TIDE_WORKTREE_RETIRE_QUIET_MS);
    opts.quietMs = Number.isFinite(envQ) && envQ >= 0 ? envQ : DEFAULT_QUIET_MS;
  }
  return opts;
}

function realpathSafe(p) {
  try { return fs.realpathSync(p); } catch { return path.resolve(String(p ?? "")); }
}

function gitOut(args, opts = {}) {
  return execFileSync("git", args, { encoding: "utf8", timeout: opts.timeout ?? 30_000, stdio: ["ignore", "pipe", "pipe"] }).trim();
}

function parseWorktreeList(porcelain) {
  const blocks = [];
  let cur = null;
  for (const line of String(porcelain ?? "").split("\n")) {
    if (line.startsWith("worktree ")) {
      if (cur) blocks.push(cur);
      cur = { path: line.slice("worktree ".length), locked: false, branch: null };
    } else if (cur && line.trim() === "locked") cur.locked = true;
    else if (cur && line.startsWith("branch ")) cur.branch = line.slice("branch ".length).replace(/^refs\/heads\//, "");
  }
  if (cur) blocks.push(cur);
  return blocks;
}

function isAncestor(gitDir, sha, ref) {
  try {
    execFileSync("git", ["--git-dir", gitDir, "merge-base", "--is-ancestor", sha, ref], { stdio: "ignore", timeout: 15_000 });
    return true;
  } catch { return false; }
}

function resolveMainRef(gitDir) {
  const candidates = [
    process.env.TIDE_WORKTREE_MAIN_REF,
    "refs/heads/main",
    "refs/remotes/origin/main",
    "refs/remotes/gitee/main",
    "refs/heads/master",
  ].filter(Boolean);
  for (const ref of candidates) {
    try {
      gitOut(["--git-dir", gitDir, "rev-parse", "--verify", "--quiet", `${ref}^{commit}`]);
      return ref;
    } catch { /* try next */ }
  }
  return null;
}

let _liveCwds = undefined;
function liveCwdSet() {
  if (_liveCwds !== undefined) return _liveCwds;
  try {
    const out = execFileSync("lsof", ["-d", "cwd", "-Fn"], { encoding: "utf8", timeout: 20_000, stdio: ["ignore", "pipe", "ignore"] });
    const set = new Set();
    for (const line of out.split("\n")) if (line.startsWith("n") && line.length > 1) set.add(line.slice(1));
    _liveCwds = set;
  } catch {
    _liveCwds = null; // fail-closed: unable to prove no live process
  }
  return _liveCwds;
}

async function probeLedger(entry) {
  const mode = String(process.env.TIDE_WORKTREE_LEDGER_MODE ?? "").trim().toLowerCase();
  if (mode === "skip" || mode === "off" || mode === "0") return { ok: true, activeTasks: [], claims: [], openWaves: [] };
  try {
    const wl = await import("../lib/wave-ledger.js");
    const conn = wl.getWaveDb();
    const ids = [entry.changeId ?? "", entry.path ?? "", entry.branch ?? ""];
    const activeTasks = conn.prepare(
      "SELECT task_id FROM task_ledger WHERE (change_id = ? OR repo = ? OR branch = ?) AND status NOT IN ('done','blocked','failed','cancelled')",
    ).all(...ids).map((r) => r.task_id);
    const claims = conn.prepare(
      "SELECT c.task_id AS task_id FROM task_claims c JOIN task_ledger t ON t.task_id = c.task_id WHERE c.status = 'active' AND (t.change_id = ? OR t.repo = ? OR t.branch = ?)",
    ).all(...ids).map((r) => r.task_id);
    const openWaves = conn.prepare(
      "SELECT DISTINCT t.wave_id AS wave_id FROM task_ledger t JOIN wave_ledger w ON w.wave_id = t.wave_id WHERE w.status = 'open' AND (t.change_id = ? OR t.repo = ? OR t.branch = ?)",
    ).all(...ids).map((r) => r.wave_id);
    return { ok: true, activeTasks, claims, openWaves };
  } catch (err) {
    return { ok: false, error: String(err?.message ?? err), activeTasks: [], claims: [], openWaves: [] };
  }
}

export async function collectFacts(entry, { root = defaultWorktreeRoot(), now = Date.now(), minQuietMs = DEFAULT_QUIET_MS } = {}) {
  const rootReal = realpathSafe(root);
  const pathReal = realpathSafe(entry.path);
  const underRoot = pathReal === rootReal || pathReal.startsWith(rootReal + path.sep);
  const pathMatches = pathReal === path.resolve(String(entry.path));
  const exists = fs.existsSync(entry.path) && (() => { try { return fs.statSync(entry.path).isDirectory(); } catch { return false; } })();
  const marker = verifyOwnerMarker({ worktreePath: entry.path, token: entry.token, expectedPath: entry.path });
  const facts = {
    underRoot,
    pathMatches,
    exists,
    marker,
    processes: [],
    activeTasks: [],
    claims: [],
    openWaves: [],
    quietMs: now - Date.parse(entry.retireRequestedAt || entry.updatedAt || entry.createdAt || 0),
    minQuietMs,
  };
  let gitOk = true;
  let locked = false;
  let listed = false;
  let merged = false;
  let tipMatches = false;
  try {
    const porcelain = gitOut(["--git-dir", entry.repoCommonDir, "worktree", "list", "--porcelain"]);
    const blocks = parseWorktreeList(porcelain);
    const block = blocks.find((b) => realpathSafe(b.path) === pathReal);
    listed = Boolean(block);
    locked = Boolean(block?.locked);
    if (block && entry.branch) {
      const tip = gitOut(["--git-dir", entry.repoCommonDir, "rev-parse", "--verify", `refs/heads/${entry.branch}^{commit}`]);
      const mainRef = resolveMainRef(entry.repoCommonDir);
      const mergedMain = mainRef ? isAncestor(entry.repoCommonDir, tip, mainRef) : false;
      const inMergeSha = entry.mergeSha ? isAncestor(entry.repoCommonDir, tip, entry.mergeSha) : false;
      merged = mergedMain && (entry.mergeSha ? inMergeSha : true);
      tipMatches = entry.mergeSha ? inMergeSha : merged;
    }
  } catch {
    gitOk = false;
  }
  facts.gitOk = gitOk;
  facts.locked = locked;
  facts.exists = exists && (gitOk ? listed : false);
  if (gitOk && entry.branch) {
    facts.merged = merged;
    facts.tipMatches = tipMatches;
  }
  const cwds = process.env.TIDE_WORKTREE_PROCESS_MODE === "skip" ? new Set() : liveCwdSet();
  if (process.env.TIDE_WORKTREE_PROCESS_MODE === "skip") facts.processCheckOk = true;
  else if (cwds === null) facts.processCheckOk = false;
  else {
    facts.processCheckOk = true;
    facts.processes = [...cwds].filter((c) => c === pathReal || c.startsWith(pathReal + path.sep));
  }
  const ledger = await probeLedger(entry);
  facts.ledgerOk = ledger.ok;
  facts.activeTasks = ledger.activeTasks ?? [];
  facts.claims = ledger.claims ?? [];
  facts.openWaves = ledger.openWaves ?? [];
  return facts;
}

function archiveWorktree(entry, { root, now = Date.now(), facts = null } = {}) {
  const archiveRoot = path.join(root, "archive");
  const stamp = new Date(now).toISOString().replace(/[:.]/g, "-");
  const dir = path.join(archiveRoot, `${entry.token}-${stamp}`);
  try {
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, "manifest.json"), JSON.stringify({ entry, archivedAt: new Date(now).toISOString(), facts: facts ? { blockers: facts.blockers ?? [], merged: facts.merged, tipMatches: facts.tipMatches } : null }, null, 2));
    const status = execFileSync("git", ["-C", entry.path, "status", "--porcelain", "--untracked-files=all"], { encoding: "utf8", timeout: 30_000 });
    fs.writeFileSync(path.join(dir, "status.txt"), status);
    const trackedDiff = execFileSync("git", ["-C", entry.path, "diff", "HEAD"], { encoding: "utf8", timeout: 30_000, maxBuffer: 64 * 1024 * 1024 });
    fs.writeFileSync(path.join(dir, "tracked.diff"), trackedDiff);
    const stagedDiff = execFileSync("git", ["-C", entry.path, "diff", "--cached"], { encoding: "utf8", timeout: 30_000, maxBuffer: 64 * 1024 * 1024 });
    fs.writeFileSync(path.join(dir, "staged.diff"), stagedDiff);
    // Untracked copies: names may contain spaces; -z gives NUL-separated entries.
    const raw = execFileSync("git", ["-C", entry.path, "status", "--porcelain", "--untracked-files=all", "-z"], { encoding: "utf8", timeout: 30_000, maxBuffer: 64 * 1024 * 1024 });
    const untrackedDir = path.join(dir, "untracked");
    fs.mkdirSync(untrackedDir, { recursive: true });
    for (const rec of raw.split("\0")) {
      if (!rec.startsWith("?? ")) continue;
      const rel = rec.slice(3);
      const src = path.join(entry.path, rel);
      const dst = path.join(untrackedDir, rel);
      let st;
      try { st = fs.lstatSync(src); } catch { continue; }
      fs.mkdirSync(path.dirname(dst), { recursive: true });
      if (st.isSymbolicLink()) fs.writeFileSync(`${dst}.symlink.txt`, fs.readlinkSync(src));
      else if (st.isFile()) fs.copyFileSync(src, dst);
    }
    // Verify archive is really on disk before the caller is allowed to delete.
    for (const req of ["manifest.json", "status.txt", "tracked.diff", "staged.diff"]) {
      if (!fs.existsSync(path.join(dir, req))) throw new Error(`archive missing ${req}`);
    }
    return { ok: true, archiveDir: dir };
  } catch (err) {
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* best effort */ }
    return { ok: false, error: String(err?.message ?? err), archiveDir: dir };
  }
}

function audit(root, event) {
  try {
    fs.mkdirSync(root, { recursive: true });
    fs.appendFileSync(path.join(root, "events.jsonl"), `${JSON.stringify(event)}\n`);
  } catch { /* audit best-effort */ }
}

export async function runMaintenance({ root = defaultWorktreeRoot(), apply = false, now = Date.now(), minQuietMs = DEFAULT_QUIET_MS } = {}) {
  const entries = readRegistryEntries({ root });
  const results = [];
  for (const entry of entries) {
    if (entry.state === "removed") {
      results.push({ token: entry.token, path: entry.path, state: entry.state, decision: "keep", blockers: ["already_removed"] });
      continue;
    }
    if (entry.state !== "retire_requested") {
      results.push({ token: entry.token, path: entry.path, state: entry.state, decision: "keep", blockers: ["not_retire_requested"] });
      continue;
    }
    const facts = await collectFacts(entry, { root, now, minQuietMs });
    let verdict = assessManagedWorktree(entry, facts);
    if (verdict.decision !== "reclaim") {
      results.push({ token: entry.token, path: entry.path, state: entry.state, decision: "keep", blockers: verdict.blockers });
      continue;
    }
    if (!apply) {
      results.push({ token: entry.token, path: entry.path, state: entry.state, decision: "reclaim", blockers: [], wouldRemove: true });
      continue;
    }
    const arch = archiveWorktree(entry, { root, now, facts });
    if (!arch.ok) {
      results.push({ token: entry.token, path: entry.path, state: entry.state, decision: "keep", blockers: ["archive_failed"], archiveError: arch.error });
      continue;
    }
    const afterArchive = assessManagedWorktree(entry, { ...facts, archiveOk: true });
    if (afterArchive.decision !== "reclaim") {
      results.push({ token: entry.token, path: entry.path, state: entry.state, decision: "keep", blockers: afterArchive.blockers, archiveDir: arch.archiveDir });
      continue;
    }
    try {
      execFileSync("git", ["--git-dir", entry.repoCommonDir, "worktree", "remove", "--force", entry.path], { stdio: ["ignore", "pipe", "pipe"], encoding: "utf8", timeout: 120_000 });
      try { execFileSync("git", ["--git-dir", entry.repoCommonDir, "worktree", "prune"], { stdio: "ignore", timeout: 30_000 }); } catch { /* best effort */ }
    } catch (err) {
      results.push({ token: entry.token, path: entry.path, state: entry.state, decision: "keep", blockers: ["remove_failed"], archiveDir: arch.archiveDir, removeError: String(err?.stderr || err?.message || err).slice(0, 400) });
      continue;
    }
    const removedAt = new Date(now).toISOString();
    const updated = updateEntry(entry.token, { state: "removed", removedAt, archiveDir: arch.archiveDir }, { root });
    audit(root, { type: "worktree_removed", token: entry.token, path: entry.path, branch: entry.branch, changeId: entry.changeId, mergeSha: entry.mergeSha, archiveDir: arch.archiveDir, at: removedAt });
    results.push({ token: entry.token, path: entry.path, state: "removed", decision: "reclaim", blockers: [], removed: true, archiveDir: arch.archiveDir, entry: updated });
  }
  return { root, apply, minQuietMs, now, entries: results };
}

async function main(argv = process.argv.slice(2)) {
  let opts;
  try { opts = parseArgs(argv); } catch (err) {
    console.error(`tide-worktree-maintenance: ${err?.message ?? err}`);
    return 2;
  }
  if (opts.help) {
    console.log("usage: tide-worktree-maintenance.mjs [--root DIR] [--apply] [--json] [--now MS] [--quiet-ms MS] [--retire-idle-days N]\n       tide-worktree-maintenance.mjs --retire <worktree-path> [--merge-sha SHA] [--change-id ID] [--merge-task-id ID] [--json] [--root DIR]");
    return 0;
  }
  if (opts.retire) {
    const res = markRetireRequested({
      path: path.resolve(opts.retire),
      mergeSha: opts.mergeSha,
      changeId: opts.changeId,
      mergeTaskId: opts.mergeTaskId,
      root: opts.root,
      now: opts.now,
    });
    if (opts.json) console.log(JSON.stringify(res, null, 2));
    else console.log(`tide-worktree-maintenance: retire ${res.noop ? `no-op (${res.reason})` : res.already ? "already requested" : "requested"} — ${path.resolve(opts.retire)}`);
    return 0;
  }
  let idle = null;
  if (opts.retireIdleDays) {
    idle = idleRetireCandidates({ root: opts.root, now: opts.now, idleDays: opts.retireIdleDays });
    if (!idle.ok) {
      console.error(`tide-worktree-maintenance: ${idle.why}`);
      return 2;
    }
    if (opts.apply) {
      for (const c of idle.candidates) {
        try {
          markRetireRequested({ path: c.path, root: opts.root, now: opts.now });
          audit(opts.root, { type: "worktree_retire_requested", reason: `idle ${c.idleDays}d`, token: c.token, path: c.path, at: new Date(opts.now).toISOString() });
        } catch (err) {
          console.error(`  ✗ retire ${c.token}: ${err?.message ?? err}`);
        }
      }
    }
  }
  const report = await runMaintenance({ ...opts, minQuietMs: opts.quietMs });
  if (opts.json) console.log(JSON.stringify(report, null, 2));
  else {
    console.log(`tide-worktree-maintenance: root=${opts.root} apply=${opts.apply} entries=${report.entries.length}`);
    if (idle) {
      console.log(`  idle≥${opts.retireIdleDays}d 候选 ${idle.candidates.length} 个${opts.apply ? "（已提出退役，仍需过闸门）" : "（只报告，未标记）"}`);
      for (const c of idle.candidates) console.log(`    retire? ${path.basename(c.path)} — 静默 ${c.idleDays}d`);
      for (const s of idle.skipped) console.log(`    skip: ${s}`);
    }
    for (const r of report.entries) {
      console.log(`  ${r.decision} ${path.basename(r.path)}${r.blockers.length ? ` [${r.blockers.join(",")}]` : ""}${r.removed ? " (removed)" : ""}${r.wouldRemove ? " (dry-run)" : ""}`);
    }
  }
  return 0;
}

const self = fileURLToPath(import.meta.url);
if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(self)) {
  main().then((code) => { process.exitCode = code ?? 0; }).catch((err) => { console.error(`tide-worktree-maintenance: ${err?.stack ?? err}`); process.exitCode = 1; });
}
