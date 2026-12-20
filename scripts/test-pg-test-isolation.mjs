// test-timeout: 170000
// ── tide-pg-test-isolation acceptance ───────────────────────────────────────
// Run: node --test scripts/test-pg-test-isolation.mjs
//
// 嵌套跑两条旧测试（node --test server/tide-task-plan.test.js 约 11s 本机）：
// CI unit-shard 的 per-case 默认 60s，在 8 分片并发的慢机上可能不够；
// 按仓内惯例在首行声明 test-timeout（文件预算仍为 unit-shard 的 180s）。
//
// 毒化 PG env（TIDE_PG_HOST=127.0.0.1 TIDE_PG_PORT=1 TIDE_PG_DATABASE=tide，
// 不可达且不写任何真实库）下证明三件事：
//   A1 旧测试仍走临时 sqlite 并全绿（runCli/freshDb 清 PG env + 显式 sqlite 压过 PG）
//   A2 显式 --db 走临时 sqlite；无 --db 仍解析 PG URL；TIDE_LEDGER_BACKEND=sqlite 关闭 PG
//   A3 破坏性 DDL 护栏纯函数 + 已接线到 PgSyncDatabase 执行入口
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath, pathToFileURL } from "node:url";
import Database from "better-sqlite3";

import { cleanLedgerEnv, tempLedgerDb } from "../lib/test-ledger-env.js";
import {
  pgUrl,
  isPgBackend,
  isProductionDefaultLedgerFile,
  pgUrlForLedgerFile,
} from "../lib/tide-pg-url.js";
import { flagValue, hasFlag } from "./tide.mjs";
import {
  PG_DESTRUCTIVE_SQL_REFUSED,
  assertDestructiveSqlAllowed,
  isDestructivePgSql,
  pgBridgeClose,
  pgBridgeFor,
  pgConnectionKey,
  pgDatabaseNameOf,
  shouldReusePgBridge,
} from "../lib/pg-sync.js";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const POISON = Object.freeze({
  TIDE_PG_HOST: "127.0.0.1",
  TIDE_PG_PORT: "1",
  TIDE_PG_DATABASE: "tide",
  TIDE_PG_USER: "",
  TIDE_PG_PASSWORD: "",
});

function poisonedEnv(extra = {}) {
  const env = cleanLedgerEnv(process.env);
  delete env.TIDE_DB;
  delete env.TIDE_LEDGER_BACKEND;
  delete env.TIDE_PG_URL;
  // Nested `node --test` children must be real test runners, not this runner's
  // own child workers (NODE_TEST_CONTEXT=child-v8 would skip running tests).
  for (const k of Object.keys(env)) {
    if (/^NODE_TEST_/.test(k)) delete env[k];
  }
  return { ...env, ...POISON, ...extra };
}

function tail(s, n = 6000) {
  const str = String(s ?? "");
  return str.length > n ? `…${str.slice(-n)}` : str;
}

function runChild(args, { env = poisonedEnv(), timeout = 240_000 } = {}) {
  return spawnSync(process.execPath, args, {
    cwd: REPO,
    encoding: "utf8",
    timeout,
    env,
    maxBuffer: 32 << 20,
  });
}

function sqliteTables(file) {
  const conn = new Database(file, { readonly: true });
  try {
    return conn.prepare("SELECT name FROM sqlite_master WHERE type='table'").all().map((r) => r.name);
  } finally {
    conn.close();
  }
}

/**
 * Copy the static import closure of lib/wave-ledger.js into a temp dir
 * (preserving repo-relative layout, symlinking node_modules) and optionally
 * apply ONE textual mutation to the copied wave-ledger.js. This is the real
 * mutation self-proof: the old PG-first `configureWaveLedgerDb` behavior is
 * materialized as code, not merely asserted about the current code.
 */
