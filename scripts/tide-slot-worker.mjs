#!/usr/bin/env node
// ── 槽位 worker：领取制（pull）的常驻执行面（2026-12-16, tide-dispatch-resilience）──
//
// 用户原话：「派发的时候结合槽位进行操作……槽位相当于是领取任务，而不是等任务
// 派发到槽位」。本进程就是一个槽位：循环「读计划 → 原子领取 → 跑一条 lane →
// 回来领下一条」，直到计划空（空等下一拍）或 live 到顶。
//
// 与推制的关系：TIDE_PULL_MODE=1 时 drive 只发布计划、不再 spawnLane；本进程
// 由 launcher 起 N 份（N = 槽位数）。TIDE_PULL_MODE 关（缺省）→ drive 行为与
// 现在逐字节一致，本文件不参与。
//
// 原子性：领取 = 对 `claims` 目录建独占文件（O_EXCL）。槽位崩溃留下的 claim 由
// 下一个槽位按 mtime TTL 回收（与 plan TTL 同量级），不依赖锁服务。
import { readFileSync, writeFileSync, mkdirSync, openSync, closeSync, unlinkSync, statSync, readdirSync, renameSync, existsSync } from "node:fs";
import { execFileSync, spawn } from "node:child_process";
import os from "node:os";
import { createHash } from "node:crypto";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { claimableEntry, planKey } from "./lib/pull-plan.mjs";
// 工作tree 规则只此一份（drive 导出的纯函数）；tide-drive 有 isMain 守卫，import 无副作用。
import { laneSlug, laneWorktreeFor } from "./tide-drive.mjs";
// tide-worktree-ownership 1.1: 新增/坏树重建的槽位树统一登记，历史树只读复用。
import { defaultWorktreeRoot, ensureManagedWorktree, findEntryByPath, updateEntry } from "./lib/tide-worktree-registry.mjs";
import { primaryHarness, DEFAULT_LADDER, pickHarnessForWindow } from "../lib/harness-ladder.js";
import { canonicalHarnessName } from "../lib/harness-alias.js";
import { harnessCredsMap, harnessAvailable } from "../lib/harness-availability.js";
import {
  defaultHarnessCooldownFile,
  harnessCooldownLeftMs,
  refreshDoubaoCDPHealth,
} from "./lib/harness-health.mjs";
import { isPgBackend, syncSqlLines } from "../lib/tide-sync-db.js";
const laneWorktreeHelpers = { laneSlug, laneWorktreeFor };

// multi-harness（2026-12-19）：lane 缺省 harness 从配置 priority 派生（阶梯主力），
// 不写死 doubao。FACET_HARNESS 显式覆盖仍最高。读不到配置 → 默认阶梯主力。
function defaultHarness(env = process.env) {
  try {
    const cfgPath = env.FACET_HARNESS_CONFIG || path.join(env.FACET_HOME || os.homedir(), ".facet", "harness.json");
    const cfg = JSON.parse(readFileSync(cfgPath, "utf8"));
    if (Array.isArray(cfg?.priority) && cfg.priority.length) {
      const priority = cfg.priority.map((n) => canonicalHarnessName(String(n ?? "").trim())).filter(Boolean);
      return primaryHarness({ priority }) || "doubao-cdp";
    }
  } catch { /* no config → default ladder */ }
  return primaryHarness(DEFAULT_LADDER) || "doubao-cdp";
}

/**
 * 每条 lane 现算 harness（tide-slot-hour-window-fallback）：主力小时窗满时
 * 沿 priority 换到有余量、有凭据的 harness，不再抱着满窗主力让槽位空转。
 * 与 push 轮级共用 pickHarnessForWindow；FACET_HARNESS 显式覆盖最高；
 * 配置/台账读不到 → 回退 defaultHarness()。
 */
