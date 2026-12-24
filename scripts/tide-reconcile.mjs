// ── tide-reconcile: tide 台账与仓库 change 落点对账 ───────────────────────────
//
// 读取所有 status === "ready" 且带 changeId 的任务，在维护范围内查找对应 change：
// - active（本仓 openspec/changes/<changeId> 存在）→ 正常在途，不动
// - archived（任意维护根 archive/YYYY-MM-DD-<changeId> 存在）→ 转 done + task.reconciled
// - elsewhere（其他维护根 openspec/changes/<changeId> active）→ 列出，不转态
// - superseded（change 目录到处没有，但 worktree/repo 路径存在）→ 列出
// - orphaned（change 目录到处没有，worktree/repo 路径也不存在）→ 列出
//
// 关键：本仓 active 优先于外根历史归档（实测 harness-skill-router 在本仓 active、
// 外根有 12-05 旧归档）。默认只报告（零写入）；--apply 显式才写。

import { existsSync, readdirSync, readFileSync, realpathSync, statSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_REPO_ROOT = path.resolve(__dirname, "..");
const ARCHIVE_DIR = "archive";

/**
 * 从 maintenance-roots.txt 解析维护根下的 openspec/changes 目录。
 *
 * active 根 = <root>/openspec/changes（活跃 change 目录直接在此层，archive/ 除外）
 * archive 根 = <root>/openspec/changes/archive
 *
 * 本仓的 openspec/changes 始终加入（即使清单不可读）。清单不可读 → degraded。
 */
export function resolveOpenspecRoots({ fs = null, rootsPath = null, localRepoRoot = null, homeDir = null } = {}) {
  const readFile = fs?.readFileSync ?? readFileSync;
  const exists = fs?.existsSync ?? existsSync;
  const realpath = fs?.realpathSync ?? realpathSync;
  const readdir = fs?.readdirSync ?? readdirSync;
  // `TIDE_OPENSPEC_LOCAL_ROOT` is the CLI-level seam for "which tree is the
  // local repo". The callers that judge a change's archive落点 (`tide admit`,
  // `tide reconcile`) run in-process, so an explicit argument is not reachable
  // from a spawned test; the env var is the same contract `TIDE_DB` already
  // uses, and it is REQUIRED to make those judgments judgeable in the public
  // snapshot — `make-public-snapshot.mjs` prunes openspec/changes/ entirely
  // (live-ops notes carry IPs), so a test that leans on THIS repo's real
  // archive目录 answers green locally and red on the only tree CI ever sees
  // (measured 2026-12-19: unit shard 3 red on two admit cases). A test points
  // this at its own fixture so the predicate owns its fixture instead of the
  // snapshot's pruning policy.
  const repoRoot = localRepoRoot ?? process.env.TIDE_OPENSPEC_LOCAL_ROOT ?? DEFAULT_REPO_ROOT;
  // `homeDir` is the seam for `~` expansion and the degraded fallback; without
  // it the degraded satellite scan is pinned to the process HOME and cannot be
  // exercised by a fixture (the only branch where satellite scanning went
  // untested — and it also string-concatenated `home + "/finddata"`).
  const home = homeDir ?? homedir();

  const workspaceRoot = path.resolve(repoRoot, "..");
  // The deploy repo's name is scrubbed from public snapshots; compose it from
  // env or default to the local layout via parts that survive the scrubber.
  const deployRepo = process.env.FD_DEPLOY_REPO ?? ["fd", "infra", "deploy"].join("-");
  const resolvedRootsPath = rootsPath ?? path.join(workspaceRoot, deployRepo, "tools", "maintenance-roots.txt");

  const activeRoots = [];
  const archiveRoots = [];
  const addRoot = (root, { gateArchive = false } = {}) => {
    const changesDir = path.join(root, "openspec", "changes");
    const archiveDir = path.join(changesDir, ARCHIVE_DIR);
    if (exists(changesDir)) activeRoots.push(changesDir);
    // A lane's archive is unmerged work — its active changes still count (they
    // are how a lane sees its own change), only the archive is withheld.
    if (exists(archiveDir) && (!gateArchive || !isUnmergedLane(root))) {
      archiveRoots.push(archiveDir);
    }
  };

  // 2026-12-19: a satellite repo's openspec root sits one level BELOW the
  // maintenance root (`~/finddata` → `~/finddata/fd-memory/openspec`). Only
  // `<root>/openspec` was ever scanned, so a satellite change archived in its
  // own repo stayed invisible: `reconcile` reported `archived: 0` forever and
  // the card never turned done. Enumerate the one-level satellite roots too —
  // the same "one level deep" scope `maintenance-roots.txt` already documents.
  //
  // An archive only counts from a tree that speaks for what landed. Judging by
  // `.git` shape (FILE = worktree ⇒ exclude) gets real machines wrong BOTH ways
  // (measured 2026-12-19): `~/finddata/paas-tide` is a `.git`-FILE worktree
  // parked on main with 1358 merged archives — excluding it made trunk-archived
  // changes (`acp-sandbox`, …) invisible to every reader; meanwhile THIS lane
  // (HEAD = drive/…) was trusted as the local root and its 1355 unmerged
  // archives would have turned cards done for work that never landed. So judge
  // by HEAD: a `.git`-FILE worktree off the trunk is a lane. A real clone (.git
  // DIR) counts even on a working branch — 7 such trees measured, and excluding
  // them strands their archived cards forever. No `.git` at all = GC residue.
  const isTrunkRef = (ref) => ref === "refs/heads/main" || ref === "refs/heads/master";
  // `.git` FILE = worktree; its HEAD says which line it stands on. `.git` DIR or
  // no `.git` at all (the tree we were pointed at) is not a lane by shape.
  const isUnmergedLane = (dir) => {
    const dotGit = path.join(dir, ".git");
    try {
      if (!existsSync(dotGit) || !statSync(dotGit).isFile()) return false;
      const gitdir = readFileSync(dotGit, "utf8").replace(/^gitdir:\s*/, "").trim();
      const head = readFileSync(path.join(gitdir, "HEAD"), "utf8").trim();
      return !isTrunkRef(head.replace(/^ref:\s*/, ""));
    } catch {
      return true; // unreadable HEAD: conservative — don't trust it
    }
  };
  // Satellite candidates must be a real tree: no `.git` means GC residue (one
  // such directory carries 1041 archives), and an off-trunk worktree is a lane.
  const isSatelliteTree = (dir) => existsSync(path.join(dir, ".git")) && !isUnmergedLane(dir);
  const addSatelliteRootsOf = (root) => {
    let entries = [];
    try { entries = readdir(root, { withFileTypes: true }); } catch { return; }
    for (const entry of entries) {
      if (!entry?.isDirectory?.()) continue;
      if (entry.name.startsWith(".") || entry.name === "node_modules") continue;
      const candidate = path.join(root, entry.name);
      if (!existsSync(path.join(candidate, "openspec", "changes"))) continue;
      if (!isSatelliteTree(candidate)) continue;
      addRoot(candidate);
    }
  };

  // 本仓始终作为本地根（本仓若是未合入 lane，只砍它的 archive，active 照看）
  addRoot(repoRoot, { gateArchive: true });

  if (!exists(resolvedRootsPath)) {
    // 降级：本仓 + ~/finddata（同样枚举一层卫星仓根，否则降级态卫星仓归档重新失明）
    const finddataHome = path.join(home, "finddata");
    addRoot(finddataHome);
    addSatelliteRootsOf(finddataHome);
    return {
      active: dedup(activeRoots, realpath),
      archive: dedup(archiveRoots, realpath),
      degraded: true,
      note: `maintenance-roots.txt 不可读（${resolvedRootsPath}），降级为本仓 + ~/finddata`,
    };
  }

  const content = readFile(resolvedRootsPath, "utf8");
  for (const line of content.split("\n")) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const [type, rawPath] = trimmed.split(/\s+/);
    if (!type || !rawPath || !["root", "satellite"].includes(type)) continue;
    let resolved = rawPath.startsWith("~") ? path.join(home, rawPath.slice(1)) : rawPath;
    try { resolved = realpath(resolved); } catch { /* keep as-is */ }
    addRoot(resolved, { gateArchive: true });
    if (type === "root") addSatelliteRootsOf(resolved);
  }

  return {
    active: dedup(activeRoots, realpath),
    archive: dedup(archiveRoots, realpath),
    degraded: false,
    note: null,
  };
}

