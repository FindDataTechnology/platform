// us-fleet-ingest-native-per-os A2：节点侧上报周期必须配得上平台侧陈旧阈值。
// 2027-01-02 接云端 Linux 时踩过：systemd timer 300s vs staleAfter 180s → 活着的机器周期性判 silent。
import test from "node:test";
import assert from "node:assert/strict";
import { cadenceAdvisory, DEFAULT_STALE_AFTER_MS } from "../lib/ops-cadence.js";

test("默认阈值是 180s，健康线是它的一半", () => {
  assert.equal(DEFAULT_STALE_AFTER_MS, 180000);
  assert.equal(cadenceAdvisory({ intervalSec: 60 }).maxHealthyIntervalSec, 90);
});

test("周期不超过阈值一半 → ok", () => {
  const out = cadenceAdvisory({ intervalSec: 60, staleAfterMs: 180000 });
  assert.equal(out.ok, true);
  assert.equal(out.level, "ok");
});

test("周期等于健康线（90s）→ 仍然 ok", () => {
  assert.equal(cadenceAdvisory({ intervalSec: 90, staleAfterMs: 180000 }).level, "ok");
});

test("周期 120s：能上线但没余量 → warn，不是 ok", () => {
  const out = cadenceAdvisory({ intervalSec: 120, staleAfterMs: 180000 });
  assert.equal(out.ok, false);
  assert.equal(out.level, "warn");
  assert.match(out.message, /120s/);
});

test("周期 300s（旧 Linux timer）：两轮之间必被判离线 → error", () => {
  const out = cadenceAdvisory({ intervalSec: 300, staleAfterMs: 180000 });
  assert.equal(out.level, "error");
  assert.match(out.message, /heartbeat\.gap/);
});

test("周期等于阈值（180s）也算 error：边界上没有余量", () => {
  assert.equal(cadenceAdvisory({ intervalSec: 180, staleAfterMs: 180000 }).level, "error");
});

test("没声明周期 → warn（不知道就不假装合规）", () => {
  for (const raw of [null, undefined, "", 0, -5, "abc"]) {
    const out = cadenceAdvisory({ intervalSec: raw });
    assert.equal(out.level, "warn");
    assert.equal(out.intervalSec, null);
  }
});

test("字符串周期（环境变量形态）按数字判", () => {
  assert.equal(cadenceAdvisory({ intervalSec: "60" }).level, "ok");
  assert.equal(cadenceAdvisory({ intervalSec: "600" }).level, "error");
});

test("阈值缺失/非法时退回默认 180s，不把错误阈值当真", () => {
  for (const bad of [null, undefined, 0, -1, "x"]) {
    const out = cadenceAdvisory({ intervalSec: 60, staleAfterMs: bad });
    assert.equal(out.staleAfterMs, DEFAULT_STALE_AFTER_MS);
    assert.equal(out.level, "ok");
  }
});