export async function harnessForSpawn({
  env = process.env,
  sqlQuery = null,
  now = Date.now,
  creds = null,
  probeCdp = false,
  skipCooled = false,
  cooldownFile = null,
} = {}) {
  const explicit = env.FACET_HARNESS;
  if (typeof explicit === "string" && explicit.trim()) return explicit.trim();
  let cfg;
  try {
    const cfgPath = env.FACET_HARNESS_CONFIG || path.join(env.FACET_HOME || os.homedir(), ".facet", "harness.json");
    cfg = JSON.parse(readFileSync(cfgPath, "utf8"));
  } catch { return defaultHarness(env); }
  const rawPriority = Array.isArray(cfg?.priority) ? cfg.priority : [];
  const priority = [...new Set(rawPriority.map((n) => canonicalHarnessName(String(n ?? "").trim())).filter(Boolean))];
  if (!priority.length) return defaultHarness(env);
  // 2026-12-23 巡检：领卡前健康/冷却过滤（仅主循环 opt-in；测试默认不探测）。
  // CDP 不可达时写 2min 健康冷却，全部 harness 冷却/无凭据则返回 null，
  // worker 等下一拍，不领卡、不让 18 槽反复空跑。
  let effectivePriority = priority;
  if (probeCdp || skipCooled) {
    const file = cooldownFile || env.TIDE_HARNESS_COOLDOWN_FILE || defaultHarnessCooldownFile(env);
    if (probeCdp) await refreshDoubaoCDPHealth({ file, force: true, now: now() });
    const nowMs = now();
    effectivePriority = priority.filter((h) => harnessCooldownLeftMs(h, { file, now: nowMs }) === 0 && harnessAvailable(h, { env }));
    if (effectivePriority.length === 0) return skipCooled ? null : (priority[0] ?? defaultHarness(env));
  }
  const primary = primaryHarness({ priority: effectivePriority }) || defaultHarness(env);
  const perHourFor = {};
  for (const [k, v] of Object.entries(cfg?.limits?.perHarnessPerHour ?? {})) {
    perHourFor[canonicalHarnessName(k)] = v;
  }
  const openedInWindow = {};
  try {
    const query = sqlQuery ?? ((q) => (isPgBackend(env) ? (syncSqlLines(q) ?? []) : sqlLines(q)));
    for (const line of query(
      `SELECT agent, COUNT(*) FROM session_budget WHERE opened_at > ${now() - 3600000} GROUP BY agent`,
    ) ?? []) {
      const [rawAgent, n] = String(line).split("|");
      if (!rawAgent) continue;
      const agent = canonicalHarnessName(rawAgent);
      openedInWindow[agent] = (openedInWindow[agent] || 0) + (Number(n) || 0);
    }
  } catch { return primary; }
  const credsMap = creds && typeof creds === "object" ? creds : harnessCredsMap(priority, { env });
  return pickHarnessForWindow({
    primary,
    priority: effectivePriority,
    perHourFor,
    openedInWindow,
    creds: credsMap,
  });
}

const REPO = process.env.TIDE_DRIVE_REPO || process.cwd();
// 代码根（release）与落仓（REPO）分离：外层 wrapper 注入 TIDE_CODE_ROOT，缺省退回旧行为。
const CODE_ROOT = process.env.TIDE_CODE_ROOT || REPO;
const PLAN = process.env.TIDE_PULL_PLAN || path.join(os.homedir(), ".facet", "dispatch", "pull-plan.json");
const CLAIMS = path.join(path.dirname(PLAN), "pull-claims");
const DB = process.env.TIDE_DB || path.join(os.homedir(), ".facet", "tide.db");
const SLOT_ID = process.env.TIDE_SLOT_ID || `slot-${process.pid}`;
const MAX_LIVE = Number(process.env.TIDE_SESSION_MAX_LIVE || 24);
// 15s（原 5s）：每个槽位每拍都要开一次库读台账，18 槽 × 12 次/分 = 216 次/分
// 的纯空转轮询，在 8GB 机上换不来更快的派发（派发延迟由 CLAIM_TTL 与
// supervisor 10s 拍决定，不靠 5s 轮询）。空槽时改为指数退避到 60s。
const POLL_MS = Number(process.env.TIDE_PULL_POLL_MS || 15000);
const CLAIM_TTL_MS = Number(process.env.TIDE_PULL_CLAIM_TTL_MS || 600_000);

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const sql = (q) => {
  // PG 优先（2026-12-19 直连面迁移）：liveCount 读的是当期台账，不是冻结的 SQLite。
  if (isPgBackend()) { try { return (syncSqlLines(q)[0] ?? "").trim(); } catch { return ""; } }
  try { return execFileSync("sqlite3", ["-cmd", ".timeout 5000", DB, q], { encoding: "utf8", timeout: 20_000 }).trim(); } catch { return ""; }
};
const liveCount = () => Number(sql("SELECT COUNT(*) FROM session_budget WHERE closed_at IS NULL") || 0);

// ── Pool control reader (openspec: tide-pool-control-has-reader 1.1) ────────
// 二次核对：drive 已过滤 paused/drained，但计划文件在暂停（30min TTL）之前
// 发布时仍会列着它——领卡前现查表，命中就整条跳过（slot worker 不领）。
export function poolControlFromRows(pausedRows = [], drainedRows = []) {
  const ids = (rows) => new Set((Array.isArray(rows) ? rows : [])
    .map((r) => String(r ?? "").split("|")[0].trim())
    .filter(Boolean));
  return { pausedChanges: ids(pausedRows), drainedChanges: ids(drainedRows) };
}

/** 纯函数：在未领取/未在跑的条目里挑第一条，且该 change 不在 paused/drained 表里。 */
export function pickClaimable(entries = [], { isClaimed = () => false, isInFlight = () => false, poolControl = null } = {}) {
  const paused = poolControl?.pausedChanges ?? new Set();
  const drained = poolControl?.drainedChanges ?? new Set();
  const eligible = (Array.isArray(entries) ? entries : [])
    .filter((e) => e && e.changeId && !paused.has(e.changeId) && !drained.has(e.changeId));
  return claimableEntry(eligible, { isClaimed, isInFlight });
}

