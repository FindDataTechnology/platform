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
  const explicit = env.DAAS_DATABASE_URL
    || env.FD_OPEN_DATA_MCP_DATABASE_URL
    || env.PG_DATABASE_URL
    || env.TIDE_PG_URL
    || env.TIDE_PG_URI;
  if (explicit) return explicit;
  // TIDE_PG_* 优先于通用 PG_*：工作区根 .env 的 PG_DATABASE=fd_open_data 是**数据源
  // 仓库**，台账绝不能写进去（两套表的命名空间会混）。所以 tide 用独立的库名。
  const host = env.TIDE_PG_HOST || env.PG_HOST;
  const database = env.TIDE_PG_DATABASE || (env.TIDE_PG_HOST ? null : env.PG_DATABASE);
  if (!host || !database) return null;
  const port = env.TIDE_PG_PORT || env.PG_PORT || "5432";
  const user = env.TIDE_PG_USER || env.PG_USER || "";
  const pass = env.TIDE_PG_PASSWORD || env.PG_PASSWORD || "";
  const auth = user ? `${encodeURIComponent(user)}${pass ? `:${encodeURIComponent(pass)}` : ""}@` : "";
  return `postgresql://${auth}${host}:${port}/${database}`;
}

/** True when a PG ledger backend is configured (the default switch reads this). */
export function isPgBackend(env = process.env) {
  return Boolean(pgUrl(env));
}