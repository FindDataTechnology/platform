// ── 数字工位（固定槽位）实时快照 ──────────────────────────────────────────────
//
// 18 个席位编号固定（TIDE_SLOT_ID 的后缀 1..18），任务绑定到席位，不再流式重排。
// 每个席位尽量答全「谁是谁、在干嘛、在哪验证」：
//   · ~/.facet/dispatch/pull-claims/*     → 席位当前认领（slot, at, pid=worker pid）
//   · ~/.facet/dispatch/pull-plan.json    → 待领计划（逐条标注 claimed / in-flight / claimable）
//   · ps 进程树（worker pid 的后代）       → tide-run-backlog 的 --harness/--repo，facet chat 的
//                                            --model/--agent/--prompt（任务卡 id、阶段、验收判据、白名单）
//   · product-blueprints/*.yaml           → change → 蓝图 / 用户故事
//   · PG 5432 task_ledger                 → 蓝图卡进度与近 12h 速率 → 预计完成时间（不含 blocked 卡）
//   · PG 5432 session_budget / refusals   → liveSessions 真实在跑会话 / budgetRefusals 预算拒绝
//                                           （slot.status=working 只是槽位 claim 占用，不等于有会话）
//   · /tmp/pull-slots.log tail            → 每席最近事件与完成聚合
// 所有 IO 可注入，纯函数导出供 node --test 直接测。

import { existsSync, readFileSync, readdirSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import os from "node:os";
import path from "node:path";
import { parse as parseYaml } from "yaml";

export const SLOT_CLAIM_TTL_MS = 600_000;
const BLUEPRINT_CACHE_TTL_MS = 60_000;
const LEDGER_ETA_WINDOW_MS = 12 * 3600 * 1000;
const DEFAULT_BLUEPRINT_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "product-blueprints");
const DEFAULT_ARCHIVE_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "openspec", "changes", "archive");

function parseKey(raw) {
  let key = String(raw ?? "");
  try { key = decodeURIComponent(key); } catch { /* keep raw */ }
  const i = key.indexOf("|");
  if (i < 0) return { key, mode: "unknown", change: key };
  return { key, mode: key.slice(0, i), change: key.slice(i + 1) };
}

function isAlive(pid) {
  if (!Number.isFinite(pid) || pid <= 0) return false;
  try { process.kill(pid, 0); return true; } catch (e) { return e?.code === "EPERM"; }
}

function defaultExec(cmd, args) {
  try {
    // launchd 的干净环境没有 LANG：macOS ps 会把中文参数转成 M-x 转义（任务:/波次: 全丢）。强制 UTF-8。
    const env = { ...process.env };
    if (!env.LANG) env.LANG = "en_US.UTF-8";
    if (!env.LC_ALL) env.LC_ALL = env.LANG;
    return execFileSync(cmd, args, { encoding: "utf8", timeout: 8000, maxBuffer: 16 * 1024 * 1024, env, stdio: ["ignore", "pipe", "ignore"] }) ?? "";
  } catch { return ""; }
}

function defaultReadTail(logPath, bytes) {
  if (!existsSync(logPath)) return "";
  try { return execFileSync("tail", ["-c", String(bytes), logPath], { encoding: "utf8", timeout: 4000, maxBuffer: bytes * 2, stdio: ["ignore", "pipe", "ignore"] }) ?? ""; } catch { return ""; }
}

/** Parse pull-slots.log text into per-slot events. Exported for tests. */
export function parseSlotLog(text) {
  const perSlot = new Map();
  const recentEvents = [];
  for (const line of String(text ?? "").split(/\r?\n/)) {
    const m = /^\[slot ([^\]]+)\] (.*)$/.exec(line);
    if (!m) continue;
    const slot = m[1];
    const body = m[2];
    let ev;
    let claimKey = null;
    let priority = null;
    let secs = null;
    const lmClaim = /^领到 (.+?)（priority=(-?\d+)）$/.exec(body);
    const lmDone = /^(.+?) 跑完 (\d+)s — 回来领下一条$/.exec(body);
    if (lmClaim) {
      ev = { type: "claimed", text: body };
      claimKey = lmClaim[1];
      priority = Number(lmClaim[2]);
    } else if (lmDone) {
      ev = { type: "done", text: body };
      claimKey = lmDone[1];
      secs = Number(lmDone[2]);
    } else {
      ev = { type: "log", text: body };
    }
    if (!perSlot.has(slot)) perSlot.set(slot, { events: [], completions: 0, totalSecs: 0, lastClaimKey: null, lastPriority: null });
    const agg = perSlot.get(slot);
    agg.events.push(ev);
    if (agg.events.length > 10) agg.events.shift();
    if (ev.type === "claimed") { agg.lastClaimKey = claimKey; agg.lastPriority = priority; }
    if (ev.type === "done") { agg.completions += 1; agg.totalSecs += secs; }
    recentEvents.push({ slot, ...ev });
  }
  return { perSlot, recentEvents: recentEvents.slice(-12).reverse() };
}

// ── ps 进程树解析 ────────────────────────────────────────────────────────────

export function parsePsTable(text) {
  const rows = [];
  for (const line of String(text ?? "").split("\n")) {
    const m = /^\s*(\d+)\s+(\d+)\s+(.*)$/.exec(line);
    if (!m) continue;
    rows.push({ pid: Number(m[1]), ppid: Number(m[2]), args: m[3] });
  }
  return rows;
}

/** 某进程的全部后代（按出现顺序）。 */
export function descendantsOf(rootPid, psRows) {
  const childrenByPpid = new Map();
  for (const r of psRows ?? []) {
    if (!childrenByPpid.has(r.ppid)) childrenByPpid.set(r.ppid, []);
    childrenByPpid.get(r.ppid).push(r);
  }
  const out = [];
  const queue = [...(childrenByPpid.get(rootPid) ?? [])];
  const seen = new Set();
  while (queue.length) {
    const row = queue.shift();
    if (seen.has(row.pid)) continue;
    seen.add(row.pid);
    out.push(row);
    for (const c of childrenByPpid.get(row.pid) ?? []) queue.push(c);
  }
  return out;
}