/** 读全部行（sqlite CLI 与 PG 同形："|"-joined 行）。表不存在/库不可读 → 空（fail-open）。 */
function sqlLines(q) {
  if (isPgBackend()) { try { return syncSqlLines(q); } catch { return []; } }
  try {
    const out = execFileSync("sqlite3", ["-cmd", ".timeout 5000", DB, q], { encoding: "utf8", timeout: 20_000 }).trim();
    return out ? out.split("\n") : [];
  } catch { return []; }
}

function poolControlNow() {
  return poolControlFromRows(
    sqlLines("SELECT change_id FROM pool_paused_changes"),
    sqlLines("SELECT change_id FROM pool_drained_changes"),
  );
}

function readPlan() {
  try { return JSON.parse(readFileSync(PLAN, "utf8")).entries ?? []; } catch { return []; }
}

function claimedKeys() {
  mkdirSync(CLAIMS, { recursive: true });
  const now = Date.now();
  const out = new Set();
  for (const f of readdirSync(CLAIMS)) {
    const p = path.join(CLAIMS, f);
    try {
      if (now - statSync(p).mtimeMs > CLAIM_TTL_MS) { unlinkSync(p); continue; } // 槽位崩溃回收
      out.add(decodeURIComponent(f));
    } catch { /* raced */ }
  }
  return out;
}

function tryClaim(key) {
  mkdirSync(CLAIMS, { recursive: true });
  const file = path.join(CLAIMS, encodeURIComponent(key));
  try {
    const fd = openSync(file, "wx"); // O_EXCL：两个槽位只有一个拿得到
    writeFileSync(fd, JSON.stringify({ slot: SLOT_ID, at: Date.now(), pid: process.pid }));
    closeSync(fd);
    return true;
  } catch { return false; }
}

export function renewClaimFile(file, slotId, pid, now = Date.now()) {
  // 心跳只续自己的认领：先确认文件里的 pid 还是自己，避免误覆盖别人刚领到的同 key。
  let cur = null;
  try { cur = JSON.parse(readFileSync(file, "utf8")); } catch { cur = null; }
  if (cur && Number(cur.pid) && Number(cur.pid) !== Number(pid)) return false;
  if (!cur) {
    try {
      const fd = openSync(file, "wx");
      try { writeFileSync(fd, JSON.stringify({ slot: slotId, at: now, pid })); } finally { closeSync(fd); }
      return true;
    } catch (e) {
      if (e?.code !== "EEXIST") return false;
      try { cur = JSON.parse(readFileSync(file, "utf8")); } catch { return false; }
      if (Number(cur.pid) && Number(cur.pid) !== Number(pid)) return false;
    }
  }
  try { writeFileSync(file, JSON.stringify({ slot: slotId, at: now, pid })); return true; } catch { return false; }
}

export function claimHeartbeatMs(claimTtlMs) {
  return Math.max(1000, Math.min(60_000, Math.floor(Number(claimTtlMs) / 3) || 60_000));
}

function release(key) {
  const file = path.join(CLAIMS, encodeURIComponent(key));
  try {
    const cur = JSON.parse(readFileSync(file, "utf8"));
    if (Number(cur.pid) && Number(cur.pid) !== process.pid) return; // 已经不是自己的认领
  } catch { /* file gone or unreadable → unlink best-effort */ }
  try { unlinkSync(file); } catch { /* already gone */ }
}

// 快速失败冷却（2026-12-18 01:45 实证）：坏工作树会让 lane 在 0 秒退出，
// 下一拍立即重领同一张卡——槽位 15s 一轮空烧，ready 卡永远排不进来
// （budget-ledger-desync 连烧 40+ 分钟）。同一 key 在 COOLDOWN 内失败过就
// 跳过并让出槽位；冷却后重试一次，仍未变好就等下一次。
//
// 2026-12-23 巡检：原冷却 Map 是每个 worker 进程私有的：18 个槽位各自把同一
// key 跑成 2-12s 快速退出后，各自冷却 10min，随后 18 槽一起空闲/在 16 条
// no-op 计划里轮转。改为 ~/.facet/dispatch/slot-cooldowns 共享 marker 文件，
// 一个槽位判定快速退出后所有槽位都跳过，等 TTL 到期再试（写入用 rename 原子替换）。
const FAIL_COOLDOWN_MS = Number(process.env.TIDE_SLOT_FAIL_COOLDOWN_MS || 600_000);
const COOLDOWN_DIR = path.join(path.dirname(PLAN), "slot-cooldowns");

export function slotCooldownFile(key, dir = COOLDOWN_DIR) {
  return path.join(dir, encodeURIComponent(String(key ?? "")));
}

