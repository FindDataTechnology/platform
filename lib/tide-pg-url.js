// ── PG connection string resolution for the tide ledger ─────────────────────
//
// 2026-12-19 实测根因：这里过去只认 `DAAS_DATABASE_URL` / `FD_OPEN_DATA_MCP_
// DATABASE_URL` / `PG_DATABASE_URL` 三个 **URL** 变量，但工作区根 `.env` 里只有
// 离散的 `PG_HOST` / `PG_PORT` / `PG_USER` / `PG_PASSWORD` / `PG_DATABASE`——
// 于是 `pgUrl()` 永远返回 null，整个泵静默走 SQLite（367MB、8.7 万事件、20+ 并发
// 写者），这正是长时间停摆的真正土壤。现在补上「离散变量拼 URL」这条路：
// 有 URL 用 URL，没有就用 PG_* 拼。
//
// 单独成模块（不依赖 better-sqlite3 / wave-ledger）：直连 SQLite 的那些 CLI
// 脚本（tide-inspect / tide-archive-sweep / tide.mjs findings 等）只想知道
// 「现在是不是 PG 后端」，不该为此把整个台账模块拖进来。

import path from "node:path";
import os from "node:os";
import fs from "node:fs";
import { fileURLToPath } from "node:url";

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

/**
 * Realpath-aware canonical form: resolves symlinks on the deepest existing
 * ancestor and re-appends the non-existing tail. `~/.facet/tide.db` may be a
 * symlink (or the repo lives under a symlinked dir); without this a symlinked
 * production ledger would look "non-default" and silently drop PG.
 */
function canonicalPath(p) {
  const abs = path.resolve(String(p));
  try {
    let cur = abs;
    const tail = [];
    while (!fs.existsSync(cur)) {
      const parent = path.dirname(cur);
      if (parent === cur) return abs;
      tail.unshift(path.basename(cur));
      cur = parent;
    }
    const real = fs.realpathSync.native ? fs.realpathSync.native(cur) : fs.realpathSync(cur);
    return tail.length ? path.join(real, ...tail) : real;
  } catch {
    return abs;
  }
}

/**
 * 测试/本地演练用的强制开关：TIDE_LEDGER_BACKEND=sqlite 时一律当无 PG。
 */
export function sqliteBackendForced(env = process.env) {
  return String(env?.TIDE_LEDGER_BACKEND ?? "").trim().toLowerCase() === "sqlite";
}

/** True when a path lives under the OS temp dir or /tmp aliases (test fixtures). */
export function isTemporaryLedgerPath(file) {
  if (!file) return false;
  const abs = canonicalPath(file);
  const tmpDirs = [
    canonicalPath(os.tmpdir()),
    canonicalPath("/tmp"),
    canonicalPath("/private/tmp"),
    canonicalPath("/var/tmp"),
  ];
  for (const dir of tmpDirs) {
    if (abs === dir) return true;
    const rel = path.relative(dir, abs);
    if (rel && !rel.startsWith(".." + path.sep) && rel !== ".." && !path.isAbsolute(rel)) return true;
  }
  return false;
}

/**
 * 是否是生产默认台账文件（`~/.facet/tide.db` / `$TIDE_DB` /
 * `$PLATFORM_DATA_DIR/.../tide.db` / `storeDir("data")/fleets.db`）。
 * 非默认路径 = 调用方显式给的 sqlite 路径（测试夹具 / `--db <tmp>`），
 * 它必须压过继承来的 `TIDE_PG_*` 环境（2026-12-19 测试误写生产库事故）。
 *
 * 2026-12-20: temp paths ALWAYS mean sqlite fixture, even when the test also
 * sets TIDE_DB / PLATFORM_DATA_DIR to that temp path (scripts/test-budget-*).
 * Before this, the env-derived defaults added the temp path to `defaults`, so
 * `isProductionDefaultLedgerFile` called it production and PG env won — unit
 * tests inserted hundreds of fake cards/sessions into the live ledger and the
 * pump dispatched them, eating 5-7 of 18 slots for hours.
 */
export function isProductionDefaultLedgerFile(file, env = process.env, { ignoreEnvDb = false } = {}) {
  if (!file) return false;
  const abs = canonicalPath(file);
  if (isTemporaryLedgerPath(abs)) return false;
  const defaults = new Set();
  const add = (p) => { if (p) defaults.add(canonicalPath(p)); };
  add(path.join(os.homedir(), ".facet", "tide.db"));
  if (!ignoreEnvDb && env?.TIDE_DB) add(env.TIDE_DB);
  if (env?.PLATFORM_DATA_DIR) {
    const base = canonicalPath(env.PLATFORM_DATA_DIR);
    add(path.join(base, "tide.db"));
    add(path.join(base, "data", "tide.db"));
    add(path.join(base, "fleets.db"));
    add(path.join(base, "data", "fleets.db"));
    // 规格口径：$PLATFORM_DATA_DIR/.../tide.db 都算生产默认台账。
    if (abs.startsWith(base + path.sep) && path.basename(abs) === "tide.db") return true;
  }
  // server.js 在 PLATFORM_DATA_DIR 未设时的 dev 默认（storeDir("data")/fleets.db）。
  add(path.join(REPO_ROOT, "data", "fleets.db"));
  return defaults.has(abs);
}

/**
 * PG URL to use for a db-path-taking CLI face (findings / admit hints / etc.).
 * Returns null when `file` is an explicit non-production sqlite path: such a
 * path MUST win over inherited TIDE_PG_* / PG_* env (2026-12-19 测试误写生产库).
 * Production-default file + PG env → the PG URL (线上行为不回归).
 */