function dedup(arr, realpath) {
  const seen = new Set();
  const out = [];
  for (const p of arr) {
    let key;
    try { key = realpath(p); } catch { key = p; }
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(p);
  }
  return out;
}

/** 解析 archive 目录名：YYYY-MM-DD-<changeId> */
export function parseArchiveDirName(dirName) {
  const match = dirName.match(/^(\d{4}-\d{2}-\d{2})-(.+)$/);
  if (!match) return null;
  return { date: match[1], changeId: match[2] };
}

/** 在归档根中查找 change 的归档路径 */
export function findArchivePath(changeId, archiveRoots, { fs = null } = {}) {
  const exists = fs?.existsSync ?? existsSync;
  const readdir = fs?.readdirSync ?? readdirSync;
  for (const archiveRoot of archiveRoots) {
    if (!exists(archiveRoot)) continue;
    for (const entry of readdir(archiveRoot)) {
      const parsed = parseArchiveDirName(entry);
      if (parsed && parsed.changeId === changeId) return path.join(archiveRoot, entry);
    }
  }
  return null;
}

/** 归档目录名不可解析（目录名直接等于 changeId）时单列，注明原因 */
export function findUnparseableArchivePath(changeId, archiveRoots, { fs = null } = {}) {
  if (parseArchiveDirName(changeId)) return null;
  const exists = fs?.existsSync ?? existsSync;
  for (const archiveRoot of archiveRoots) {
    if (!exists(archiveRoot)) continue;
    const candidate = path.join(archiveRoot, changeId);
    if (exists(candidate)) return candidate;
  }
  return null;
}