export function isSlotCooling(key, { now = Date.now(), dir = COOLDOWN_DIR } = {}) {
  const file = slotCooldownFile(key, dir);
  try {
    const entry = JSON.parse(readFileSync(file, "utf8"));
    if (Number(entry?.until ?? 0) > now) return true;
    try { unlinkSync(file); } catch { /* raced */ }
  } catch { /* missing or unreadable marker = not cooling */ }
  return false;
}

export function markSlotCooldown(key, { now = Date.now(), ms = FAIL_COOLDOWN_MS, slot = SLOT_ID, dir = COOLDOWN_DIR } = {}) {
  try {
    mkdirSync(dir, { recursive: true });
    const file = slotCooldownFile(key, dir);
    const tmp = `${file}.tmp-${process.pid}-${now.toString(36)}`;
    writeFileSync(tmp, JSON.stringify({ until: now + Math.max(0, Number(ms) || 0), at: now, ms, slot }));
    renameSync(tmp, file);
    return true;
  } catch {
    return false;
  }
}

export function clearSlotCooldown(key, { dir = COOLDOWN_DIR } = {}) {
  try { unlinkSync(slotCooldownFile(key, dir)); return true; } catch { return false; }
}


/** branch → worktree path, from git (same lookup drive uses; see its 2026-12-16 note). */
function branchPathOf() {
  const map = new Map();
  try {
    const porcelain = execFileSync("git", ["-C", REPO, "worktree", "list", "--porcelain"], { encoding: "utf8", timeout: 15_000 });
    let wt = null;
    for (const line of porcelain.split("\n")) {
      if (line.startsWith("worktree ")) wt = line.slice("worktree ".length);
      else if (line.startsWith("branch ") && wt) {
        const br = line.slice("branch ".length).replace(/^refs\/heads\//, "");
        if (br.startsWith("drive/") && !map.has(br)) map.set(br, wt);
      }
    }
  } catch { /* fall back to name-derived paths */ }
  return map;
}

/** 坏树被隔离后，旧登记项转 quarantined（不再具备 active 所有权；如为未登记历史树则 no-op）。 */
function markQuarantined(wt, qdir) {
  try {
    const root = defaultWorktreeRoot();
    const e = findEntryByPath(wt, { root });
    if (e && e.state !== "removed") updateEntry(e.token, { state: "quarantined", quarantinedTo: qdir, updatedAt: new Date().toISOString() }, { root });
  } catch { /* 登记失败不阻塞重建；旧条目最多留在 active，维护不会回收非 retire_requested */ }
}

/** 跑一条 lane 到退出。返回耗时（ms）。 */
async function runLane(entry, chosenHarness = null) {
  const t0 = Date.now();
  // worktree 复用 drive 的命名/反查规则（2026-12-16 实测：自行拼名会漏掉
  // 旧截短命名的工作树，--cwd not found、0s 空跑）。
  const { laneWorktreeFor, laneSlug } = laneWorktreeHelpers;
  // 卫星仓（satellite-repo-dispatch 2.1）：计划条目带 repo 时，树建在归属仓里。
  // 此前这里硬编码 paas-tide，部署仓的 change 每拍都拿到一棵 change dir 不存在的
  // 错树、退化成 legacy 占位三行（2026-12-18 logto-manifest-in-infra 连生 3 轮）。
  // 缺 repo 字段的旧计划条目保持历史行为（repoBase=null → paas-tide 前缀不变）。
  const repoBase = typeof entry.repo === "string" && entry.repo ? entry.repo : null;
  const repoOfLane = repoBase ?? REPO;
  let wt = null;
  try {
    wt = laneWorktreeFor({ changeId: entry.changeId, changeIds: [], exists: existsDir, branchPathOf: branchPathOf(), repoBase }).wt;
  } catch { wt = null; }
  // 坏树自愈（2026-12-18 03:30 实测：77 棵 drive 树 32 棵 git 元数据死亡——
  // 目录还在但 rev-parse 失败，lane 起不了、秒退空烧槽位）。用前验 git；
  // 坏了就把树挪去 /tmp 隔离（保留未提交产物），再经托管登记重建。
  if (wt && existsDir(wt) && !gitHealthy(wt)) {
    const quarantine = `/tmp/zombie-wt-${laneSlug(entry.changeId)}-${Date.now().toString(36)}`;
    try { execFileSync("mv", [wt, quarantine], { stdio: "ignore", timeout: 30_000 }); } catch { try { execFileSync("rm", ["-rf", wt], { stdio: "ignore", timeout: 60_000 }); } catch { /* 下面重建会失败、按 REPO 兜底 */ } }
    markQuarantined(wt, quarantine);
    console.log(`[slot ${SLOT_ID}] ⚠ 树 ${wt} git 元数据已死——隔离到 ${quarantine}，重建`);
    wt = null;
  }
  if (!wt || !existsDir(wt) || !gitHealthy(wt)) {
    try { execFileSync("git", ["-C", repoOfLane, "worktree", "prune"], { stdio: "ignore", timeout: 60_000 }); } catch { /* 非致命 */ }
    // 新树/重建树统一走 tide-worktree-registry（托管根 + 所有权 token/marker 登记）；
    // 历史已存在树在上面分支只读复用，不重新登记、不获得回收资格。
    const ensured = ensureManagedWorktree({
      changeId: entry.changeId,
      repoBase: repoOfLane,
      root: defaultWorktreeRoot(),
      linkNodeModulesFrom: REPO,
      waveId: entry.waveId ?? null,
      taskId: entry.taskId ?? null,
    });
    if (!ensured.ok) {
      console.log(`[slot ${SLOT_ID}] ✗ 托管工作树创建失败 (${ensured.code}): ${String(ensured.error ?? ensured.code).slice(0, 160)}`);
      return 1;
    }
    wt = ensured.path;
    if (!existsDir(wt) || !gitHealthy(wt)) {
      console.log(`[slot ${SLOT_ID}] ✗ 托管工作树 ${wt} 创建后不健康`);
      return 1;
    }
  }
  // PULL 模式此前从不更新已存在的 worktree：树落后 origin/main 几百提交，
  // lane 一直跑旧代码（旧测试写生产库、旧调度死循环永远修不掉）。每次起 lane
  // 前把 origin/main 合进树。2026-12-20 #39：以前遇脏树直接跳过合并——正在
  // 干活的 lane 天然带未提交改动，于是「跳过」= 绝大多数树永远不更新，旧测试
  // 仍在写生产 PG（wv-rl-a4 夹具复活）。改为 stash -u 全部改动 → merge
  // origin/main → pop 还原；pop 冲突时保留 stash 并以干净新码运行（不冒险跑旧码）。
  // 2026-12-20 #41：merge 失败也不能「告警后照跑旧码」（fail-open）——
  // blocked-conclusion-flows-back 旧树 21:29–21:32 又写了 17 张夹具卡。
  // 现在 merge 冲突/失败时先把旧 HEAD 存到 tide-quarantine/<lane>-<ts> 分支、
  // 本地改动留在 stash，再 `reset --hard origin/main` 以干净新码运行；
  // stash 也失败时直接拒绝本轮 lane（fail-closed），绝不在旧树上启动测试。
  let syncOk = false;
  try {
    // 30s→120s 且 5 分钟新鲜度门（2026-12-21 实测）：gitee 单次 fetch main 19.4s，
    // 18 槽并发全 fetch 时超 30s 必超时 → merge/reset 连环失败 → fail-closed 冷却
    // 10min，池子空转。worktree 共享同一 refs，一个槽刷新全机可见；stamp 文件记
    // 最近成功 fetch 时间（packed-refs 让 ref 文件 mtime 不可靠）。
    try {
      const stamp = path.join(os.tmpdir(), `tide-slot-fetch-${createHash("md5").update(repoOfLane).digest("hex").slice(0, 8)}.stamp`);
      const fresh = (() => { try { return Date.now() - statSync(stamp).mtimeMs < 300_000; } catch { return false; } })();
      if (!fresh) {
        execFileSync("git", ["-C", wt, "fetch", "origin", "main", "-q"], { stdio: "ignore", timeout: 120_000 });
        try { writeFileSync(stamp, String(Date.now())); } catch { /* best-effort */ }
      }
    } catch { /* 离线时用现有 origin/main */ }
    // 2026-12-20 #41 补充：旧 worker/旧冲突留下的 MERGE_HEAD 会让 `git stash` 直接失败
    // （"needs merge" / "could not write index"），fail-closed 后这些 change 永远启动不了。
    // 起 lane 前先 abort 遗留未完成合并、清掉无持有者且 >60s 的陈旧 index.lock，再 stash。
    try {
      const gdir = execFileSync("git", ["-C", wt, "rev-parse", "--absolute-git-dir"], { encoding: "utf8", timeout: 10_000 }).trim();
      let hasMergeHead = false;
      try { statSync(path.join(gdir, "MERGE_HEAD")); hasMergeHead = true; } catch { /* no merge in progress */ }
      if (hasMergeHead) {
        try {
          execFileSync("git", ["-C", wt, "merge", "--abort"], { stdio: "ignore", timeout: 60_000 });
          console.log(`[slot ${SLOT_ID}] ⚠ 树 ${wt} 有遗留未完成合并——已 merge --abort 再同步`);
        } catch {
          try { execFileSync("git", ["-C", wt, "reset", "--merge"], { stdio: "ignore", timeout: 60_000 }); } catch { /* 后续 stash 失败则 fail-closed */ }
        }
      }
      try {
        const lock = path.join(gdir, "index.lock");
        const st = statSync(lock);
        if (Date.now() - st.mtimeMs > 60_000) {
          let held = false;
          try { held = execFileSync("lsof", ["-t", lock], { encoding: "utf8", timeout: 5_000 }).trim().length > 0; } catch { held = false; }
          if (!held) {
            try { unlinkSync(lock); console.log(`[slot ${SLOT_ID}] ⚠ 树 ${wt} 清理陈旧 index.lock（无持有者）`); } catch { /* ignore */ }
          }
        }
      } catch { /* no lock */ }
    } catch { /* best effort */ }
    let dirty = "";
    try { dirty = execFileSync("git", ["-C", wt, "status", "--porcelain"], { encoding: "utf8", timeout: 15_000 }).trim(); } catch { /* ignore */ }
    let stashed = false;
    if (dirty) {
      try {
        execFileSync("git", ["-C", wt, "stash", "push", "-u", "-q", "-m", `lane-autosync-${Date.now().toString(36)}`], { stdio: "ignore", timeout: 180_000 });
        stashed = true;
      } catch {
        console.log(`[slot ${SLOT_ID}] ⚠ 树 ${wt} stash 失败——fail-closed，本轮拒绝在旧树启动 lane`);
      }
    }
    // 2026-12-23：steward/first_dispatch 起跑前要防的是「旧 drive/<change> 分支
    // 把 openspec/changes/<id>/ 删了 → change dir missing 永循环」（实测
    // yongyi-memory-story-evidence-batch1 每轮 steward 37s 空退）。但 02:15 的
    // 一刀切 `reset --hard origin/main` 把本地分支指针也拉回 main：它在远端
    // drive/<change> 已推的旧交付之上分叉，之后每次 push 都是 non-fast-forward
    // （13:00–14:52 实测 13 张卡 delivery_push_failed；steward 合并脚本 7/8 push
    // 被拒 → merge 卡 blocked）。所以先走普通 merge origin/main：change 目录还在
    // 就按普通路径走（分支保留分叉，push 可快进）；只有目录缺失或 merge 失败
    // 才回退到 reset --hard origin/main。
    const freshStart = entry.mode === "steward" || entry.mode === "first_dispatch";
    const changeDirPresent = () => {
      const cid = String(entry.changeId ?? "").trim();
      if (!cid) return true; // 判不了就按普通路径走（fail-open，不扩大 reset 面）
      try { return existsSync(path.join(wt, "openspec", "changes", cid)); } catch { return true; }
    };
    if (!dirty || stashed) {
      let onFreshMain = false;
      if (freshStart) {
        try {
          execFileSync("git", ["-C", wt, "merge", "origin/main", "--no-edit", "-q"], { stdio: "ignore", timeout: 180_000 });
          if (changeDirPresent()) {
            onFreshMain = true;
          } else {
            execFileSync("git", ["-C", wt, "reset", "--hard", "origin/main"], { stdio: "ignore", timeout: 120_000 });
            onFreshMain = true;
            console.log(`[slot ${SLOT_ID}] ⚠ 树 ${wt} fresh-start: merge 后 change 目录缺失 → reset origin/main`);
          }
        } catch {
          try { execFileSync("git", ["-C", wt, "merge", "--abort"], { stdio: "ignore", timeout: 30_000 }); } catch { /* not in merge */ }
          try {
            execFileSync("git", ["-C", wt, "reset", "--hard", "origin/main"], { stdio: "ignore", timeout: 120_000 });
            onFreshMain = true;
            console.log(`[slot ${SLOT_ID}] ⚠ 树 ${wt} fresh-start: merge origin/main 失败 → reset origin/main`);
          } catch (e) {
            console.log(`[slot ${SLOT_ID}] ⚠ 树 ${wt} fresh-start reset origin/main 失败: ${String(e?.message ?? e).slice(0, 120)}`);
          }
        }
      } else try {
        execFileSync("git", ["-C", wt, "merge", "origin/main", "--no-edit", "-q"], { stdio: "ignore", timeout: 180_000 });
        onFreshMain = true;
      } catch {
        try { execFileSync("git", ["-C", wt, "merge", "--abort"], { stdio: "ignore", timeout: 30_000 }); } catch { /* not in merge */ }
        const stamp = Date.now().toString(36);
        const quarantine = `tide-quarantine/${laneSlug(entry.changeId)}-${stamp}`;
        try {
          execFileSync("git", ["-C", wt, "branch", "-f", quarantine, "HEAD"], { stdio: "ignore", timeout: 30_000 });
        } catch { /* 备份失败也继续：stash 仍在 */ }
        try {
          execFileSync("git", ["-C", wt, "reset", "--hard", "origin/main"], { stdio: "ignore", timeout: 60_000 });
          onFreshMain = true;
          console.log(`[slot ${SLOT_ID}] ⚠ 树 ${wt} 合并 origin/main 失败——旧 HEAD 存到 ${quarantine}${stashed ? "（本地改动在 stash@{0}）" : ""}，已硬重置到 origin/main 后继续`);
        } catch (e) {
          console.log(`[slot ${SLOT_ID}] ⚠ 树 ${wt} 合并失败且无法重置到 origin/main——fail-closed，拒绝启动 lane: ${String(e?.message ?? e).slice(0, 120)}`);
        }
      }
      if (onFreshMain) {
        if (stashed && !freshStart) {
          try {
            execFileSync("git", ["-C", wt, "stash", "pop", "-q"], { stdio: "ignore", timeout: 60_000 });
          } catch {
            try { execFileSync("git", ["-C", wt, "reset", "--hard", "HEAD"], { stdio: "ignore", timeout: 30_000 }); } catch { /* 留冲突现场也会大声报 */ }
            try { execFileSync("git", ["-C", wt, "clean", "-fd", "-q"], { stdio: "ignore", timeout: 30_000 }); } catch { /* 未跟踪文件也一并清掉，stash@{0} 有备份 */ }
            console.log(`[slot ${SLOT_ID}] ⚠ 树 ${wt} 恢复本地改动冲突——改动留在 stash@{0}，本轮以干净 origin/main 运行`);
          }
        }
        syncOk = true;
      }
    }
  } catch (e) {
    console.log(`[slot ${SLOT_ID}] ⚠ worktree sync failed: ${String(e?.message ?? e).slice(0, 140)}`);
  }
  if (!syncOk) {
    // 2026-12-20 #41 硬化：遗留未完成合并/坏 index 让 merge --abort 和 stash 都失败时，
    // 不做「永久拒绝」，也不在旧树跑——整棵树 mv 到 /tmp 隔离保留现场，旧 HEAD 存
    // tide-quarantine 分支，再经托管登记重建干净 origin/main 树继续 lane。
    try {
      const stamp = Date.now().toString(36);
      const slug = laneSlug(entry.changeId);
      let oldHead = null;
      try { oldHead = execFileSync("git", ["-C", wt, "rev-parse", "HEAD"], { encoding: "utf8", timeout: 10_000 }).trim(); } catch { /* ignore */ }
      if (oldHead) {
        try { execFileSync("git", ["-C", repoOfLane, "branch", "-f", `tide-quarantine/${slug}-${stamp}`, oldHead], { stdio: "ignore", timeout: 30_000 }); } catch { /* ignore */ }
      }
      const qdir = `/tmp/zombie-wt-${slug}-${stamp}-${process.pid.toString(36)}`;
      try { execFileSync("mv", [wt, qdir], { stdio: "ignore", timeout: 30_000 }); } catch { /* 挪不动则重建可能失败，下面 fail-closed */ }
      markQuarantined(wt, qdir);
      try { execFileSync("git", ["-C", repoOfLane, "worktree", "prune"], { stdio: "ignore", timeout: 60_000 }); } catch { /* ignore */ }
      const rebuiltRes = ensureManagedWorktree({
        changeId: entry.changeId,
        repoBase: repoOfLane,
        root: defaultWorktreeRoot(),
        linkNodeModulesFrom: repoOfLane,
        waveId: entry.waveId ?? null,
        taskId: entry.taskId ?? null,
      });
      if (rebuiltRes.ok) {
        wt = rebuiltRes.path;
        try { execFileSync("git", ["-C", wt, "reset", "--hard", "origin/main"], { stdio: "ignore", timeout: 60_000 }); } catch { /* sync 会再尝试合并 origin/main */ }
        syncOk = true;
        console.log(`[slot ${SLOT_ID}] ⚠ 树 ${wt} 同步失败（未完成合并/坏 index）——整树隔离到 ${qdir}（旧 HEAD 存 ${oldHead ? `tide-quarantine/${slug}-${stamp}` : "?"}），已重建干净 origin/main 树`);
      } else {
        console.log(`[slot ${SLOT_ID}] ⚠ 托管工作树重建失败 (${rebuiltRes.code}): ${String(rebuiltRes.error ?? rebuiltRes.code).slice(0, 120)}`);
      }
    } catch (e) {
      console.log(`[slot ${SLOT_ID}] ⚠ 树 ${wt} 隔离重建失败: ${String(e?.message ?? e).slice(0, 120)}`);
    }
  }
  if (!syncOk) return 1; // fail-closed：不在未同步/旧代码树上起 lane
  const args = [path.join(CODE_ROOT, "scripts", "tide-run-backlog.mjs"), "--changes", entry.changeId];
  // rework 用普通 lane 重跑（force-redo 列表带上）；steward 是唯一需要 --role 的轮。
  if (entry.mode === "steward") args.push("--role", "steward");
  // 观测归因：把这条 lane 的 plan 模式（steward/first_dispatch/rework/pool）带进去，
  // run-backlog 记进 task.claimed / task.eval_ctx 的 detail.mode（tide-policy/v1）。
  if (entry.mode) args.push("--plan-mode", String(entry.mode));
  for (const tid of entry.redo ?? []) args.push("--force-redo", tid);
  args.push("--harness", chosenHarness || await harnessForSpawn(),
    "--fleet", `pull-${entry.mode}-${laneWorktreeHelpers.laneSlug(entry.changeId)}-${Date.now().toString(36).slice(-5)}`,
    "--repo", wt, "--cwd", wt, "--allow-in-flight");
  return new Promise((resolve) => {
    const child = spawn("node", args, { cwd: existsDir(wt) ? wt : REPO, stdio: ["ignore", "inherit", "inherit"], env: process.env });
    child.on("exit", () => resolve(Date.now() - t0));
    child.on("error", () => resolve(Date.now() - t0));
  });
}

function existsDir(p) { try { return statSync(p).isDirectory(); } catch { return false; } }

/** 树目录还在、但 git 元数据死了（.git 文件指向不存在的 gitdir / worktree 被 prune）的判据。 */
function gitHealthy(p) {
  try { execFileSync("git", ["-C", p, "rev-parse", "--short", "HEAD"], { stdio: "ignore", timeout: 15_000 }); return true; } catch { return false; }
}

async function main() {
  console.log(`[slot ${SLOT_ID}] pull worker up — plan=${PLAN} maxLive=${MAX_LIVE} poll=${POLL_MS}ms`);
  const scriptFile = fileURLToPath(import.meta.url);
  let loadedMtime = 0;
  try { loadedMtime = statSync(scriptFile).mtimeMs; } catch { /* ignore */ }
  for (;;) {
    // 自更新：槽位空闲时发现脚本已更新就退出，由 supervisor 在 10s 内补新进程。
    // 不在跑 lane 中退出，不杀活跃任务。
    try {
      if (loadedMtime > 0 && statSync(scriptFile).mtimeMs !== loadedMtime) {
        console.log(`[slot ${SLOT_ID}] worker 代码已更新——退出让 supervisor 补新进程`);
        process.exit(0);
      }
    } catch { /* ignore */ }
    if (liveCount() >= MAX_LIVE) { await sleep(POLL_MS); continue; }
    const entries = readPlan();
    if (entries.length === 0) { await sleep(POLL_MS); continue; }
    // 2026-12-23 巡检：领卡前先过 harness 健康/冷却闸。全部通道冷却/无凭据时
    // 不领卡（避免 18 槽反复领卡→跑 35s 空等→释放），直接等下一拍探测恢复。
    const spawnHarness = await harnessForSpawn({ probeCdp: true, skipCooled: true }).catch(() => null);
    if (!spawnHarness) { await sleep(POLL_MS); continue; }
    const claimed = claimedKeys();
    // 先选后领：claimableEntry 只读，真正的原子性在 tryClaim（O_EXCL）
    for (;;) {
      // 同 change 卡级并发（tide-intra-change-parallel-wiring 1.1）：不再按
      // change 做 in-flight 整条跳过；同 change 多槽/多卡由 run-backlog 的
      // planIntraChangeAdmission + claimTask 卡级闸控制（白名单相交串行、上限取策略）。
      const pick = pickClaimable(entries, { isClaimed: (k) => claimed.has(k) || isSlotCooling(k), isInFlight: () => false, poolControl: poolControlNow() });
      if (!pick) break;
      const key = planKey(pick);
      if (!tryClaim(key)) { claimed.add(key); continue; }
      console.log(`[slot ${SLOT_ID}] 领到 ${key}（priority=${pick.priority ?? 0}）`);
      // 长任务（真实回合 5–40min）远超 claim TTL 10min：跑 lane 期间定时续 at/mtime，
      // 否则认领文件被别的槽位当“崩溃遗留”清掉，看板把仍在干活的席位误判成 idle/stale，
      // 计划也会把同一条重新标成可领。
      const claimFile = path.join(CLAIMS, encodeURIComponent(key));
      const hb = setInterval(() => renewClaimFile(claimFile, SLOT_ID, process.pid), claimHeartbeatMs(CLAIM_TTL_MS));
      hb.unref?.();
      try {
        const ms = await runLane(pick, spawnHarness);
        if (ms < 30_000) {
          // 30 秒内退出=未干成活（真回合 5-40min）。记共享冷却，避免空烧槽位。
          markSlotCooldown(key, { ms: FAIL_COOLDOWN_MS, slot: SLOT_ID });
          console.log(`[slot ${SLOT_ID}] ⚠ ${key} ${Math.round(ms / 1000)}s 快速退出——共享冷却 ${FAIL_COOLDOWN_MS / 60000}min 后再试`);
        } else {
          clearSlotCooldown(key);
          console.log(`[slot ${SLOT_ID}] ${key} 跑完 ${Math.round(ms / 1000)}s — 回来领下一条`);
        }
      } finally {
        clearInterval(hb);
        release(key);
      }
      break; // 一轮只领一条：跑完回到顶部重新看 live/计划
    }
    await sleep(POLL_MS);
  }
}

// 导出的纯函数供 node --test 直接 import；仅 CLI 直跑时进常驻循环（import 无副作用）。
const isMain = process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));
if (isMain) main().catch((e) => { console.error(`[slot ${SLOT_ID}] fatal: ${e?.message ?? e}`); process.exit(1); });