function copyLedgerClosure({ mutation = null } = {}) {
  const { dir, cleanup } = tempLedgerDb({ prefix: "tide-pg-iso-mutlib-", filename: ".keep" });
  try {
    const seen = new Set();
    const visit = (file) => {
      if (seen.has(file)) return;
      seen.add(file);
      const src = fs.readFileSync(file, "utf8");
      const re = /(?:from|import)\s*\(?\s*["']([^"']+)["']/g;
      let m = re.exec(src);
      while (m !== null) {
        const spec = m[1];
        if (spec.startsWith(".")) {
          const base = path.resolve(path.dirname(file), spec);
          const cand = [base, `${base}.js`, `${base}.mjs`, path.join(base, "index.js")]
            .find((p) => fs.existsSync(p) && fs.statSync(p).isFile());
          if (!cand) throw new Error(`unresolved relative import "${spec}" from ${file}`);
          visit(cand);
        }
        m = re.exec(src);
      }
    };
    visit(path.join(REPO, "lib", "wave-ledger.js"));
    for (const file of seen) {
      const dest = path.join(dir, path.relative(REPO, file));
      fs.mkdirSync(path.dirname(dest), { recursive: true });
      fs.copyFileSync(file, dest);
    }
    fs.symlinkSync(path.join(REPO, "node_modules"), path.join(dir, "node_modules"), "dir");
    if (mutation) {
      const target = path.join(dir, "lib", "wave-ledger.js");
      const src = fs.readFileSync(target, "utf8");
      if (!src.includes(mutation.from)) {
        throw new Error(`mutation anchor not found in wave-ledger.js: ${mutation.from}`);
      }
      fs.writeFileSync(target, src.replace(mutation.from, mutation.to));
    }
    return { dir, cleanup };
  } catch (e) {
    cleanup();
    throw e;
  }
}

// ── A1 毒化 PG env 下旧测试全绿 + 突变自证 ──────────────────────────────────

test("A1 毒化 PG env 下 server/tide-task-plan.test.js 全绿（临时 sqlite，不连 PG）", () => {
  const r = runChild(["--test", "server/tide-task-plan.test.js"]);
  assert.equal(r.status, 0, `status=${r.status}\nstdout=${tail(r.stdout)}\nstderr=${tail(r.stderr)}`);
  assert.match(r.stdout, /pass\s+[1-9]\d*/, `child must actually run tests: ${tail(r.stdout)}`);
});

test("A1 毒化 PG env 下 scripts/test-story-exemption-refusal.mjs 全绿（临时 sqlite，不连 PG）", () => {
  const r = runChild(["--test", "scripts/test-story-exemption-refusal.mjs"]);
  assert.equal(r.status, 0, `status=${r.status}\nstdout=${tail(r.stdout)}\nstderr=${tail(r.stderr)}`);
  assert.match(r.stdout, /pass\s+[1-9]\d*/, `child must actually run tests: ${tail(r.stdout)}`);
});

test("A1 突变自证：毒化 env 有 PG 目标，但显式临时 sqlite 路径压过 PG（旧行为会连 127.0.0.1:1 失败）", () => {
  const { file, cleanup } = tempLedgerDb({ prefix: "tide-pg-isolation-mut-", filename: "x.db" });
  try {
    const waveLedgerUrl = pathToFileURL(path.join(REPO, "lib", "wave-ledger.js")).href;
    const pgUrlUrl = pathToFileURL(path.join(REPO, "lib", "tide-pg-url.js")).href;
    const code = `
      import { configureWaveLedgerDb, createWave, getWaveDb, ledgerUsesPg } from ${JSON.stringify(waveLedgerUrl)};
      import { pgUrl } from ${JSON.stringify(pgUrlUrl)};
      if (!pgUrl()) { console.error("poison env not active: pgUrl() is null"); process.exit(12); }
      if (!ledgerUsesPg()) { console.error("poison env not active: ledgerUsesPg() already false"); process.exit(11); }
      configureWaveLedgerDb(${JSON.stringify(file)}, { explicit: true });
      if (ledgerUsesPg()) { console.error("PG backend still active on explicit sqlite path"); process.exit(13); }
      const db = getWaveDb();
      if (db.__pgUrl) { console.error("PG backend chosen on explicit sqlite path"); process.exit(13); }
      const w = createWave({ customId: "isolation-wave", fleetId: "isolation-fleet", capacity: 1 });
      if (!w?.waveId) { console.error("no wave created"); process.exit(14); }
      // scripts/tide-wave-sweep.mjs 等调用方不带 explicit 选项：非默认路径同样压过 PG。
      configureWaveLedgerDb(${JSON.stringify(file)});
      if (ledgerUsesPg()) { console.error("non-explicit temp sqlite path did not force sqlite"); process.exit(15); }
      console.log(JSON.stringify({ waveId: w.waveId }));
    `;
    const r = runChild(["--input-type=module", "-e", code], { timeout: 60_000 });
    assert.equal(r.status, 0, `status=${r.status} signal=${r.signal}\nstdout=${tail(r.stdout)}\nstderr=${tail(r.stderr)}`);
    const out = JSON.parse(r.stdout.trim().split("\n").pop());
    assert.equal(out.waveId, "isolation-wave");
    const conn = new Database(file, { readonly: true });
    try {
      const row = conn.prepare("SELECT wave_id FROM wave_ledger WHERE wave_id = ?").get("isolation-wave");
      assert.equal(row?.wave_id, "isolation-wave", "wave row must land in temp sqlite");
    } finally {
      conn.close();
    }
  } finally {
    cleanup();
  }
});

test("A1 突变自证（真还原旧行为）：PG 优先的 configureWaveLedgerDb 下，显式临时 sqlite 仍被判走 PG（判红）", () => {
  const { dir, cleanup } = copyLedgerClosure({
    mutation: {
      from: "if (pgUrl() && !explicitSqlite) {",
      to: "if (pgUrl()) {",
    },
  });
  const fixture = tempLedgerDb({ prefix: "tide-pg-isolation-mut-run-", filename: "x.db" });
  try {
    const waveLedgerUrl = pathToFileURL(path.join(dir, "lib", "wave-ledger.js")).href;
    const pgUrlUrl = pathToFileURL(path.join(dir, "lib", "tide-pg-url.js")).href;
    const code = `
      import { configureWaveLedgerDb, ledgerUsesPg } from ${JSON.stringify(waveLedgerUrl)};
      import { pgUrl } from ${JSON.stringify(pgUrlUrl)};
      if (!pgUrl()) { console.error("poison env not active: pgUrl() is null"); process.exit(12); }
      configureWaveLedgerDb(${JSON.stringify(fixture.file)}, { explicit: true });
      if (ledgerUsesPg()) { console.log("MUTATION_RED: PG backend still active"); process.exit(13); }
      console.log("MUTATION_GREEN"); process.exit(0);
    `;
    const r = runChild(["--input-type=module", "-e", code], { timeout: 60_000 });
    assert.equal(
      r.status,
      13,
      `old PG-first behavior must turn A1 red (exit 13), got status=${r.status}\nstdout=${tail(r.stdout)}\nstderr=${tail(r.stderr)}`,
    );
    assert.match(r.stdout, /MUTATION_RED/);
  } finally {
    fixture.cleanup();
    cleanup();
  }
});

test("A1 线上行为不回归：生产默认台账路径 + 毒化 PG env 仍走 PG；TIDE_LEDGER_BACKEND=sqlite 关闭 PG", () => {
  const waveLedgerUrl = pathToFileURL(path.join(REPO, "lib", "wave-ledger.js")).href;
  const pgCode = `
    import os from "node:os";
    import path from "node:path";
    import { configureWaveLedgerDb, ledgerUsesPg, getWaveDb } from ${JSON.stringify(waveLedgerUrl)};
    const homeDefault = path.join(os.homedir(), ".facet", "tide.db");
    configureWaveLedgerDb(homeDefault);
    if (!ledgerUsesPg()) { console.error("production default ledger dropped PG backend"); process.exit(21); }
    const db = getWaveDb();
    if (db.__pgUrl !== "postgresql://127.0.0.1:1/tide") { console.error("expected PG db, got " + String(db.__pgUrl)); process.exit(22); }
    console.log("PG_OK");
  `;
  const r = runChild(["--input-type=module", "-e", pgCode], { timeout: 60_000 });
  assert.equal(r.status, 0, `status=${r.status}\nstdout=${tail(r.stdout)}\nstderr=${tail(r.stderr)}`);
  assert.match(r.stdout, /PG_OK/);

  const forcedCode = `
    import os from "node:os";
    import path from "node:path";
    import { configureWaveLedgerDb, ledgerUsesPg } from ${JSON.stringify(waveLedgerUrl)};
    configureWaveLedgerDb(path.join(os.homedir(), ".facet", "tide.db"));
    if (ledgerUsesPg()) { console.error("TIDE_LEDGER_BACKEND=sqlite must disable PG"); process.exit(23); }
    console.log("SQLITE_FORCED_OK");
  `;
  const r2 = runChild(["--input-type=module", "-e", forcedCode], {
    env: poisonedEnv({ TIDE_LEDGER_BACKEND: "sqlite" }),
    timeout: 60_000,
  });
  assert.equal(r2.status, 0, `status=${r2.status}\nstdout=${tail(r2.stdout)}\nstderr=${tail(r2.stderr)}`);
  assert.match(r2.stdout, /SQLITE_FORCED_OK/);
});

// ── A2 显式 --db 走临时 sqlite；无 --db 仍走 PG；强制开关 ───────────────────

test("A2 pgUrl(): 无 --db 时毒化 env 仍返回 PG URL；TIDE_LEDGER_BACKEND=sqlite 返回 null", () => {
  const env = { ...POISON };
  assert.equal(pgUrl(env), "postgresql://127.0.0.1:1/tide");
  assert.equal(isPgBackend(env), true);
  assert.equal(pgUrl({ ...env, TIDE_LEDGER_BACKEND: "sqlite" }), null);
  assert.equal(isPgBackend({ ...env, TIDE_LEDGER_BACKEND: "sqlite" }), false);
  // 默认台账文件仍算生产默认（PG 分支不回归）；临时路径不算。
  assert.equal(isProductionDefaultLedgerFile(path.join(os.homedir(), ".facet", "tide.db"), env), true);
  assert.equal(isProductionDefaultLedgerFile(path.join(os.tmpdir(), "tide-pg-isolation-not-default.db"), env), false);
});

test("A2 pgUrlForLedgerFile: 生产默认路径才走 PG；显式临时路径与符号链接别名判定一致", () => {
  const env = { ...POISON };
  const homeDefault = path.join(os.homedir(), ".facet", "tide.db");
  assert.equal(pgUrlForLedgerFile(homeDefault, env), "postgresql://127.0.0.1:1/tide");
  assert.equal(pgUrlForLedgerFile(path.join(os.tmpdir(), "tide-isolation-x.db"), env), null);
  assert.equal(pgUrlForLedgerFile(homeDefault, { ...env, TIDE_LEDGER_BACKEND: "sqlite" }), null);
  // 符号链接目录：经 symlink 指到生产默认台账（home 下 ~/.facet/tide.db），
  // realpath 归一后仍判 default；同目录下的临时 sqlite 仍不误判。
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "tide-pg-isolation-link-"));
  try {
    const realDir = path.join(os.homedir(), ".facet");
    const realDefault = path.join(realDir, "tide.db");
    // CI runner 上 ~/.facet 不存在时 symlink 是悬空的：existsSync(link) 跟链失败，
    // canonicalPath 永远解不到别名（2026-12-21 CI 红）。悬空链接不是真实别名场景，
    // 让目标目录存在才符合测试意图。
    fs.mkdirSync(realDir, { recursive: true });
    const link = path.join(tmp, "link");
    fs.symlinkSync(realDir, link, "dir");
    const envWithDb = { ...POISON, TIDE_DB: realDefault };
    assert.equal(isProductionDefaultLedgerFile(realDefault, envWithDb), true);
    assert.equal(isProductionDefaultLedgerFile(path.join(link, "tide.db"), envWithDb), true);
    assert.equal(pgUrlForLedgerFile(path.join(link, "tide.db"), envWithDb), "postgresql://127.0.0.1:1/tide");
    assert.equal(isProductionDefaultLedgerFile(path.join(link, "other.db"), envWithDb), false);
    assert.equal(pgUrlForLedgerFile(path.join(link, "other.db"), envWithDb), null);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("A2 临时目录恒走 sqlite：即使 PLATFORM_DATA_DIR / TIDE_DB 指向 temp，也不得误连生产 PG", () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "tide-pg-isolation-pdd-"));
  try {
    const env = { ...POISON, PLATFORM_DATA_DIR: tmp };
    // 2026-12-20: temp 路径一律 sqlite（test-budget-* 曾用 tmp/tide.db 触发真实 PG 写入）。
    for (const p of [
      path.join(tmp, "tide.db"),
      path.join(tmp, "data", "tide.db"),
      path.join(tmp, "fleets.db"),
      path.join(tmp, "data", "fleets.db"),
    ]) {
      assert.equal(isProductionDefaultLedgerFile(p, env), false, p);
      assert.equal(pgUrlForLedgerFile(p, env), null, p);
    }
    const tempFile = path.join(tmp, "scratch", "x.db");
    assert.equal(isProductionDefaultLedgerFile(tempFile, env), false);
    assert.equal(pgUrlForLedgerFile(tempFile, env), null);
    // TIDE_DB 指向 temp 同样只算 sqlite 夹具。
    const envWithDb = { ...env, TIDE_DB: path.join(tmp, "custom-ledger.db") };
    assert.equal(isProductionDefaultLedgerFile(envWithDb.TIDE_DB, envWithDb), false);
    assert.equal(pgUrlForLedgerFile(envWithDb.TIDE_DB, envWithDb), null);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("A2 毒化 env 下 tide.mjs --db <tmp>/x.db list --all --json 成功且临时 sqlite 落表", () => {
  const { file, cleanup } = tempLedgerDb({ prefix: "tide-pg-isolation-cli-", filename: "x.db" });
  try {
    const r = runChild(["scripts/tide.mjs", "--db", file, "list", "--all", "--json"], { timeout: 120_000 });
    assert.equal(r.status, 0, `status=${r.status}\nstdout=${tail(r.stdout)}\nstderr=${tail(r.stderr)}`);
    const start = r.stdout.indexOf("{");
    assert.ok(start >= 0, `no JSON in stdout: ${tail(r.stdout)}`);
    const out = JSON.parse(r.stdout.slice(start));
    assert.equal(out.db, path.resolve(file));
    assert.deepEqual(out.waves, []);
    assert.equal(fs.existsSync(file), true, "temp sqlite file must exist");
    const tables = sqliteTables(file);
    assert.ok(tables.includes("wave_ledger"), `wave_ledger table missing: ${tables.join(",")}`);
    assert.ok(tables.includes("task_ledger"), `task_ledger table missing: ${tables.join(",")}`);
  } finally {
    cleanup();
  }
});

test("A2 毒化 env 下 tide.mjs --db=<tmp>/y.db 等号写法同样走临时 sqlite", () => {
  const { file, cleanup } = tempLedgerDb({ prefix: "tide-pg-isolation-cli-eq-", filename: "y.db" });
  try {
    const r = runChild(["scripts/tide.mjs", `--db=${file}`, "list", "--all", "--json"], { timeout: 120_000 });
    assert.equal(r.status, 0, `status=${r.status}\nstdout=${tail(r.stdout)}\nstderr=${tail(r.stderr)}`);
    const start = r.stdout.indexOf("{");
    assert.ok(start >= 0, `no JSON in stdout: ${tail(r.stdout)}`);
    const out = JSON.parse(r.stdout.slice(start));
    assert.equal(out.db, path.resolve(file));
    assert.deepEqual(out.waves, []);
    assert.equal(fs.existsSync(file), true, "temp sqlite file must exist");
    const tables = sqliteTables(file);
    assert.ok(tables.includes("wave_ledger"), `wave_ledger table missing: ${tables.join(",")}`);
    assert.ok(tables.includes("task_ledger"), `task_ledger table missing: ${tables.join(",")}`);
  } finally {
    cleanup();
  }
});

test("A2 毒化 env 下 tide.mjs list --db=<tmp>（子命令后等号写法）同样走临时 sqlite", () => {
  const { file, cleanup } = tempLedgerDb({ prefix: "tide-pg-isolation-cli-tail-eq-", filename: "z.db" });
  try {
    const r = runChild(["scripts/tide.mjs", "list", `--db=${file}`, "--all", "--json"], { timeout: 120_000 });
    assert.equal(r.status, 0, `status=${r.status}\nstdout=${tail(r.stdout)}\nstderr=${tail(r.stderr)}`);
    const start = r.stdout.indexOf("{");
    assert.ok(start >= 0, `no JSON in stdout: ${tail(r.stdout)}`);
    const out = JSON.parse(r.stdout.slice(start));
    assert.equal(out.db, path.resolve(file));
    assert.deepEqual(out.waves, []);
    assert.ok(sqliteTables(file).includes("wave_ledger"), "wave_ledger table missing");
  } finally {
    cleanup();
  }
});

test("A2 flagValue/hasFlag 同时认 --db <path> 与 --db=<path>；悬空/空值回退 fallback", () => {
  assert.equal(flagValue(["list", "--db", "/tmp/a.db"], "db"), "/tmp/a.db");
  assert.equal(flagValue(["list", "--db=/tmp/b.db"], "db"), "/tmp/b.db");
  assert.equal(flagValue(["list"], "db", "fallback"), "fallback");
  // 悬空 flag 不能把下一个选项吞成路径（`tide list --db --json`）。
  assert.equal(flagValue(["list", "--db", "--json"], "db", "fallback"), "fallback");
  assert.equal(flagValue(["list", "--db"], "db", "fallback"), "fallback");
  assert.equal(flagValue(["list", "--db="], "db", "fallback"), "fallback");
  assert.equal(hasFlag(["list", "--db", "/tmp/a.db"], "db"), true);
  assert.equal(hasFlag(["list", "--db=/tmp/b.db"], "db"), true);
  assert.equal(hasFlag(["list"], "db"), false);
});

test("A2 毒化 env 下 findings 直连面 --db=<tmp> 走 sqlite3，不连 PG（旧 isPgBackend 会打 PG）", () => {
  const { file, cleanup } = tempLedgerDb({ prefix: "tide-pg-isolation-findings-", filename: "f.db" });
  try {
    const conn = new Database(file);
    conn.exec("CREATE TABLE wave_events (id INTEGER PRIMARY KEY AUTOINCREMENT, wave_id TEXT, kind TEXT, detail TEXT, at INTEGER)");
    conn.close();
    const r = runChild(["scripts/tide.mjs", "findings", "list", "--json", `--db=${file}`], { timeout: 60_000 });
    assert.equal(r.status, 0, `status=${r.status}\nstdout=${tail(r.stdout)}\nstderr=${tail(r.stderr)}`);
    const start = r.stdout.indexOf("{");
    assert.ok(start >= 0, `no JSON in stdout: ${tail(r.stdout)}`);
    const out = JSON.parse(r.stdout.slice(start));
    assert.equal(out.db, path.resolve(file));
    assert.equal(out.count, 0);
    assert.deepEqual(out.findings, []);
  } finally {
    cleanup();
  }
});

test("A2 cleanLedgerEnv 去掉 TIDE_PG_* / PG_* / *_DATABASE_URL / libpq PG* / TIDE_DB，其余保留", () => {
  const cleaned = cleanLedgerEnv({
    PATH: "/bin",
    USER: "tester",
    TIDE_PG_HOST: "127.0.0.1",
    TIDE_PG_PORT: "5432",
    TIDE_PG_DATABASE: "tide",
    TIDE_PG_ALLOW_DESTRUCTIVE: "1",
    PG_HOST: "h",
    PG_DATABASE: "d",
    PGPASSWORD: "secret",
    PGHOSTADDR: "10.0.0.9",
    PGPASSFILE: ["", "Users", "x", ".pgpass"].join("/"),
    PGSERVICE: "prod",
    PGOPTIONS: "-c search_path=public",
    PGSSLMODE: "require",
    DAAS_DATABASE_URL: "postgresql://x/y",
    FD_OPEN_DATA_MCP_DATABASE_URL: "postgresql://x/z",
    PG_DATABASE_URL: "postgresql://x/w",
    TIDE_DB: ["", "Users", "x", ".facet", "tide.db"].join("/"),
    KEEP_ME: "1",
  });
  assert.deepEqual(cleaned, { PATH: "/bin", USER: "tester", KEEP_ME: "1" });
});

// ── A3 破坏性 DDL 护栏 ─────────────────────────────────────────────────────

test("A3 生产库名 + DROP COLUMN 未设放行 env → 抛错且不执行（含执行入口接线）", () => {
  const url = "postgresql://user@127.0.0.1:5432/tide";
  assert.equal(pgDatabaseNameOf(url), "tide");
  assert.equal(pgDatabaseNameOf("postgresql://user@host:5432/tide?sslmode=disable"), "tide");
  assert.equal(isDestructivePgSql("ALTER TABLE task_ledger DROP COLUMN kind"), true);
  assert.equal(isDestructivePgSql("ALTER TABLE task_ledger ADD COLUMN IF NOT EXISTS foo text"), false);
  assert.equal(isDestructivePgSql("drop table if exists task_ledger"), true);
  assert.equal(isDestructivePgSql("alter table task_ledger\n  drop column kind"), true);
  assert.equal(isDestructivePgSql("-- DROP TABLE task_ledger\nSELECT 1"), false);
  // Dollar-quoted 函数体/DO 块里的文本是数据，不是破坏性语句（不能误拦安全迁移）。
  assert.equal(isDestructivePgSql("DO $$ BEGIN DROP TABLE task_ledger; END $$"), false);
  assert.equal(isDestructivePgSql("CREATE FUNCTION f() RETURNS void AS $body$ BEGIN TRUNCATE task_ledger; END $body$ LANGUAGE plpgsql"), false);
  assert.equal(isDestructivePgSql("SELECT $1, $$ DROP COLUMN kind $$"), false);
  // 但 dollar-quote 之外的真 DROP 仍必须被拦。
  assert.equal(isDestructivePgSql("SELECT $$x$$; DROP TABLE task_ledger"), true);

  for (const sql of [
    "ALTER TABLE task_ledger DROP COLUMN kind",
    "DROP TABLE task_ledger",
    "DROP TABLE IF EXISTS task_ledger",
    "TRUNCATE TABLE task_ledger",
  ]) {
    assert.throws(
      () => assertDestructiveSqlAllowed(sql, url, {}),
      (e) => e.code === PG_DESTRUCTIVE_SQL_REFUSED && /tide/.test(e.message),
      sql,
    );
  }

  // 已接线到执行入口：PgSyncDatabase 在任何 worker/连接之前拒绝该语句。
  //
  // 两条硬要求（2026-12-20 实测）：
  // ① 端点必须**不可达**。本机 127.0.0.1:5432 上跑着真实 PG；护栏一旦被回退，
  //    旧写法会真的去拨号生产库 `tide`（正是 2026-12-19 事故现场）。端口 1
  //    拒绝连接，全程不碰任何真实库。
  // ② 断言必须跑在**带 deadline 的子进程**里。syncCall 是主线程 Atomics 阻塞，
  //    护栏缺失时 `node:test` 的 timeout 打不断它 —— 实测整文件挂 89s 才被判红。
  //    子进程被杀 → 20s 内明确变红，不拖垮 unit-shard 的 per-case 预算。
  const unreachableUrl = "postgresql://user@127.0.0.1:1/tide";
  assert.equal(pgDatabaseNameOf(unreachableUrl), "tide", "unreachable fixture must keep the production db name");
  const pgSyncUrl = pathToFileURL(path.join(REPO, "lib", "pg-sync.js")).href;
  const wiredCode = `
    import { PgSyncDatabase } from ${JSON.stringify(pgSyncUrl)};
    const db = new PgSyncDatabase(${JSON.stringify(unreachableUrl)});
    const codeOf = (fn) => { try { fn(); return "NO_THROW"; } catch (e) { return String((e && e.code) || "NO_CODE"); } };
    const drop = codeOf(() => db.prepare("ALTER TABLE task_ledger DROP COLUMN kind").run());
    const truncate = codeOf(() => db.exec("TRUNCATE task_ledger"));
    if (drop !== "PG_DESTRUCTIVE_SQL_REFUSED") { console.error("drop code=" + drop); process.exit(31); }
    if (truncate !== "PG_DESTRUCTIVE_SQL_REFUSED") { console.error("truncate code=" + truncate); process.exit(32); }
    console.log("WIRED_OK");
  `;
  // Outer shell 若带了 TIDE_PG_ALLOW_DESTRUCTIVE=1，guard 会按设计放行 ——
  // 本用例测的是「未设放行 env」的分支，子进程 env 里明确摘掉它。
  const wiringEnv = cleanLedgerEnv(process.env);
  delete wiringEnv.TIDE_PG_ALLOW_DESTRUCTIVE;
  const wired = runChild(["--input-type=module", "-e", wiredCode], { env: wiringEnv, timeout: 20_000 });
  assert.equal(
    wired.status,
    0,
    `guard must be wired into PgSyncDatabase before any bridge/connection (status=${wired.status} signal=${wired.signal})\n`
    + `stdout=${tail(wired.stdout)}\nstderr=${tail(wired.stderr)}`,
  );
  assert.match(wired.stdout, /WIRED_OK/);
});

test("A3 词法边界：嵌套块注释 / E'' 转义 / 双引号标识符不误判；标准字符串的 \\' 不开洞", () => {
  // PostgreSQL 块注释可嵌套：外层注释里的 DROP TABLE 是注释文本，不是语句。
  assert.equal(isDestructivePgSql("/* outer /* inner */ DROP TABLE task_ledger; */ SELECT 1"), false);
  // 嵌套注释结束后真实出现的 DROP 仍必须被拦。
  assert.equal(isDestructivePgSql("/* a /* b */ c */ DROP TABLE task_ledger"), true);
  // E'' 转义字符串里的 DROP TABLE 是数据（旧词法器在 \' 处提前收尾会误拦）。
  assert.equal(isDestructivePgSql("SELECT E'it\\'s DROP TABLE task_ledger'"), false);
  // 标准字符串（standard_conforming_strings=on）里 \' 不是转义：字面量在 \' 处结束，
  // 后面的 DROP TABLE 是真实语句，必须仍被拦（不能靠「凡是 \' 都当转义」开洞）。
  assert.equal(isDestructivePgSql("SELECT 'a\\'; DROP TABLE task_ledger; --'"), true);
  // 双引号标识符里的关键字是名字，不是 SQL。
  assert.equal(isDestructivePgSql('ALTER TABLE task_ledger ADD COLUMN "drop table" text'), false);
  assert.equal(isDestructivePgSql('DROP TABLE "task_ledger"'), true);
});

test("A3 库名 _test 或 TIDE_PG_ALLOW_DESTRUCTIVE=1 放行；ADD COLUMN IF NOT EXISTS 恒放行", () => {
  const url = "postgresql://user@127.0.0.1:5432/tide";
  assert.doesNotThrow(() =>
    assertDestructiveSqlAllowed("ALTER TABLE task_ledger DROP COLUMN kind", "postgresql://user@127.0.0.1:5432/tide_test", {}));
  assert.doesNotThrow(() =>
    assertDestructiveSqlAllowed("DROP TABLE IF EXISTS task_ledger", "postgresql://user@127.0.0.1:5432/tide_test?sslmode=disable", {}));
  assert.doesNotThrow(() =>
    assertDestructiveSqlAllowed("ALTER TABLE task_ledger DROP COLUMN kind", url, { TIDE_PG_ALLOW_DESTRUCTIVE: "1" }));
  assert.doesNotThrow(() =>
    assertDestructiveSqlAllowed("ALTER TABLE task_ledger ADD COLUMN IF NOT EXISTS foo text", url, {}));
  assert.doesNotThrow(() =>
    assertDestructiveSqlAllowed("SELECT id FROM task_ledger WHERE note = 'DROP TABLE x'", url, {}));
  assert.doesNotThrow(() =>
    assertDestructiveSqlAllowed("INSERT INTO task_ledger (task_id) VALUES ('truncate me')", url, {}));
});

// ── A3+ 桥与守卫必须同源：判定落哪条库，语句就得落哪条连接 ──────────────
//
// 2026-12-20 实测缺口：pg-sync 的 worker 是进程级单例且**不看连接串**——
// 先连 A 库、再给 B 库（如 `tide_test`）执行语句，守卫按 B 的 URL 放行，
// 语句却落在 A 的连接上。于是「DROP 只在 _test 库放行」在换过连接的进程里
// 不成立：`tide_test` 上过了守卫的破坏性 DDL 能打到生产 `tide`。
// 修复口径：桥按目标（host/port/db/user/password/params）标识复用，换目标即换桥。
test("A3+ 桥按目标复用：同一连接串的不同写法共桥，换库必换桥（守卫判定与落地连接同源）", async () => {
  // 纯函数面：key 折叠「同一目标的不同写法」，区分「不同目标」。
  assert.equal(
    pgConnectionKey("postgresql://u@h:5432/tide?sslmode=disable&application_name=x"),
    pgConnectionKey("postgres://u@h/tide?application_name=x&sslmode=disable"),
    "同一目标（协议别名 / 默认端口 / 参数顺序）必须折叠成一个键",
  );
  assert.notEqual(pgConnectionKey("postgresql://u@h/tide"), pgConnectionKey("postgresql://u@h/tide_test"));
  assert.notEqual(pgConnectionKey("postgresql://u@h1/tide"), pgConnectionKey("postgresql://u@h2/tide"));
  assert.notEqual(pgConnectionKey("postgresql://u@h:5432/tide"), pgConnectionKey("postgresql://u@h:5433/tide"));
  assert.notEqual(pgConnectionKey("postgresql://u@h/tide"), pgConnectionKey("postgresql://u:pw@h/tide"));
  // 解析不了的 DSN 只按原文认：不同写法一律重建（宁可多起一条桥，不可串库）。
  assert.equal(pgConnectionKey("host=x dbname=tide"), "raw|host=x dbname=tide");
  assert.equal(pgConnectionKey(""), "");
  assert.equal(shouldReusePgBridge(null, "k"), false);
  assert.equal(shouldReusePgBridge(undefined, "k"), false);
  assert.equal(shouldReusePgBridge("k", "k"), true);
  assert.equal(shouldReusePgBridge("tide", "tide_test"), false);

  // 行为面：占位「PG」是 127.0.0.1 上一个只 accept、从不回数据的 TCP server ——
  // worker 的 connect 会一直挂着，桥因此存活，才能观测「到底复不复用同一个 worker」。
  // 全程不碰任何真实库（本机 5432 上的生产 PG 一次都不拨号）。
  const net = await import("node:net");
  const sockets = new Set();
  const server = net.createServer((s) => {
    sockets.add(s);
    s.on("close", () => sockets.delete(s));
    s.on("error", () => sockets.delete(s));
  });
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  const { port } = server.address();
  try {
    const tideUrl = `postgresql://u@127.0.0.1:${port}/tide`;
    const a = pgBridgeFor(tideUrl);
    assert.equal(a.reused, false);
    const same = pgBridgeFor(`postgres://u@127.0.0.1:${port}/tide`);
    assert.equal(same.reused, true, "同一目标必须复用已建立的桥（否则每次 env 重读都重起 worker）");
    assert.equal(same.worker, a.worker);

    const other = pgBridgeFor(`postgresql://u@127.0.0.1:${port}/tide_test`);
    assert.equal(other.reused, false, "换库必须换桥：_test 上的语句不能落在 tide 的连接上");
    assert.notEqual(other.worker, a.worker);
    assert.notEqual(other.sab, a.sab);
  } finally {
    pgBridgeClose();
    for (const s of sockets) s.destroy();
    await new Promise((resolve) => server.close(resolve));
  }
});