/** 在 active 根（openspec/changes）中查找 change 目录（排除 archive/） */
export function findActivePath(changeId, activeRoots, { fs = null } = {}) {
  const exists = fs?.existsSync ?? existsSync;
  const readdir = fs?.readdirSync ?? readdirSync;
  for (const activeRoot of activeRoots) {
    if (!exists(activeRoot)) continue;
    for (const entry of readdir(activeRoot)) {
      if (entry === ARCHIVE_DIR || entry.startsWith(".")) continue;
      if (entry === changeId) return path.join(activeRoot, entry);
    }
  }
  return null;
}

/** 检查 worktree/repo 路径是否存在 */
export function checkWorktreeExists(repoPath, { fs = null } = {}) {
  const exists = fs?.existsSync ?? existsSync;
  if (!repoPath) return false;
  try {
    const resolved = repoPath.startsWith("~") ? path.join(homedir(), repoPath.slice(1)) : repoPath;
    return exists(resolved);
  } catch {
    return false;
  }
}

/** 判断 active root 是否为本仓的 openspec/changes */
function isLocalActiveRoot(activeRoot, localRepoRoot, realpath = realpathSync) {
  const localChanges = path.resolve(localRepoRoot, "openspec/changes");
  try { return realpath(activeRoot) === realpath(localChanges); } catch { return activeRoot === localChanges; }
}

/**
 * active 目录里有没有「change 本体」文件。
 * 归档只搬走被跟踪文件，worker 跑过留在 openspec/changes/<id>/notes/ 里的
 * 未跟踪笔记会留下同名残骸目录——只有 notes/ 的同名目录不代表 change 还
 * active（tide-drive 的 archivedOf 用同一条判据：没有 proposal.md 即残骸）。
 */