function normalizeCmdText(s) {
  return String(s ?? "").replace(/\\012/g, "\n").replace(/\\n/g, "\n");
}

/** 从 facet chat 的 --prompt 里抽任务卡、阶段、验收判据、白名单。 */
export function parseChatPrompt(rawPrompt) {
  const p = normalizeCmdText(rawPrompt);
  const taskId = /任务:\s*(\S+)/.exec(p)?.[1] ?? null;
  const wave = /波次:\s*(\S+)/.exec(p)?.[1] ?? null;
  const branch = /分支:\s*(\S+)/.exec(p)?.[1] ?? null;
  const kindRaw = /[（(]kind=(\w+)[）)]/.exec(p)?.[1] ?? null;
  let stage = kindRaw;
  if (!stage) {
    if (/REVIEW \+ VERIFY|COMBINED JUDGE/i.test(p)) stage = "review-verify";
    else if (/REVIEW OPENSPEC/i.test(p)) stage = "review";
    else if (/Implement OpenSpec|kind=implement/i.test(p)) stage = "implement";
  }
  const accBlock = /验收判据:\s*([\s\S]*?)(?:\n\s*交付纪律|\n先验知识|$)/.exec(p)?.[1] ?? "";
  const acceptance = [];
  for (const line of accBlock.split("\n")) {
    const m = /^\s*\d+\.\s*(.+?)\s*$/.exec(line);
    if (m && m[1]) acceptance.push(m[1].slice(0, 160));
  }
  const wlBlock = /只允许改这些文件:\s*([\s\S]*?)(?:\n\s*验收判据:|$)/.exec(p)?.[1] ?? "";
  const whitelist = [];
  for (const line of wlBlock.split("\n")) {
    const m = /^\s*-\s*(.+?)\s*$/.exec(line);
    if (m && m[1] && !m[1].startsWith("Do ")) whitelist.push(m[1].slice(0, 160));
  }
  return { taskId, wave, branch, stage, acceptance, whitelist };
}

const STAGE_LABEL = { implement: "实施", verify: "验证", review: "评审", "review-verify": "评审+验证", merge: "合并评审" };
export function stageLabelOf(stage) {
  return STAGE_LABEL[stage] ?? (stage ? String(stage) : "执行中");
}

function flagValue(args, name) {
  const esc = name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const m = new RegExp(`${esc}\\s+("([^"]+)"|'([^']+)'|(\\S+))`).exec(args);
  return m ? String(m[2] ?? m[3] ?? m[4] ?? "").trim() : null;
}

function flagText(args, name) {
  const esc = name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const m = new RegExp(`${esc}\\s+(?:"([^"]+)"|'([^']+)'|(.+?))(?=\\s+--[a-z]|$)`).exec(args);
  return m ? String(m[1] ?? m[2] ?? m[3] ?? "").trim() : null;
}

function flagValues(args, name) {
  const esc = name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const re = new RegExp(`${esc}\\s+"?([^"\\s]+)"?`, "g");
  const out = [];
  let m = re.exec(args);
  while (m) {
    out.push(m[1]);
    m = re.exec(args);
  }
  return out;
}

/** 从 worker pid 的后代进程里还原：harness/模型/岗位/任务卡/阶段/验收/工作树。 */
export function describeSlotProcess(workerPid, psRows) {
  const desc = workerPid ? descendantsOf(workerPid, psRows) : [];
  const backlogRow = desc.find((r) => /tide-run-backlog\.mjs/.test(r.args)) ?? null;
  const chatRow = desc.find((r) => /facet\s+chat\b/.test(r.args) || /bin\/facet\s+chat\b/.test(r.args)) ?? null;
  const cliRow = desc.find((r) => {
    const a = r.args;
    if (/facet\s+chat\b|tide-run-backlog\.mjs|tide-slot-worker\.mjs|--prompt\s/.test(a)) return false;
    return /acp-cdp-bridge\.mjs|\/doubao\s+acp\s+serve|doubao\s+acp\s+serve|\/codex-acp\b|codex-acp-darwin|claude.*acp/i.test(a);
  }) ?? null;

  const out = {
    harness: null, harnessCli: null, model: null, agent: null,
    taskId: null, stage: null, stageLabel: null, wave: null, branch: null,
    worktree: null, repo: null, fleet: null, taskPid: null, workerPid: workerPid ?? null,
    acceptance: [], whitelist: [], redo: [], phase: null,
    laneChange: null, laneMode: null,
  };
  if (backlogRow) {
    out.harness = flagValue(backlogRow.args, "--harness");
    out.worktree = flagValue(backlogRow.args, "--cwd") ?? flagValue(backlogRow.args, "--repo");
    out.repo = flagValue(backlogRow.args, "--repo") ?? out.worktree;
    out.fleet = flagValue(backlogRow.args, "--fleet");
    out.redo = flagValues(backlogRow.args, "--force-redo");
    out.laneChange = String(flagValue(backlogRow.args, "--changes") ?? "").split(/[,\s]+/).filter(Boolean)[0] ?? null;
    out.laneMode = /^pull-(rework|pool|steward|env-round|verify|patch)-/.exec(out.fleet ?? "")?.[1] ?? null;
  }
  if (chatRow) {
    out.taskPid = chatRow.pid;
    out.harness = out.harness ?? flagValue(chatRow.args, "--harness");
    out.model = flagText(chatRow.args, "--model");
    out.agent = flagValue(chatRow.args, "--agent");
    out.worktree = flagValue(chatRow.args, "--work") ?? out.worktree;
    const pm = /--prompt\s+([\s\S]*)$/.exec(chatRow.args);
    if (pm) {
      const parsed = parseChatPrompt(pm[1]);
      out.taskId = parsed.taskId;
      out.wave = parsed.wave;
      out.branch = parsed.branch ?? out.branch;
      out.stage = parsed.stage;
      out.acceptance = parsed.acceptance;
      out.whitelist = parsed.whitelist;
    }
  }
  if (cliRow) {
    if (/acp-cdp-bridge\.mjs/.test(cliRow.args)) out.harnessCli = "doubao-cdp";
    else if (/doubao\s+acp\s+serve/i.test(cliRow.args)) out.harnessCli = "doubao-acp";
    else if (/codex-acp/i.test(cliRow.args)) out.harnessCli = "codex-acp";
    else if (/claude/i.test(cliRow.args)) out.harnessCli = "claude-acp";
    if (!out.model) out.model = flagText(cliRow.args, "--model");
  }
  if (!out.stage && out.taskId) {
    if (/--review-verify$/.test(out.taskId)) out.stage = "review-verify";
    else if (/--merge$/.test(out.taskId)) out.stage = "merge";
    else if (/--review$/.test(out.taskId)) out.stage = "review";
  }
  out.stageLabel = out.stage ? stageLabelOf(out.stage) : null;
  if (chatRow) out.phase = "running";
  else if (backlogRow) out.phase = "preparing";
  else if (workerPid) out.phase = "claimed";
  return out;
}

