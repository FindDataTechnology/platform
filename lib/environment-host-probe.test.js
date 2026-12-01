// environment-host-probe —— 主机能力探针 + 接到放置决策
// (openspec: virtualized-agent-environments, tasks 3.1/3.2)
//
// 挡的形态：探针异常被当成"有"、未探测的能力被当合格、过期探针仍合格。
//
// Run: node --test lib/environment-host-probe.test.js

import assert from "node:assert/strict";
import { test } from "node:test";

const { probeHostCapabilities, capabilitiesToCandidate } = await import("./environment-host-probe.js");
const { placeEnvironment } = await import("./environment-placement.js");

const fakeExec = (present) => (bin) => {
  if (bin === "boom") throw new Error("probe failed");
  return present.includes(bin);
};

test("探针：有则 true，无则 false，内存取整、带探测时间", () => {
  const caps = probeHostCapabilities({ exec: fakeExec(["node", "python3"]), arch: "x64", memAvailableMB: 1536.7, now: 1000 });
  assert.equal(caps.node, true);
  assert.equal(caps.python3, true);
  assert.equal(caps.docker, false);
  assert.equal(caps.arch, "x64");
  assert.equal(caps.freeMemMB, 1537);
  assert.equal(caps.probedAt, 1000);
});

test("探针异常 ⇒ 当作无，绝不误报有", () => {
  const caps = probeHostCapabilities({ exec: fakeExec(["boom"]) });
  assert.equal(caps.node, false);
});

test("接放置：有 python3 合格、缺 docker 明确不匹配、未探测的 browser 记为未知", () => {
  const caps = probeHostCapabilities({ exec: fakeExec(["node", "python3"]), memAvailableMB: 4096 });
  const cand = capabilitiesToCandidate("h1", caps);
  assert.equal(placeEnvironment({ required: { capabilities: ["python3"] }, candidates: [cand] }).verdict, "eligible");
  assert.equal(placeEnvironment({ required: { capabilities: ["docker"] }, candidates: [cand] }).verdict, "ineligible");
  assert.equal(placeEnvironment({ required: { capabilities: ["browser"] }, candidates: [cand] }).verdict, "unknown", "未探测不冒充满足");
});

test("过期探针 → 放置退化为未知", () => {
  const caps = probeHostCapabilities({ exec: fakeExec(["python3"]), memAvailableMB: 4096, now: 1000 });
  const cand = capabilitiesToCandidate("h1", caps);
  const r = placeEnvironment({ required: { capabilities: ["python3"] }, candidates: [cand], now: 999999, staleMs: 5000 });
  assert.equal(r.verdict, "unknown");
});
