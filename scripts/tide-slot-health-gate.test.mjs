import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { harnessForSpawn } from "./tide-slot-worker.mjs";
import { noteHarnessCooldown } from "./lib/harness-health.mjs";

function setup(t, priority = ["doubao-cdp", "doubao-acp"]) {
  const dir = mkdtempSync(path.join(os.tmpdir(), "slot-health-test-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const cfg = path.join(dir, "harness.json");
  const cooldown = path.join(dir, "harness-429.json");
  writeFileSync(cfg, JSON.stringify({ priority, limits: { perHarnessPerHour: {} } }));
  return { dir, cfg, cooldown, env: { FACET_HARNESS_CONFIG: cfg, HOME: dir, PATH: "" } };
}

test("harnessForSpawn skipCooled：全部候选冷却时返回 null，不领卡", async (t) => {
  const { cooldown, env } = setup(t);
  const now = 1_000_000;
  noteHarnessCooldown("doubao-cdp", { file: cooldown, now, ms: 60_000, reason: "cdp_unavailable" });
  noteHarnessCooldown("doubao-acp", { file: cooldown, now, ms: 60_000, reason: "rate_limit" });
  const picked = await harnessForSpawn({ env, now: () => now, sqlQuery: () => [], skipCooled: true, cooldownFile: cooldown });
  assert.equal(picked, null);
});

test("harnessForSpawn skipCooled：只剩未冷却候选时选它", async (t) => {
  const { cooldown, env } = setup(t);
  const now = 1_000_000;
  noteHarnessCooldown("doubao-cdp", { file: cooldown, now, ms: 60_000, reason: "cdp_unavailable" });
  const picked = await harnessForSpawn({ env, now: () => now, sqlQuery: () => [], skipCooled: true, cooldownFile: cooldown });
  assert.equal(picked, "doubao-acp");
});

test("harnessForSpawn 默认参数不读取冷却（既有测试/调用零回归）", async (t) => {
  const { cooldown, env } = setup(t);
  const now = 1_000_000;
  noteHarnessCooldown("doubao-cdp", { file: cooldown, now, ms: 60_000, reason: "cdp_unavailable" });
  noteHarnessCooldown("doubao-acp", { file: cooldown, now, ms: 60_000, reason: "rate_limit" });
  const picked = await harnessForSpawn({ env, now: () => now, sqlQuery: () => [] });
  assert.equal(picked, "doubao-cdp");
});