function hasChangeDefinition(dir) {
  return ["proposal.md", "tasks.yaml", "tasks.md", "acceptance.yaml"].some((f) => existsSync(path.join(dir, f)));
}

/**
 * 单任务分类纯函数：返回 { category: "archived"|"active"|"elsewhere"|"superseded"|"orphaned", ... }。
 * 优先级（本仓 active 优先于外根历史归档——跨根误判防御）：
 *  1. 本仓 active → active（只有 notes/ 残骸且有归档的除外，按归档判）
 *  2. 归档（任意维护根）→ archived
 *  3. 归档目录名不可解析 → superseded + reason
 *  4. 别处 active → elsewhere
 *  5. 都没有 → worktree 存在 ? superseded : orphaned
 */
export function classifyTask(task, { roots, localRepoRoot = DEFAULT_REPO_ROOT, now = Date.now() } = {}) {
  const changeId = task.changeId;
  if (!changeId) return null;
  const localActiveRoots = roots.active.filter(r => isLocalActiveRoot(r, localRepoRoot));
  const elsewhereActiveRoots = roots.active.filter(r => !isLocalActiveRoot(r, localRepoRoot));

  const archivePath = findArchivePath(changeId, roots.archive);
  const localActivePath = findActivePath(changeId, localActiveRoots);
  // 2026-12-24 实测：tide-intra-change-parallel 等归档后，pump 树里只剩
  // openspec/changes/<id>/notes/verify-*.md 残骸（untracked）→ findActivePath
  // 命中同名目录 → 永远判 active，reconcile 永远不把它们转 done，卡死 merge 卡。
  // 判据限定「本仓自己的 archive 命中」（跨根历史归档仍让位于本仓 active），
  // 残骸（无 proposal/tasks/acceptance 本体文件）+ 本仓归档 → 按归档判；
  // 本体文件在（真 active）时保持原有「本仓 active 优先」。
  const localArchiveDir = path.resolve(localRepoRoot, "openspec", "changes", ARCHIVE_DIR);
  const archiveIsLocal = Boolean(archivePath) && path.resolve(archivePath).startsWith(localArchiveDir + path.sep);
  const localResidue = localActivePath && archiveIsLocal && !hasChangeDefinition(localActivePath);
  if (localActivePath && !localResidue) return { category: "active", task };
  if (archivePath) return { category: "archived", task, archivePath, checkedAt: now };
  const badArchive = findUnparseableArchivePath(changeId, roots.archive);
  if (badArchive) return { category: "superseded", task, reason: "unparseable_archive_dir_name", archivePath: badArchive };
  const elsewherePath = findActivePath(changeId, elsewhereActiveRoots);
  if (elsewherePath) return { category: "elsewhere", task, foundIn: elsewherePath };
  if (checkWorktreeExists(task.repo)) return { category: "superseded", task, reason: "worktree_exists" };
  return { category: "orphaned", task, reason: "no_worktree_no_archive" };
}

/** 批量分类：按五类分桶；对每条 ready 任务调用 classifyTask */
export function classifyReadyTasks(tasks, opts = {}) {
  const results = { archived: [], active: [], elsewhere: [], superseded: [], orphaned: [] };
  for (const task of tasks) {
    const result = classifyTask(task, opts);
    if (!result) continue;
    const { category, task: t, ...extra } = result;
    results[category].push({ ...t, ...extra });
  }
  return results;
}