/** 读活跃槽位进程：node .../tide-slot-worker.mjs，并从 env 取 TIDE_SLOT_ID（一次 ps 批量取）。 */
export function readWorkers(psRows, exec) {
  const workerRows = (psRows ?? []).filter((r) => /node\s+\S*tide-slot-worker\.mjs/.test(r.args));
  if (!workerRows.length) return [];
  const pids = workerRows.map((r) => r.pid);
  const envAll = exec("ps", ["eww", "-p", pids.join(",")]);
  const slotByPid = new Map();
  for (const line of String(envAll ?? "").split("\n")) {
    const pm = /^\s*(\d+)\s/.exec(line);
    if (!pm) continue;
    const sm = /\bTIDE_SLOT_ID=([^\s'"]+)/.exec(line);
    if (sm) slotByPid.set(Number(pm[1]), sm[1]);
  }
  const out = [];
  for (const p of pids) if (slotByPid.has(p)) out.push({ pid: p, slot: slotByPid.get(p) });
  return out;
}

// ── 蓝图索引 ────────────────────────────────────────────────────────────────

let blueprintCache = null;

export function loadBlueprintIndex({
  dir = DEFAULT_BLUEPRINT_DIR,
  readdir = readdirSync,
  readFile = readFileSync,
  existsFn = existsSync,
  parse = parseYaml,
  now = Date.now(),
  ttlMs = BLUEPRINT_CACHE_TTL_MS,
} = {}) {
  if (blueprintCache && blueprintCache.dir === dir && now - blueprintCache.at < ttlMs) return blueprintCache.index;
  const changeToStories = new Map();
  const changeRepos = new Map();
  const blueprints = new Map();
  let files = [];
  try { files = existsFn(dir) ? readdir(dir).filter((f) => f.endsWith(".yaml")).sort() : []; } catch { files = []; }
  for (const f of files) {
    let doc;
    try { doc = parse(readFile(path.join(dir, f), "utf8")); } catch { continue; }
    if (!doc || typeof doc !== "object") continue;
    const name = f.replace(/\.yaml$/, "");
    const stories = Array.isArray(doc.user_stories) ? doc.user_stories : [];
    const bp = { name, file: `product-blueprints/${f}`, storyIds: new Set(), changes: new Set(), storyCount: stories.length };
    for (const s of stories) {
      if (!s || !s.id) continue;
      bp.storyIds.add(s.id);
      const changes = s.links?.changes;
      const rawRepos = s.links?.repos ?? s.repos;
      const repos = (Array.isArray(rawRepos) ? rawRepos : rawRepos ? [rawRepos] : []).map(String).filter(Boolean);
      for (const c of Array.isArray(changes) ? changes : []) {
        if (!c) continue;
        bp.changes.add(String(c));
        if (!changeToStories.has(String(c))) changeToStories.set(String(c), []);
        changeToStories.get(String(c)).push({ blueprint: name, file: `product-blueprints/${f}`, storyId: s.id, storyTitle: s.title ?? "" });
        if (repos.length > 0) {
          if (!changeRepos.has(String(c))) changeRepos.set(String(c), new Set());
          for (const r of repos) changeRepos.get(String(c)).add(r);
        }
      }
    }
    blueprints.set(name, bp);
  }
  const index = { dir, changeToStories, changeRepos, blueprints };
  blueprintCache = { dir, at: now, index };
  return index;
}

// 已归档的 openspec change（archive/<YYYY-MM-DD>-<change-id>）代表该 change 已完成；
// 其中不少早于 task_ledger 建卡，旧逻辑只看台账会把它们算成“未完成/未建卡”。
// 例如 serious-text 的 5 个 change 里 4 个早已归档，台账只有 serious-text-story-evidence。
let archiveCache = null;

export function normalizeArchiveSlug(name) {
  return String(name ?? "").trim().replace(/^\d{4}-\d{2}-\d{2}-/, "");
}

export function loadArchivedChanges({
  dir = DEFAULT_ARCHIVE_DIR,
  extraDirs = [],
  readdir = readdirSync,
  existsFn = existsSync,
  now = Date.now(),
  ttlMs = BLUEPRINT_CACHE_TTL_MS,
} = {}) {
  const dirs = [dir, ...(Array.isArray(extraDirs) ? extraDirs : []).filter(Boolean)];
  const cacheKey = [...new Set(dirs)].join("\n");
  if (archiveCache && archiveCache.key === cacheKey && now - archiveCache.at < ttlMs) return archiveCache.set;
  const set = new Set();
  for (const d of dirs) {
    try {
      if (existsFn(d)) {
        for (const f of readdir(d)) {
          if (!f || f.startsWith(".")) continue;
          const slug = normalizeArchiveSlug(f);
          if (slug) set.add(slug);
        }
      }
    } catch { /* 归档目录不可读 → 不把归档算完成 */ }
  }
  archiveCache = { key: cacheKey, at: now, set };
  return set;
}

/** 蓝图故事里 links.repos 指向的兄弟仓（fd-memory / fd-knowledge …）归档目录。
 *  跨仓 change 在所属仓归档即视为完成，不能一直算成本仓“未建卡”缺口。 */
export function siblingRepoArchiveDirsOf(index, archiveDir = DEFAULT_ARCHIVE_DIR) {
  const repoIds = new Set();
  for (const repos of index?.changeRepos?.values?.() ?? []) for (const r of repos ?? []) repoIds.add(String(r));
  if (repoIds.size === 0) return [];
  const localRoot = path.resolve(archiveDir, "..", "..", "..");
  const parent = path.dirname(localRoot);
  return [...repoIds].map((id) => path.join(parent, id, "openspec", "changes", "archive"));
}

// ── 台账（PG）蓝图进度 ──────────────────────────────────────────────────────

const DEFAULT_PSQL = ["/opt/homebrew/opt/postgresql@17/bin/psql", "/opt/homebrew/bin/psql", "psql"];

function defaultLedgerQuery(sql, env = process.env) {
  const host = env.TIDE_PG_HOST || "127.0.0.1";
  const port = env.TIDE_PG_PORT || "5432";
  const db = env.TIDE_PG_DATABASE || "tide";
  const user = env.TIDE_PG_USER || os.userInfo().username;
  const args = ["-h", host, "-p", port, "-d", db, "-U", user, "-At", "-F", "\t", "-c", sql];
  for (const bin of DEFAULT_PSQL) {
    try {
      return execFileSync(bin, args, { encoding: "utf8", timeout: 8000, env: { ...env, PGPASSWORD: env.TIDE_PG_PASSWORD || env.PGPASSWORD || "" }, stdio: ["ignore", "pipe", "ignore"] });
    } catch (err) {
      if (err?.code === "ENOENT") continue;
      return "";
    }
  }
  return "";
}

const LEDGER_SQL = `SELECT change_id, status, count(*), COALESCE(SUM(CASE WHEN status='done' AND updated_at > (extract(epoch from now())*1000 - ${LEDGER_ETA_WINDOW_MS}) THEN 1 ELSE 0 END),0) FROM task_ledger WHERE change_id IS NOT NULL GROUP BY 1,2`;
const POOL_CONTROL_SQL = "SELECT change_id FROM pool_paused_changes UNION ALL SELECT change_id FROM pool_drained_changes";
// 真实在跑的 agent 会话（PG session_budget closed_at IS NULL）——`status: working`
// 只说明槽位有 claim + worker 进程活着；预算（小时窗/并发帽/池帽）拒绝时 worker
// 领卡后几秒就退出重领，槽位照样显示 working 却一个会话都没起。两者必须分开报。
const LIVE_SESSIONS_SQL = "SELECT COALESCE(agent,'?'), COALESCE(task_id,''), count(*) FROM session_budget WHERE closed_at IS NULL GROUP BY 1,2";
const BUDGET_REFUSALS_SQL = "SELECT reason, count(*) FROM session_budget_refusals WHERE at > (extract(epoch from now())*1000 - 900000) GROUP BY 1";
const BUDGET_REFUSALS_WINDOW_MIN = 15;
// 真实 running 卡（台账事实）。working 不能只看 claim / 进程在不在：worker 领到条目后
// 还要同步工作树、过卡级闸，期间没有 facet chat 回合；把它叫 working 会让看板显示满格
// 在跑而实际一个会话都没有。working 只认活跃 agent 进程，或有活 worker 时的台账/会话 running 卡。
const RUNNING_TASKS_SQL = "SELECT task_id, change_id, COALESCE(lease_owner,''), COALESCE(heartbeat_at,0), COALESCE(updated_at,0) FROM task_ledger WHERE status='running' ORDER BY updated_at DESC LIMIT 100";

/** PG 行 `agent\ttaskId\tcount` → 真实 live 会话（总数/按通道/在跑卡 id）。导出纯函数供单测。 */
export function parseLiveSessions(text) {
  const byHarness = {};
  const taskIds = new Set();
  let total = 0;
  for (const line of String(text ?? "").split("\n")) {
    if (!line.trim()) continue;
    const [agentRaw, taskIdRaw, countRaw] = line.split("\t");
    const n = Number(countRaw);
    if (!Number.isFinite(n) || n <= 0) continue;
    const agent = String(agentRaw ?? "").trim() || "?";
    const taskId = String(taskIdRaw ?? "").trim();
    byHarness[agent] = (byHarness[agent] ?? 0) + n;
    total += n;
    if (taskId) taskIds.add(taskId);
  }
  return { total, byHarness, taskIds };
}

/** PG 行 `reason\tcount` → 近 15 分钟预算拒绝（槽位空转的直接证据）。导出纯函数。 */
export function parseBudgetRefusals(text) {
  const byReason = {};
  let total = 0;
  for (const line of String(text ?? "").split("\n")) {
    if (!line.trim()) continue;
    const [reasonRaw, countRaw] = line.split("\t");
    const n = Number(countRaw);
    if (!Number.isFinite(n) || n <= 0) continue;
    const reason = String(reasonRaw ?? "").trim() || "unknown";
    byReason[reason] = (byReason[reason] ?? 0) + n;
    total += n;
  }
  return { windowMinutes: BUDGET_REFUSALS_WINDOW_MIN, total, byReason };
}

/** PG 行 `task_id\tchange_id\tlease_owner\theartbeat_at\tupdated_at` → running 卡列表。导出供单测。 */
export function parseRunningTasks(text) {
  const rows = [];
  for (const line of String(text ?? "").split("\n")) {
    if (!line.trim()) continue;
    const [taskId, changeId, leaseOwner, heartbeatAtRaw, updatedAtRaw] = line.split("\t");
    if (!taskId) continue;
    const heartbeatAt = Number(heartbeatAtRaw) || null;
    const updatedAt = Number(updatedAtRaw) || null;
    rows.push({
      taskId,
      changeId: changeId || null,
      leaseOwner: leaseOwner || null,
      heartbeatAt,
      updatedAt,
    });
  }
  return rows;
}

/** PG 行 `changeId\tstatus\tcount\tdone12h` → Map<changeId, stats>。导出的纯函数。 */
export function parseLedgerStats(text) {
  const stats = new Map();
  for (const line of String(text ?? "").split("\n")) {
    if (!line.trim()) continue;
    const [changeId, status, countRaw, done12hRaw] = line.split("\t");
    if (!changeId || !status) continue;
    const n = Number(countRaw) || 0;
    const done12h = Number(done12hRaw) || 0;
    if (!stats.has(changeId)) stats.set(changeId, { total: 0, done: 0, running: 0, queued: 0, blocked: 0, cancelled: 0, done12h: 0, completed: false });
    const s = stats.get(changeId);
    if (status === "cancelled") { s.cancelled += n; continue; }
    s.total += n;
    if (status === "done") { s.done += n; s.done12h += done12h; }
    else if (status === "running" || status === "leased" || status === "offered") s.running += n;
    else if (status === "queued" || status === "ready") s.queued += n;
    else if (status === "blocked" || status === "failed") s.blocked += n;
  }
  for (const s of stats.values()) s.completed = s.total > 0 && s.done === s.total;
  return stats;
}

function fmtEta(hours) {
  if (!Number.isFinite(hours)) return null;
  if (hours <= 0) return "0";
  if (hours < 1) return `${Math.max(1, Math.round(hours * 60))} 分钟`;
  if (hours < 24) return `${hours.toFixed(1)} 小时`;
  return `${(hours / 24).toFixed(1)} 天`;
}

/** 按蓝图聚合卡进度 + 近 12h 速率 → 预计完成时间。
 *  进度口径：
 *   · 卡：task_ledger 里该蓝图挂接 change 的非 cancelled 卡（done/total，blocked/failed 单列）
 *   · change：挂接 change 已归档（openspec archive）或台账卡全 done 记完成；
 *     没有台账卡且未归档的计入 changesUncarded（未建卡/未入账），不伪装成 done。
 *  ETA 只对「可推进卡」（queued/ready/running/leased/offered）按近 12h 实际完成卡数线性外推；
 *  blocked/failed 与未建卡 change 不计入 ETA，但在文案里明示。 */
export function buildBlueprintProgress({ index, ledgerStats, activeSlotsByBlueprint = new Map(), archivedChanges = new Set(), now = Date.now() }) {
  const archived = archivedChanges instanceof Set ? archivedChanges : new Set(archivedChanges ?? []);
  const list = [];
  for (const [name, bp] of index?.blueprints ?? []) {
    let total = 0;
    let done = 0;
    let running = 0;
    let queued = 0;
    let blocked = 0;
    let done12h = 0;
    let changesWithCards = 0;
    let changesArchived = 0;
    let changesDone = 0;
    let changesUncarded = 0;
    for (const c of bp.changes) {
      const s = ledgerStats?.get(c);
      const hasCards = Boolean(s && s.total > 0);
      const isArchived = archived.has(c);
      if (hasCards) {
        if (isArchived) {
          // change 已归档 = 已交付；台账里偶尔残留的 queued/failed 卡是归档后未清理的旧行，
          // 不能再算成“可推进/阻塞”，否则会出现「卡 3/4 但预计完成已全 done」的自相矛盾。
          total += s.done;
          done += s.done;
          done12h += s.done12h;
        } else {
          total += s.total;
          done += s.done;
          running += s.running;
          queued += s.queued;
          blocked += s.blocked;
          done12h += s.done12h;
        }
        changesWithCards += 1;
      }
      if (isArchived) changesArchived += 1;
      if (isArchived || (hasCards && s.completed)) changesDone += 1;
      if (!hasCards && !isArchived) changesUncarded += 1;
    }
    const activeSlots = activeSlotsByBlueprint.get(name) ?? 0;
    const remaining = Math.max(0, total - done);
    const actionable = queued + running;
    const ratePerHour = done12h / (LEDGER_ETA_WINDOW_MS / 3600000);
    const pendingChanges = Math.max(0, bp.changes.size - changesDone);
    const allChangesDone = bp.changes.size > 0 && pendingChanges === 0;
    const etaHours = allChangesDone ? 0 : remaining === 0 ? null : (actionable > 0 && ratePerHour > 0 ? actionable / ratePerHour : null);
    let etaText;
    if (bp.changes.size === 0) etaText = "未拆 change";
    else if (allChangesDone) etaText = total > 0 && remaining === 0 ? `全部完成（${changesDone}/${bp.changes.size} change 已完成）` : `全部 change 已完成（${changesDone}/${bp.changes.size}）`;
    else if (total === 0) etaText = `未建卡（${changesUncarded} 个 change 未派发${changesArchived ? `，已归档 ${changesArchived}` : ""}）`;
    else if (remaining === 0) etaText = changesUncarded > 0
      ? `已建卡全 done；还有 ${pendingChanges} 个 change 未完成（其中未建卡 ${changesUncarded} 个，未计入 ETA）`
      : `已建卡全 done；还有 ${pendingChanges} 个 change 未完成`;
    else if (actionable === 0) etaText = (blocked > 0 ? `仅剩 ${blocked} 卡阻塞` : "无待推进卡") + (changesUncarded > 0 ? `；${changesUncarded} change 未建卡` : "");
    else if (etaHours == null) etaText = `近12h 0 卡完成，无法估时（可推进 ${actionable} 卡${blocked > 0 ? `，另 ${blocked} 卡阻塞` : ""}${changesUncarded > 0 ? `，${changesUncarded} change 未建卡` : ""}）`;
    else etaText = `≈${fmtEta(etaHours)}（可推进 ${actionable} 卡，近12h完成 ${done12h} 卡${blocked > 0 ? `；另 ${blocked} 卡阻塞未计入` : ""}${changesUncarded > 0 ? `；${changesUncarded} change 未建卡未计入` : ""}）`;
    list.push({
      name, file: bp.file, stories: bp.storyCount, changes: bp.changes.size, changesWithCards, changesArchived, changesDone, changesUncarded,
      total, done, remaining, running, queued, blocked, actionable, activeSlots, done12h,
      ratePerHour: Number(ratePerHour.toFixed(2)), etaHours, etaText,
      updatedAt: now,
    });
  }
  list.sort((a, b) => b.activeSlots - a.activeSlots || b.running - a.running || b.remaining - a.remaining || b.total - a.total);
  return list;
}

// ── 座位编排与主快照 ────────────────────────────────────────────────────────

function seatNumberOf(slotId) {
  const m = /-(\d+)$/.exec(String(slotId ?? ""));
  return m ? Number(m[1]) : null;
}

export function readSlotsSnapshot({
  dispatchDir = path.join(os.homedir(), ".facet", "dispatch"),
  logPath = "/tmp/pull-slots.log",
  target = Number(process.env.TIDE_SLOT_TARGET || 18) || 18,
  now = Date.now(),
  ttlMs = SLOT_CLAIM_TTL_MS,
  exec = defaultExec,
  readTail = defaultReadTail,
  tailBytes = 2 * 1024 * 1024,
  aliveFn = isAlive,
  workers = null,
  psRows = null,
  blueprintIndex = null,
  blueprintDir = DEFAULT_BLUEPRINT_DIR,
  archiveDir = DEFAULT_ARCHIVE_DIR,
  archivedChanges = null,
  ledgerQuery = defaultLedgerQuery,
} = {}) {
  const claimsDir = path.join(dispatchDir, "pull-claims");
  const claimBySlot = new Map();
  if (existsSync(claimsDir)) {
    for (const f of readdirSync(claimsDir)) {
      let j = {};
      try { j = JSON.parse(readFileSync(path.join(claimsDir, f), "utf8")); } catch { continue; }
      const slot = String(j.slot ?? "").trim();
      if (!slot) continue;
      const at = Number(j.at) || 0;
      const prev = claimBySlot.get(slot);
      if (prev && prev.at >= at) continue; // keep newest claim per slot
      const { key, mode, change } = parseKey(f);
      const pid = Number(j.pid) || null;
      const alive = aliveFn(pid);
      const ageMs = at > 0 ? Math.max(0, now - at) : null;
      claimBySlot.set(slot, { slot, pid, alive, key, mode, change, at, ageMs, stale: ageMs != null && ageMs > ttlMs });
    }
  }

  let plan = { updatedAt: null, entries: [] };
  const planFile = path.join(dispatchDir, "pull-plan.json");
  try { if (existsSync(planFile)) plan = JSON.parse(readFileSync(planFile, "utf8")); } catch { /* ignore */ }

  const logText = readTail(logPath, tailBytes);
  const { perSlot, recentEvents } = parseSlotLog(logText);

  const rows = psRows ?? parsePsTable(exec("ps", ["-eo", "pid=,ppid=,args="]));
  const workerList = workers ?? (rows.length ? readWorkers(rows, exec) : []);
  const workersBySlot = new Map();
  for (const w of workerList) if (w.slot) workersBySlot.set(w.slot, w);
  const supervisors = exec("pgrep", ["-f", "tide-slot-supervisor.sh"]).split(/\s+/).filter(Boolean).length;

  // 全局在跑的 lane（含非槽位驱动的）→ 用于解释哪些计划条目不可领
  const inFlightChanges = new Set();
  for (const r of rows) {
    if (!/tide-run-backlog\.mjs/.test(r.args)) continue;
    const c = /--changes\s+(\S+)/.exec(r.args)?.[1];
    if (c) inFlightChanges.add(c);
  }

  // 认领文件不是唯一真相：旧版 worker 不续 heartbeat，长任务（>10min）的 claim 文件会被
  // 当成崩溃遗留清掉，但 tide-slot-worker 进程和它的 tide-run-backlog 子进程还活着。
  // 以 worker 的真实进程树补齐席位占用，避免看板把在干活的 10 个席位误报成 idle。
  const planRawEntries = Array.isArray(plan.entries) ? plan.entries : [];
  const workerProcInfoBySlot = new Map();
  const inferredBySlot = new Map();
  for (const w of workerList) {
    if (!w.slot) continue;
    const info = describeSlotProcess(w.pid, rows);
    workerProcInfoBySlot.set(w.slot, info);
    if (!info.laneChange) continue;
    const entryMode = planRawEntries.find((e) => (e.changeId ?? e.change) === info.laneChange)?.mode;
    const mode = info.laneMode || entryMode || "pool";
    inferredBySlot.set(w.slot, {
      slot: w.slot, pid: w.pid, alive: true, key: `${mode}|${info.laneChange}`,
      mode, change: info.laneChange, at: null, ageMs: null, stale: false, inferred: true, info,
    });
  }
  const effectiveBySlot = new Map(claimBySlot);
  for (const [slot, c] of inferredBySlot) if (!effectiveBySlot.has(slot)) effectiveBySlot.set(slot, c);

  // 台账统计 + 暂停/排空 + 真实会话（session_budget）
  let ledgerStats = new Map();
  let poolControl = new Set();
  let live = { total: 0, byHarness: {}, taskIds: new Set() };
  let budgetRefusals = { windowMinutes: BUDGET_REFUSALS_WINDOW_MIN, total: 0, byReason: {} };
  let runningTasks = [];
  try {
    const ledgerText = typeof ledgerQuery === "function" ? ledgerQuery(LEDGER_SQL) : "";
    ledgerStats = parseLedgerStats(ledgerText);
    const pcText = typeof ledgerQuery === "function" ? ledgerQuery(POOL_CONTROL_SQL) : "";
    poolControl = new Set(String(pcText ?? "").split("\n").map((x) => x.trim()).filter(Boolean));
    live = parseLiveSessions(typeof ledgerQuery === "function" ? ledgerQuery(LIVE_SESSIONS_SQL) : "");
    budgetRefusals = parseBudgetRefusals(typeof ledgerQuery === "function" ? ledgerQuery(BUDGET_REFUSALS_SQL) : "");
    runningTasks = parseRunningTasks(typeof ledgerQuery === "function" ? ledgerQuery(RUNNING_TASKS_SQL) : "");
  } catch { /* 台账不可读 → 蓝图进度仅按在跑槽位 */ }
  const runningTaskIds = new Set(runningTasks.map((r) => r.taskId).filter(Boolean));

  const bpIndex = blueprintIndex ?? loadBlueprintIndex({ dir: blueprintDir, now });
  const archivedSet = archivedChanges ?? loadArchivedChanges({
    dir: archiveDir,
    extraDirs: siblingRepoArchiveDirsOf(bpIndex, archiveDir),
    now,
  });

  // 计划逐条状态
  const claimedKeys = new Set([...effectiveBySlot.values()].map((c) => c.key));
  const planEntries = Array.isArray(plan.entries) ? plan.entries : [];
  const planWithStatus = planEntries.map((e) => {
    const changeId = e.changeId ?? e.change ?? null;
    const mode = e.mode ?? "pool";
    const key = `${mode}|${changeId}`;
    let entryStatus = "claimable";
    if (claimedKeys.has(key)) entryStatus = "claimed";
    else if (changeId && inFlightChanges.has(changeId)) entryStatus = "in-flight";
    else if (changeId && poolControl.has(changeId)) entryStatus = "paused";
    return { changeId, mode, key, redo: Boolean(e.redo), redoList: Array.isArray(e.redo) ? e.redo : [], priority: e.priority ?? null, status: entryStatus };
  });
  const planPreview = planWithStatus.slice(0, 40);
  const planDistinctChanges = new Set(planEntries.map((e) => e.changeId ?? e.change).filter(Boolean)).size;
  const planClaimed = planWithStatus.filter((e) => e.status === "claimed").length;
  const planInFlight = planWithStatus.filter((e) => e.status === "in-flight").length;
  const planPaused = planWithStatus.filter((e) => e.status === "paused").length;
  const claimableChangeIds = new Set(planWithStatus.filter((e) => e.status === "claimable" && e.changeId).map((e) => e.changeId));
  const claimableCount = claimableChangeIds.size;

  // 固定席位：以 worker 的 TIDE_SLOT_ID 后缀为准（1..N），重复席位顺延到缺失席位。
  // 旧 supervisor 曾给历史遗留 worker 发出重复席位号；直接按 seat 覆盖会把真实
  // 在跑的 worker 折叠掉，并在 8/11 等空位上凭空补出假 idle。
  const known = new Map();
  const overflowSlots = [];
  for (const w of workerList) {
    if (!w?.slot) continue;
    const n = seatNumberOf(w.slot);
    if (n && !known.has(n)) known.set(n, w.slot);
    else if (n) overflowSlots.push(w.slot);
  }
  const declaredSeats = [...workerList, ...effectiveBySlot.values()]
    .map((x) => seatNumberOf(x?.slot))
    .filter(Boolean);
  const maxSeat = Math.max(target, ...declaredSeats);
  for (const slot of overflowSlots) {
    for (let n = 1; n <= maxSeat; n += 1) {
      if (!known.has(n)) { known.set(n, slot); break; }
    }
  }
  for (const c of effectiveBySlot.values()) {
    const n = seatNumberOf(c.slot);
    if (n && !known.has(n)) known.set(n, c.slot);
  }
  let prefix = null;
  for (const s of known.values()) {
    const m = /^(.*-)\d+$/.exec(String(s));
    if (m) { prefix = m[1]; break; }
  }

  const idleSeats = Math.max(0, maxSeat - effectiveBySlot.size);
  let idleNote = "";
  if (idleSeats > 0) {
    if (planEntries.length === 0) idleNote = "计划为空：drive 还没发布下一拍";
    else if (claimableCount === 0) idleNote = `当前计划里没有可领的活：计划 ${planEntries.length} 条 / ${planDistinctChanges} 个 change（已领 ${planClaimed}、在跑 ${planInFlight}、暂停 ${planPaused}），其余同一 change 已在跑、暂停/排空或等待释放`;
    else idleNote = `当前计划里可领的活只有 ${claimableCount} 个 change（计划 ${planEntries.length} 条 / 去重 ${planDistinctChanges} 个 change：已领 ${planClaimed}、在跑 ${planInFlight}、暂停 ${planPaused}），空闲席位 ${idleSeats} 个——活不够分；累计 openspec change 多数在跑、等 merge/CI、阻塞或暂停，不在本拍可领计划里`;
  }

  const slots = [];
  const activeSlotsByBlueprint = new Map();
  const unassignedActiveByChange = new Map();
  let sharedActiveSlots = 0; // 同一席位挂多个蓝图时多算的份数，用于向用户解释分蓝图加总 > 在跑席位数
  for (let n = 1; n <= maxSeat; n += 1) {
    const slotId = known.get(n) ?? (prefix ? `${prefix}${n}` : null);
    const worker = slotId ? workersBySlot.get(slotId) ?? null : null;
    const claim = slotId ? effectiveBySlot.get(slotId) : null;
    if (!claim) {
      slots.push({
        seat: n, slot: slotId, status: "idle", pid: null, alive: false, workerPid: worker?.pid ?? null, workerAlive: Boolean(worker),
        mode: null, change: null, key: null,
        claimedAt: null, ageMs: null, priority: null, lastEvent: null, completions: 0, avgSecs: null, events: [],
        idleReason: planEntries.length === 0 ? "等 drive 发布计划" : claimableCount === 0 ? "无更多可领任务" : "活不够分，等下一轮",
      });
      continue;
    }
    const agg = perSlot.get(slotId);
    const info = worker
      ? (workerProcInfoBySlot.get(slotId) ?? describeSlotProcess(worker.pid, rows))
      : (claim.info ?? describeSlotProcess(claim.pid, rows));
    const hasLane = Boolean(info.laneChange);
    // 统计口径（2026-12-25 用户纠偏）：working 只认「真实在跑的 agent 回合/会话」：
    //   · 进程树里已有 facet chat（info.phase === "running" / taskPid 存在）
    //   · 或 PG session_budget 有该 taskId 的未关闭会话
    //   · 或 PG task_ledger 中该 taskId 为 running
    // 仅领到 claim、worker/tide-run-backlog 还在同步工作树（preparing/claimed）不算 working；
    // 过期且无活跃 lane 算 stale；claim 的 pid 死了且无 worker 算 dead。
    const hasLiveAgent = info.phase === "running" || Boolean(info.taskPid);
    const hasLiveWorker = Boolean(worker) || Boolean(claim.inferred) || claim.alive;
    // A running task_ledger row alone does NOT prove the slot is alive: a dead
    // claim pid with no worker leaves a stale running row behind. Only a real
    // agent process, or a live worker/session, can make the seat `working`;
    // otherwise a dead slot would still be counted occupied/working (spec:
    // 死槽位不算占用).
    const hasActiveTurn = hasLiveAgent
      || (hasLiveWorker && Boolean(info.taskId && (live.taskIds.has(info.taskId) || runningTaskIds.has(info.taskId))));
    let status;
    if (hasActiveTurn) status = "working";
    else if (worker && (hasLane || !claim.stale)) status = "preparing";
    else if (!hasLiveWorker) status = "dead";
    else if (claim.stale) status = "stale";
    else if (hasLane || info.phase === "preparing" || info.phase === "claimed" || claim.alive) status = "preparing";
    else status = "stale";
    const workerPid = worker?.pid ?? claim.pid;
    const planEntry = planEntries.find((e) => e.changeId === claim.change && (e.mode ?? "pool") === claim.mode);
    const stories = bpIndex?.changeToStories?.get(claim.change) ?? [];
    const story = stories[0] ?? null;
    if (status === "working") {
      const bpNames = [...new Set(stories.map((x) => x.blueprint).filter(Boolean))];
      if (bpNames.length === 0) {
        const u = unassignedActiveByChange.get(claim.change) ?? { changeId: claim.change, slots: 0 };
        u.slots += 1;
        unassignedActiveByChange.set(claim.change, u);
      } else {
        for (const bpName of bpNames) activeSlotsByBlueprint.set(bpName, (activeSlotsByBlueprint.get(bpName) ?? 0) + 1);
        if (bpNames.length > 1) sharedActiveSlots += bpNames.length - 1;
      }
    }
    const worktree = info.worktree;
    const notesPath = `openspec/changes/${claim.change}/notes/verify.md`;
    const notesExists = Boolean(worktree && existsSync(path.join(worktree, notesPath)));
    slots.push({
      seat: n,
      slot: slotId,
      status,
      pid: claim.pid,
      workerPid,
      alive: claim.alive,
      mode: claim.mode,
      change: claim.change,
      key: claim.key,
      claimedAt: claim.at || null,
      ageMs: claim.ageMs,
      stale: claim.stale,
      claimMissing: Boolean(claim.inferred),
      priority: planEntry?.priority ?? agg?.lastPriority ?? null,
      lastEvent: agg?.events?.length ? agg.events[agg.events.length - 1] : null,
      completions: agg?.completions ?? 0,
      avgSecs: agg && agg.completions > 0 ? Math.round(agg.totalSecs / agg.completions) : null,
      events: agg?.events ?? [],
      harness: info.harness,
      harnessCli: info.harnessCli,
      model: info.model,
      agent: info.agent,
      taskId: info.taskId,
      live: Boolean(info.taskId && live.taskIds.has(info.taskId)),
      taskPid: info.taskPid,
      stage: info.stage,
      stageLabel: info.stageLabel,
      wave: info.wave,
      branch: info.branch,
      worktree: worktree ?? null,
      repo: info.repo ?? planEntry?.repo ?? null,
      fleet: info.fleet,
      phase: info.phase,
      redo: info.redo,
      blueprint: story ? { name: story.blueprint, file: story.file, storyId: story.storyId, storyTitle: story.storyTitle } : null,
      verify: {
        openspecDir: `openspec/changes/${claim.change}/`,
        notesPath,
        notesExists,
        acceptance: info.acceptance ?? [],
        whitelist: info.whitelist ?? [],
        taskCmd: info.taskId ? `tide show ${info.taskId} --json` : null,
      },
    });
  }

  const blueprints = buildBlueprintProgress({ index: bpIndex, ledgerStats, activeSlotsByBlueprint, archivedChanges: archivedSet, now });
  const bpByName = new Map(blueprints.map((b) => [b.name, b]));
  for (const s of slots) {
    if (!s.blueprint) continue;
    const bp = bpByName.get(s.blueprint.name);
    s.blueprint.progress = bp ? `${bp.done}/${bp.total} 卡` : null;
    s.blueprint.changeProgress = bp ? `${bp.changesDone}/${bp.changes} change` : null;
    s.blueprint.etaText = bp ? bp.etaText : null;
  }

  const working = slots.filter((s) => s.status === "working").length;
  const preparing = slots.filter((s) => s.status === "preparing").length;
  const stale = slots.filter((s) => s.status === "stale").length;
  const dead = slots.filter((s) => s.status === "dead").length;
  const idle = slots.filter((s) => s.status === "idle").length;
  // 只有真实在跑的席位算 active（preparing 不冒充在跑）。
  const activeSeatCount = working;
  const unassignedActiveSlots = [...unassignedActiveByChange.values()].reduce((n, x) => n + x.slots, 0);
  const blueprintActive = {
    totalActiveSlots: activeSeatCount,
    assignedActiveSlots: Math.max(0, activeSeatCount - unassignedActiveSlots),
    unassignedActiveSlots,
    unassignedChanges: [...unassignedActiveByChange.values()].sort((a, b) => b.slots - a.slots || String(a.changeId).localeCompare(String(b.changeId))),
    sumByBlueprint: [...activeSlotsByBlueprint.values()].reduce((n, x) => n + x, 0),
    sharedActiveSlots: sharedActiveSlots,
  };
  return {
    ok: true,
    now,
    target,
    ttlMs,
    workers: workerList.length,
    working,
    preparing,
    // occupied = 仍占着席位的槽位（真在跑 + 启动中 + 过期未见活跃 lane）；dead 不算占用。
    occupied: working + preparing + stale,
    stale,
    dead,
    idle,
    supervisors,
    claims: effectiveBySlot.size,
    claimFiles: claimBySlot.size,
    queue: planEntries.length,
    claimable: claimableCount,
    // working 只认真实 agent 回合/会话/台账 running；preparing 是已领 claim 但尚未起回合。
    // liveSessions 是 PG session_budget 的真实未关闭会话，两者应能互相对账。
    liveSessions: { total: live.total, byHarness: live.byHarness, slotsLive: slots.filter((s) => s.live).length },
    runningTasks,
    budgetRefusals,
    planStats: { entries: planEntries.length, distinctChanges: planDistinctChanges, claimed: planClaimed, inFlight: planInFlight, paused: planPaused, claimable: claimableCount },
    idleNote,
    planUpdatedAt: plan.updatedAt ?? null,
    planPreview,
    slots,
    recentEvents,
    blueprints,
    blueprintActive,
  };
}