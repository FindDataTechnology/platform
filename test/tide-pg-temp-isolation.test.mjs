// 2026-12-20: temp-path test fixtures must never be classified as the production
// ledger just because TIDE_DB / PLATFORM_DATA_DIR point at that temp dir. The
// old classification made tests with inherited TIDE_PG_* write fake cards and
// sessions into the live tide ledger; the pump then dispatched those phantom
// changes and they consumed real slots.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { pathToFileURL } from "node:url";
import Database from "better-sqlite3";
import { isProductionDefaultLedgerFile, isTemporaryLedgerPath, pgUrl } from "../lib/tide-pg-url.js";
import { dispatchPlanPath } from "../facet/dispatch-plane.js";

const REPO = path.resolve(path.dirname(new URL(import.meta.url).pathname), "..");

test("temp paths stay non-production even when TIDE_DB / PLATFORM_DATA_DIR point there", () => {
  const { dir, file, cleanup } = mkdtempLedger();
  try {
    const env = {
      TIDE_PG_HOST: "127.0.0.1",
      TIDE_PG_PORT: "1",
      TIDE_PG_DATABASE: "tide",
      TIDE_DB: file,
      PLATFORM_DATA_DIR: dir,
    };
    assert.equal(isTemporaryLedgerPath(file), true);
    assert.equal(isProductionDefaultLedgerFile(file, env), false,
      "TIDE_DB=tmp/tide.db must not be classified as production default");
    assert.equal(isProductionDefaultLedgerFile(path.join(dir, "data", "tide.db"), env), false,
      "PLATFORM_DATA_DIR/tmp/.../tide.db must not be classified as production default");
  } finally {
    cleanup();
  }
});

test("configureWaveLedgerDb(temp) writes sqlite even with poisoned PG env (non-explicit call)", () => {
  const { dir, file, cleanup } = mkdtempLedger();
  try {
    const waveLedgerUrl = pathToFileURL(path.join(REPO, "lib", "wave-ledger.js")).href;
    const code = `
      import { configureWaveLedgerDb, createWave, ledgerUsesPg } from ${JSON.stringify(waveLedgerUrl)};
      configureWaveLedgerDb(${JSON.stringify(file)});
      if (ledgerUsesPg()) { console.error("PG backend chosen for temp ledger"); process.exit(13); }
      const w = createWave({ customId: "temp-isolation-wave", fleetId: "temp-isolation-fleet", capacity: 1 });
      if (!w?.waveId) { console.error("no wave created"); process.exit(14); }
      console.log("SQLITE_OK");
    `;
    const r = spawnSync(process.execPath, ["--input-type=module", "-e", code], {
      cwd: REPO,
      encoding: "utf8",
      timeout: 60_000,
      env: {
        ...process.env,
        TIDE_PG_HOST: "127.0.0.1",
        TIDE_PG_PORT: "1",
        TIDE_PG_DATABASE: "tide",
        TIDE_DB: file,
        PLATFORM_DATA_DIR: dir,
      },
    });
    assert.equal(r.status, 0, `status=${r.status}\nstdout=${r.stdout}\nstderr=${r.stderr}`);
    assert.match(r.stdout, /SQLITE_OK/);
    const db = new Database(file, { readonly: true });
    try {
      const row = db.prepare("SELECT wave_id FROM wave_ledger WHERE wave_id = ?").get("temp-isolation-wave");
      assert.equal(row?.wave_id, "temp-isolation-wave", "wave must land in the temp sqlite file");
    } finally {
      db.close();
    }
  } finally {
    cleanup();
  }
});

function mkdtempLedger() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "tide-pg-temp-isolation-"));
  return { dir, file: path.join(dir, "tide.db"), cleanup: () => fs.rmSync(dir, { recursive: true, force: true }) };
}

