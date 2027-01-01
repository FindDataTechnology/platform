// ── Test ledger isolation helpers ───────────────────────────────────────────
//
// 2026-12-19 事故：launchd 把 `TIDE_PG_*` 注入每条 lane，测试 spawn 出来的 CLI
// 与进程内台账夹具都继承它，于是 `--db <tmp>/ledger.db` /
// `configureWaveLedgerDb(tmpFile)` 仍连到真实 `tide` 库（DROP COLUMN 事故 +
// 泄漏行复发）。这个零依赖小模块给测试两件套：
//   · cleanLedgerEnv(env)  —— 子进程 env 去掉 TIDE_PG_* / PG_* / *_DATABASE_URL
//   · tempLedgerDb(opts)   —— 临时 sqlite 台账夹具（目录 + 文件路径 + 清理）
// 只放 node 内置模块，脚本/测试都能安全 import。

import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const PG_ENV_PATTERNS = Object.freeze([
  /^TIDE_PG_/,
  /^PG_/,
  // libpq 的无下划线变量（PGHOSTADDR / PGPASSFILE / PGSERVICE / PGOPTIONS …）：
  // 它们全是 `PG` + 大写，同样能把子进程指到生产 PG。
  /^PG[A-Z0-9_]+$/,
  /_DATABASE_URL$/i,
]);

// 指向「这台机器生产台账文件」的 sqlite 路径变量：测试子进程不该继承。
const LEDGER_PATH_ENV_KEYS = Object.freeze(new Set(["TIDE_DB"]));

/** True when an env key selects / configures the production PG ledger. */
export function isPgLedgerEnvKey(key) {
  const k = String(key ?? "");
  return PG_ENV_PATTERNS.some((re) => re.test(k));
}

/**
 * Copy of `env` with every PG ledger variable removed: subprocesses spawned by
 * tests never inherit the production PG connection (or the production sqlite
 * path in `TIDE_DB`) from the lane shell.
 */
export function cleanLedgerEnv(env = process.env) {
  const out = {};
  for (const [k, v] of Object.entries(env ?? {})) {
    if (isPgLedgerEnvKey(k) || LEDGER_PATH_ENV_KEYS.has(k)) continue;
    out[k] = v;
  }
  return out;
}

/**
 * Fresh temp sqlite ledger fixture. Returns `{ dir, file, cleanup }`; callers
 * may rmSync(dir) themselves or call cleanup().
 */
export function tempLedgerDb({
  prefix = "tide-test-ledger-",
  filename = "ledger.db",
  root = os.tmpdir(),
} = {}) {
  const dir = fs.mkdtempSync(path.join(root, prefix));
  const file = path.join(dir, filename);
  const cleanup = () => {
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* best effort */ }
  };
  return { dir, file, cleanup };
}