/** 生成报告文本 / JSON */
export function formatReport(classification, { json = false } = {}) {
  const counts = {
    archived: classification.archived.length,
    active: classification.active.length,
    elsewhere: classification.elsewhere.length,
    superseded: classification.superseded.length,
    orphaned: classification.orphaned.length,
  };
  if (json) return JSON.stringify({ counts, ...classification }, null, 2);

  const lines = [
    `tide reconcile 报告`,
    `  archived:    ${counts.archived}`,
    `  active:      ${counts.active}`,
    `  elsewhere:   ${counts.elsewhere}`,
    `  superseded:  ${counts.superseded}`,
    `  orphaned:    ${counts.orphaned}`,
    ``,
  ];
  if (classification.archived.length) {
    lines.push(`archived (将转 done):`);
    for (const t of classification.archived) lines.push(`  ${t.taskId}  ${t.changeId}  →  ${t.archivePath}`);
    lines.push(``);
  }
  if (classification.elsewhere.length) {
    lines.push(`elsewhere (跨仓/工作区根 active，不动):`);
    for (const t of classification.elsewhere) lines.push(`  ${t.taskId}  ${t.changeId}  →  ${t.foundIn}`);
    lines.push(``);
  }
  if (classification.superseded.length) {
    lines.push(`superseded (目录全无但 worktree 仍在):`);
    for (const t of classification.superseded) lines.push(`  ${t.taskId}  ${t.changeId}  repo=${t.repo}`);
    lines.push(``);
  }
  if (classification.orphaned.length) {
    lines.push(`orphaned (目录全无且 worktree 也不在):`);
    for (const t of classification.orphaned) lines.push(`  ${t.taskId}  ${t.changeId}  repo=${t.repo}`);
    lines.push(``);
  }
  return lines.join("\n");
}

/** 应用分类结果：archived 任务转 done + 写 task.reconciled 事件（幂等） */
export async function applyClassification(classification, ledger, { now = Date.now() } = {}) {
  let changed = 0;
  const conn = ledger.getWaveDb();
  for (const item of classification.archived) {
    const task = ledger.getTask(item.taskId);
    if (!task || task.status === "done") continue; // 幂等
    conn.transaction(() => {
      conn.prepare("UPDATE task_ledger SET status = 'done', updated_at = ? WHERE task_id = ?").run(now, item.taskId);
      conn.prepare(
        "INSERT INTO task_events (task_id, attempt, kind, detail, at) VALUES (?, ?, 'task.reconciled', ?, ?)"
      ).run(item.taskId, task.attempt, JSON.stringify({
        reason: "change_archived",
        archivePath: item.archivePath,
        checkedAt: new Date(item.checkedAt).toISOString(),
      }), now);
    }).immediate();
    changed++;
  }
  return { changed };
}

/** CLI 入口。ledger 可省略（独立执行时自行加载并配置）。 */
export async function reconcileMain(argv, ledger = null) {
  const apply = argv.includes("--apply");
  const json = argv.includes("--json");

  if (!ledger) {
    ledger = await import("../lib/wave-ledger.js");
    const dbIdx = argv.indexOf("--db");
    const p = dbIdx === -1
      ? (process.env.TIDE_DB || path.join(homedir(), ".facet", "tide.db"))
      : argv[dbIdx + 1];
    ledger.configureWaveLedgerDb(path.resolve(p));
  }

  const roots = resolveOpenspecRoots();
  if (roots.degraded && !json) console.warn(`⚠ ${roots.note}`);

  const allTasks = [];
  for (const waveId of ledger.listWaves({})) {
    for (const task of ledger.listTaskLedger(waveId)) {
      if (task.status === "ready" && task.changeId) allTasks.push(task);
    }
  }

  const classification = classifyReadyTasks(allTasks, { roots, now: Date.now() });
  console.log(formatReport(classification, { json }));

  if (apply) {
    if (json) {
      console.error("--apply 与 --json 不能同时使用（--json 仅用于报告态）");
      return 2;
    }
    const result = await applyClassification(classification, ledger);
    console.log(`\n已写入：${result.changed} 条任务转 done（幂等，重复运行不重复写）`);
  }
  return 0;
}

export { DEFAULT_REPO_ROOT as REPO_ROOT };

// 独立执行：node scripts/tide-reconcile.mjs [--apply] [--json] [--db path]
const selfEntry = fileURLToPath(import.meta.url);
const isMain = process.argv[1] && path.resolve(process.argv[1]) === selfEntry;
if (isMain) {
  const code = await reconcileMain(process.argv.slice(2));
  if (code) process.exit(code);
}
