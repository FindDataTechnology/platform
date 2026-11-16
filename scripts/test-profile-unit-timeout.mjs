#!/usr/bin/env node
// ── The profiler must survive a hung file, and must not call it a failure ────
//
// `profile-unit.mjs` ran `execFileSync(process.execPath, ["--test", file])` with
// no `timeout`. Measured 2026-11-16: `test-cell-gateway.mjs` sat 7 minutes with
// nothing printed, and the only way to learn which file was stuck was
// `ps -Ao etime,args`. A leaderboard tool that can be stalled forever by one
// file is unusable exactly when it is most needed (when something hangs).
//
// Three properties, each of which fails independently:
//   1. a hung file is cut off at the budget and the run CONTINUES;
//   2. a timeout is reported as `TIMEOUT`, not as `FAIL` — "did not finish in
//      the budget" and "ran and failed" have different follow-ups;
//   3. the hung file's own child process does not survive the kill (`node --test`
//      forks the file, so killing only the direct child leaves it burning CPU).

import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const PROFILE = path.join(path.dirname(fileURLToPath(import.meta.url)), "profile-unit.mjs");
// The budget must clear `node --test`'s own boot (~1s measured here), or the
// quick file gets cut too and the case stops proving anything: at 1s BOTH
// fixtures came back TIMEOUT — a true statement about that budget, and a
// useless test of the classification.
const BUDGET_MS = 4_000;

/** A fake checkout: real `node_modules` DIRECTORY (the profiler refuses symlinks). */
function fixture() {
  const root = path.join(os.tmpdir(), `prof-fixture-${process.pid}-${Date.now()}`);
  mkdirSync(path.join(root, "scripts"), { recursive: true });
  mkdirSync(path.join(root, "node_modules"), { recursive: true });
  writeFileSync(
    path.join(root, "scripts", "test-hangs.mjs"),
    `import test from "node:test";
test("hangs forever", async () => {
  setInterval(() => {}, 1_000);
  await new Promise(() => {});
});
`,
  );
  writeFileSync(
    path.join(root, "scripts", "test-quick.mjs"),
    `import test from "node:test";
import assert from "node:assert/strict";
test("quick", () => assert.equal(1 + 1, 2));
`,
  );
  return root;
}

/**
 * The env for a nested profiler run. `NODE_TEST_CONTEXT` is deleted because the
 * outer `node --test` sets it, and an inner `node --test` that inherits it lands
 * in "child of a test run" mode — a failing fixture file then exits 0 and the
 * classification under test never happens (measured: the broken file reported
 * `ok 1917ms` under the runner and `FAIL 13647ms` when run by hand).
 */
function profilerEnv(root, budgetMs) {
  const env = { ...process.env, PROFILE_UNIT_ROOT: root, PROFILE_UNIT_TIMEOUT_MS: String(budgetMs) };
  delete env.NODE_TEST_CONTEXT;
  return env;
}

function run(files, budgetMs = BUDGET_MS) {
  const root = fixture();
  const started = Date.now();
  const res = spawnSync(process.execPath, [PROFILE, ...files], {
    env: profilerEnv(root, budgetMs),
    encoding: "utf8",
    timeout: 60_000,
  });
  return { root, res, elapsed: Date.now() - started };
}

test("挂住的文件在预算处被切断，整榜继续跑完（不是永久卡死）", () => {
  const { res, elapsed } = run(["scripts/test-hangs.mjs", "scripts/test-quick.mjs"]);
  assert.equal(res.status, 0, `profiler 自己不该失败：${res.stderr}`);
  // 预算 1s ＋ 一个快文件；给足余量但仍远小于「卡死」
  assert.ok(elapsed < 30_000, `跑了 ${elapsed}ms —— 看起来仍然会卡死`);
  assert.match(res.stdout, /TIMEOUT\s+\d+ms\s+scripts\/test-hangs\.mjs/);
  // 关键：卡住之后的那一个文件仍然被跑了（切断不等于放弃整轮）
  assert.match(res.stdout, /ok\s+\d+ms\s+scripts\/test-quick\.mjs/, "超时后没继续跑下一个文件");
});

test("超时与失败分开报：汇总里 timeout 1 / fail 0", () => {
  const { res } = run(["scripts/test-hangs.mjs", "scripts/test-quick.mjs"]);
  const summary = res.stdout.split("\n").find((l) => l.includes("total ")) ?? "";
  assert.match(summary, /ok 1 \/ fail 0 \/ timeout 1/, `汇总不诚实：${summary}`);
  assert.match(res.stdout, /耗时只能给下界/);
});

test("真失败仍报 FAILED，不被算成超时（两档判据不能互换）", () => {
  // A generous budget on purpose: `node --test` boot alone measured ~1s here, so
  // a tight budget would kill the failing file and we would be asserting the
  // timeout path while believing we were testing the failure path.
  const root = fixture();
  writeFileSync(
    path.join(root, "scripts", "test-broken.mjs"),
    `import test from "node:test";
import assert from "node:assert/strict";
test("broken", () => assert.equal(1, 2));
`,
  );
  const res = spawnSync(process.execPath, [PROFILE, "scripts/test-broken.mjs"], {
    env: profilerEnv(root, 60_000),
    encoding: "utf8",
    timeout: 120_000,
  });
  assert.match(res.stdout, /FAIL\s+\d+ms\s+scripts\/test-broken\.mjs/);
  assert.doesNotMatch(res.stdout, /TIMEOUT\s+\d+ms\s+scripts\/test-broken\.mjs/);
  assert.match(res.stdout, /ok 0 \/ fail 1 \/ timeout 0/);
});

test("被切断的文件不留孙进程（`node --test <file>` 会 fork，只杀父进程等于没杀）", () => {
  const { root } = run(["scripts/test-hangs.mjs"]);
  // Give the group kill a moment, then look for any process still naming the fixture.
  const ps = execFileSync("ps", ["-Ao", "pid,args"], { encoding: "utf8" });
  const survivors = ps
    .split("\n")
    .filter((line) => line.includes(root) && line.includes("test-hangs.mjs"));
  assert.deepEqual(survivors, [], `超时后仍有进程在跑：\n${survivors.join("\n")}`);
});
