// Guard for the PostgreSQL lane list (scripts/unit-pg-lane.json).
// Run: node --test scripts/test-pg-lane-manifest.mjs
//
// The lane is only a gate if the list stays honest: a typo'd path, a deleted
// suite, a duplicate, or a suite that by construction cannot run on PG would
// each turn "the lane is green" into a smaller lane. These cases pin that, and
// pin the pure helpers the runner depends on (admin URI, per-suite DB URI, the
// child env that actually forces PG on).

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { adminUriFor, checkManifest, childEnvFor, dbUriFor, laneDbName, loadManifest, REPO } from "./unit-pg-lane.mjs";
import { runnableFiles } from "./unit-shard.mjs";

// A suite that builds its own SQLite file or asserts SQLite catalog tables
// cannot run under PLATFORM_ALLOW_PG_IN_TESTS=1 by design — listing one would
// redden the lane for a framework detail, not for PG compatibility.
// NOTE: `PRAGMA table_info(t)` is deliberately NOT on this list — the PG bridge
// translates it to information_schema.columns (lib/pg-sync.js TABLE_INFO_RE),
// so a suite that introspects columns that way still runs on PG.
const SQLITE_ONLY_MARKERS = [
  { name: "sqlite_master", re: /sqlite_master/ },
  { name: "better-sqlite3 handle", re: /\bnew Database\(/ },
  { name: "createFleetDatabase({ file })", re: /createFleetDatabase\(\s*\{[^}]*\bfile\s*:/m },
];

test("车道清单与可跑全集自洽（无笔误、无重复、无同时被排除）", () => {
  const manifest = loadManifest();
  const { files } = runnableFiles();
  const problems = checkManifest(manifest, files);
  assert.deepEqual(problems, []);
  assert.ok(manifest.suites.length >= 20, `lane shrank to ${manifest.suites.length} suites — that is a silent skip, not a curated list`);
});

test("车道里的套件都不是 SQLite 专属夹具", () => {
  const manifest = loadManifest();
  for (const f of manifest.suites) {
    const src = readFileSync(path.join(REPO, f), "utf8");
    for (const m of SQLITE_ONLY_MARKERS) {
      assert.ok(!m.re.test(src), `${f} uses ${m.name} — it cannot be a PG-lane suite (move it to excluded with the reason)`);
    }
  }
});

test("list 的坏形状会被 checkManifest 抓住（红色路径可达）", () => {
  const clean = { suites: ["a.mjs", "b.mjs"], excluded: {} };
  assert.deepEqual(checkManifest(clean, ["a.mjs", "b.mjs", "c.mjs"]), []);
  const bad = {
    suites: ["a.mjs", "a.mjs", "typo.mjs", "both.mjs"],
    excluded: { "both.mjs": "why", "no-such-file.mjs": "why", "empty.mjs": "" },
  };
  const problems = checkManifest(bad, ["a.mjs", "b.mjs", "both.mjs"]);
  assert.ok(problems.some((p) => p.includes("duplicate suite: a.mjs")), JSON.stringify(problems));
  assert.ok(problems.some((p) => p.includes("not in the runnable unit suite") && p.includes("typo.mjs")), JSON.stringify(problems));
  assert.ok(problems.some((p) => p.includes("both suites and excluded: both.mjs")), JSON.stringify(problems));
  assert.ok(problems.some((p) => p.includes("excluded entry does not exist: no-such-file.mjs")), JSON.stringify(problems));
  assert.ok(problems.some((p) => p.includes("excluded entry has no reason: empty.mjs")), JSON.stringify(problems));
  assert.ok(checkManifest({ suites: [], excluded: {} }, []).some((p) => p.includes("suites is empty")));
});

test("管理连接串指向维护库，每套件各连自己的库", () => {
  const lane = "postgresql://u:p@db.internal:5432/platform_test";
  assert.equal(adminUriFor(lane, {}), "postgresql://u:p@db.internal:5432/postgres");
  assert.equal(adminUriFor(lane, { PLATFORM_PG_ADMIN_URI: "postgresql://admin:a@h:5432/postgres" }), "postgresql://admin:a@h:5432/postgres");
  assert.equal(dbUriFor(lane, "facet_lane_1_abc"), "postgresql://u:p@db.internal:5432/facet_lane_1_abc");
  assert.throws(() => adminUriFor("sqlite:///tmp/x.db", {}), /postgres:\/\//);
  const name = laneDbName(12, "k3x9");
  assert.equal(name, "facet_lane_12_k3x9");
  assert.match(name, /^[a-z_][a-z0-9_]*$/);
});

test("子进程环境强制 PG 打开，且不把外部 SQLite 路径或测试上下文漏进去", () => {
  const env = childEnvFor("postgresql://u:p@h:5432/facet_lane_1_x", {
    NODE_TEST_CONTEXT: "child-v8",
    DB_PATH: "/tmp/leak.db",
    PLATFORM_PG_URI: "postgresql://u:p@h:5432/other",
    FACET_PG_URI: "postgresql://u:p@h:5432/other",
    PATH: "/usr/bin",
  });
  assert.equal(env.NODE_TEST_CONTEXT, undefined);
  assert.equal(env.DB_PATH, undefined);
  assert.equal(env.PLATFORM_ALLOW_PG_IN_TESTS, "1");
  assert.equal(env.FACET_ALLOW_PG_IN_TESTS, "1");
  assert.equal(env.PLATFORM_PG_URI, "postgresql://u:p@h:5432/facet_lane_1_x");
  assert.equal(env.FACET_PG_URI, "postgresql://u:p@h:5432/facet_lane_1_x");
  assert.equal(env.PATH, "/usr/bin");
});