export function pgUrlForLedgerFile(file, env = process.env) {
  if (!isProductionDefaultLedgerFile(file, env)) return null;
  return pgUrl(env);
}

/**
 * 本机共享的台账 PG 配置（`~/.facet/tide-pg.env`，KEY=VALUE；`TIDE_PG_ENV_FILE` 可覆盖）。
 *
 * 2026-12-24 实测：泵的 launchd plist 带着整组 TIDE_PG_*，交互 shell 没有 → 同一条
 * `tide status` 在终端里静默读 `~/.facet/tide.db`（冻结快照，看不到当天的波次），
 * 读出来的就是「tide 没在派新任务」。默认读面必须和泵读同一本活台账，所以真实进程
 * （env === process.env）在 env 里没有 PG 配置时回退读这份文件。
 */
export function tidePgEnvFile(env = process.env) {
  return env.TIDE_PG_ENV_FILE || path.join(os.homedir(), ".facet", "tide-pg.env");
}

let pgEnvFileCache = null; // { file, mtimeMs, vars }

/** 读 ~/.facet/tide-pg.env（KEY=VALUE）。不存在/读不了 → null。 */
export function readTidePgEnvFile(env = process.env) {
  const file = tidePgEnvFile(env);
  let stat = null;
  try { stat = fs.statSync(file); } catch { pgEnvFileCache = null; return null; }
  if (pgEnvFileCache && pgEnvFileCache.file === file && pgEnvFileCache.mtimeMs === stat.mtimeMs) {
    return pgEnvFileCache.vars;
  }
  try {
    const vars = {};
    for (const raw of fs.readFileSync(file, "utf8").split(/\r?\n/)) {
      const line = raw.trim();
      if (!line || line.startsWith("#")) continue;
      const eq = line.indexOf("=");
      if (eq <= 0) continue;
      const key = line.slice(0, eq).trim();
      if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(key)) continue;
      let val = line.slice(eq + 1).trim();
      if (val.length >= 2 && ((val[0] === '"' && val.endsWith('"')) || (val[0] === "'" && val.endsWith("'")))) {
        val = val.slice(1, -1);
      }
      vars[key] = val;
    }
    pgEnvFileCache = { file, mtimeMs: stat.mtimeMs, vars };
    return vars;
  } catch {
    return null;
  }
}

/**
 * 配置文件回退只许给真实进程、且只许在台账是生产默认位置时生效：
 * 显式 env 对象（测试夹具）与临时路径（`--db <tmp>` / TIDE_DB=tmp 的子进程）永远走 sqlite，
 * 不许被 ~/.facet 的文件拉回 PG（2026-12-19 测试误写生产库那一类事故）。
 */
function pgEnvFileAllowed(env) {
  if (env !== process.env) return false;
  if (env.TIDE_DB && !isProductionDefaultLedgerFile(env.TIDE_DB, env)) return false;
  if (env.PLATFORM_DATA_DIR && isTemporaryLedgerPath(env.PLATFORM_DATA_DIR)) return false;
  return true;
}

/**
 * 解析 PG 连接串；没有配置 PG 时返回 null（= 继续走 SQLite）。
 */
export function pgUrl(env = process.env) {
  if (sqliteBackendForced(env)) return null;
  // 2026-12-20: `node --test` child processes inherit the lane's TIDE_PG_* env.
  // Any test that forgets to pass a tmp ledger path would otherwise write
  // straight into the production ledger (lib/task-ledger.test.js generated 10
  // ghost tasks per run in the live PG). Force sqlite under the test runner
  // unless a test explicitly opts in with TIDE_ALLOW_PG_IN_TESTS=1.
  if (env.NODE_TEST_CONTEXT && String(env.TIDE_ALLOW_PG_IN_TESTS ?? "") !== "1") return null;
  // 2026-12-24 读面统一：交互 shell 没有泵 plist 里的 TIDE_PG_* → 回退读共享配置文件，
  // env 里的显式值仍然优先（`{...文件, ...env}`）。
  let e = env;
  if (pgEnvFileAllowed(env)) {
    const vars = readTidePgEnvFile(env);
    if (vars && Object.keys(vars).length) e = { ...vars, ...env };
  }
  const explicit = e.DAAS_DATABASE_URL
    || e.FD_OPEN_DATA_MCP_DATABASE_URL
    || e.PG_DATABASE_URL
    || e.TIDE_PG_URL
    || e.TIDE_PG_URI;
  if (explicit) return explicit;
  // TIDE_PG_* 优先于通用 PG_*：工作区根 .env 的 PG_DATABASE=fd_open_data 是**数据源
  // 仓库**，台账绝不能写进去（两套表的命名空间会混）。所以 tide 用独立的库名。
  const host = e.TIDE_PG_HOST || e.PG_HOST;
  const database = e.TIDE_PG_DATABASE || (e.TIDE_PG_HOST ? null : e.PG_DATABASE);
  if (!host || !database) return null;
  const port = e.TIDE_PG_PORT || e.PG_PORT || "5432";
  const user = e.TIDE_PG_USER || e.PG_USER || "";
  const pass = e.TIDE_PG_PASSWORD || e.PG_PASSWORD || "";
  const auth = user ? `${encodeURIComponent(user)}${pass ? `:${encodeURIComponent(pass)}` : ""}@` : "";
  return `postgresql://${auth}${host}:${port}/${database}`;
}

/** True when a PG ledger backend is configured (the default switch reads this). */
export function isPgBackend(env = process.env) {
  return Boolean(pgUrl(env));
}