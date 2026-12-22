import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  clearHarnessCooldown,
  environmentFailureReason,
  harnessCooldownLeftMs,
  isEnvironmentInfraError,
  isOutageReason,
  noteHarnessCooldown,
  refreshDoubaoCDPHealth,
  resetProbeCache,
} from "./harness-health.mjs";

function tmpFile(t) {
  const dir = mkdtempSync(path.join(os.tmpdir(), "harness-health-test-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return path.join(dir, "harness-429.json");
}

test("环境级故障文本归类：CDP/ACP/runtime/429 均命中且原因正确", () => {
  assert.equal(environmentFailureReason("facet: ACP doubao transport failed (rc=1): doubao: Doubao CDP is unavailable at http://127.0.0.1:9225"), "cdp_unavailable");
  assert.equal(environmentFailureReason("facet: ACP doubao transport failed (rc=1): doubao: Doubao local runtime is not ready"), "doubao_runtime_unavailable");
  assert.equal(environmentFailureReason("MCP servers did not become ready in time"), "doubao_runtime_unavailable");
  assert.equal(environmentFailureReason("Too many requests (710022004)"), "rate_limit");
  assert.equal(environmentFailureReason("ACP doubao transport failed (rc=1)"), "env_unavailable");
  assert.equal(environmentFailureReason("assertion failed: expected 2 rows"), null);
  assert.equal(isEnvironmentInfraError("facet chat exited 1: Error: TASK_PLAN_REQUIRED"), false);
  for (const r of ["rate_limit", "cdp_unavailable", "doubao_runtime_unavailable"]) assert.equal(isOutageReason(r), true);
  assert.equal(isOutageReason("env_unavailable"), false);
});

test("冷却按 canonical 名合并旧别名，过期自动归零", (t) => {
  const file = tmpFile(t);
  writeFileSync(file, JSON.stringify({ doubao: { until: 2000, at: 0, reason: "rate_limit" }, "doubao-cdp": { until: 3000, at: 0, reason: "rate_limit" } }));
  assert.equal(harnessCooldownLeftMs("doubao-cdp", { file, now: 1000 }), 2000);
  assert.equal(harnessCooldownLeftMs("doubao", { file, now: 1000 }), 2000);
  assert.equal(harnessCooldownLeftMs("doubao-cdp", { file, now: 3001 }), 0);
});

test("短健康冷却不会覆盖更长的 429 冷却", (t) => {
  const file = tmpFile(t);
  noteHarnessCooldown("doubao-cdp", { file, now: 1000, ms: 30000, reason: "rate_limit" });
  noteHarnessCooldown("doubao-cdp", { file, now: 1000, ms: 2000, reason: "cdp_unavailable" });
  const st = JSON.parse(readFileSync(file, "utf8"));
  assert.equal(st["doubao-cdp"].until, 31000);
  assert.equal(st["doubao-cdp"].reason, "rate_limit");
});

test("CDP 探测失败写健康冷却，恢复后清除且不误清 rate_limit", async (t) => {
  const file = tmpFile(t);
  resetProbeCache();
  const down = await refreshDoubaoCDPHealth({ file, now: 1000, probe: async () => ({ ok: false, error: "ECONNREFUSED" }), force: true });
  assert.equal(down.ok, false);
  assert.equal(JSON.parse(readFileSync(file, "utf8"))["doubao-cdp"].reason, "cdp_unavailable");
  assert.equal(harnessCooldownLeftMs("doubao-cdp", { file, now: 1000 }), 120000);

  // 恢复：清掉 health 冷却
  const up = await refreshDoubaoCDPHealth({ file, now: 1100, probe: async () => ({ ok: true }), force: true });
  assert.equal(up.ok, true);
  assert.equal(harnessCooldownLeftMs("doubao-cdp", { file, now: 1100 }), 0);

  // rate_limit 冷却遇到 CDP 正常不应被清
  noteHarnessCooldown("doubao-cdp", { file, now: 2000, ms: 300000, reason: "rate_limit" });
  await refreshDoubaoCDPHealth({ file, now: 2100, probe: async () => ({ ok: true }), force: true });
  assert.equal(harnessCooldownLeftMs("doubao-cdp", { file, now: 2100 }), 299900);
  // 显式清除 rate_limit 才归零
  assert.equal(clearHarnessCooldown("doubao-cdp", { file, now: 2100, reasons: ["rate_limit"] }), true);
  assert.equal(harnessCooldownLeftMs("doubao-cdp", { file, now: 2100 }), 0);
});