test("dispatchPlanPath: TIDE_DB=temp 的测试不得写生产 pull-plan.json", () => {
  const { dir, file, cleanup } = mkdtempLedger();
  try {
    const p = dispatchPlanPath({ env: { TIDE_DB: file } });
    assert.equal(p, path.join(dir, "dispatch", "pull-plan.json"));
    assert.equal(dispatchPlanPath({ env: { TIDE_DB: file, TIDE_PULL_PLAN: "/x/y.json" } }), "/x/y.json");
    assert.equal(dispatchPlanPath({ env: {} }), path.join(os.homedir(), ".facet", "dispatch", "pull-plan.json"));
  } finally {
    cleanup();
  }
});

test("pgUrl: node --test 子进程默认不连生产 PG（除非显式 TIDE_ALLOW_PG_IN_TESTS=1）", () => {
  const env = { NODE_TEST_CONTEXT: "child-v8", TIDE_PG_HOST: "127.0.0.1", TIDE_PG_PORT: "1", TIDE_PG_DATABASE: "tide" };
  assert.equal(pgUrl(env), null);
  assert.match(pgUrl({ ...env, TIDE_ALLOW_PG_IN_TESTS: "1" }), /^postgresql:\/\/127\.0\.0\.1:1\/tide$/);
});

// 2026-12-24 读面统一：泵 plist 有 TIDE_PG_*、交互 shell 没有 → 默认 `tide status`
// 静默读 ~/.facet/tide.db 冻结快照，读成「tide 没在派新任务」。真实进程在没有 PG env
// 时回退读 ~/.facet/tide-pg.env（TIDE_PG_ENV_FILE 可覆盖）；测试夹具/临时台账仍走 sqlite。
test("pgUrl: 真实进程无 TIDE_PG_* 时回退读 TIDE_PG_ENV_FILE 指向的配置文件；临时台账与显式 env 不受影响", () => {
  const { dir, file, cleanup } = mkdtempLedger();
  try {
    const envFile = path.join(dir, "tide-pg.env");
    fs.writeFileSync(envFile, "# shared ledger pg\nTIDE_PG_HOST=127.0.0.1\nTIDE_PG_PORT=1\nTIDE_PG_USER=u\nTIDE_PG_DATABASE=tide\n");
    const pgUrlModule = pathToFileURL(path.join(REPO, "lib", "tide-pg-url.js")).href;
    const code = `import { pgUrl, isPgBackend } from ${JSON.stringify(pgUrlModule)};
console.log(JSON.stringify({ url: pgUrl(), pg: isPgBackend() }));`;
    const base = { ...process.env };
    for (const k of Object.keys(base)) {
      if (/^(TIDE_PG_|NODE_TEST_|TIDE_DB$|TIDE_LEDGER_BACKEND$|TIDE_ALLOW_PG_IN_TESTS$|PLATFORM_DATA_DIR$)/.test(k)) delete base[k];
    }
    const run = (extra) => {
      const r = spawnSync(process.execPath, ["--input-type=module", "-e", code], {
        cwd: REPO, encoding: "utf8", timeout: 30_000, env: { ...base, TIDE_PG_ENV_FILE: envFile, ...extra },
      });
      assert.equal(r.status, 0, `status=${r.status}\nstdout=${r.stdout}\nstderr=${r.stderr}`);
      return JSON.parse(r.stdout.trim().split("\n").pop());
    };
    // 1) 真实进程、无 PG env、台账是生产默认位置 → 读文件，和泵同一本活台账。
    const fallback = run({});
    assert.equal(fallback.url, "postgresql://u@127.0.0.1:1/tide");
    assert.equal(fallback.pg, true);
    // 2) 临时台账（TIDE_DB=<tmp>）永远 sqlite：文件不许把它拉回 PG。
    const tempLedger = run({ TIDE_DB: file });
    assert.equal(tempLedger.url, null);
    assert.equal(tempLedger.pg, false);
    // 3) env 显式值压过文件。
    const override = run({ TIDE_PG_DATABASE: "other" });
    assert.equal(override.url, "postgresql://u@127.0.0.1:1/other");
    // 4) 进程内传 env 对象（非 process.env）不读文件：测试夹具口径不变。
    assert.equal(pgUrl({ TIDE_PG_ENV_FILE: envFile }), null);
  } finally {
    cleanup();
  }
});
