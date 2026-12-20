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
