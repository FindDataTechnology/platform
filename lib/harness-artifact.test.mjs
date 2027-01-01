import test from "node:test";
import assert from "node:assert/strict";
import {
  HARNESS_ARTIFACT_SCHEMA,
  validateHarnessArtifact,
  resolveHarnessArtifact,
  isValidImageDigest,
} from "./harness-artifact.js";
import {
  createPool,
  prewarm,
  claim,
  release,
  snapshot,
  setTarget,
  shrinkToTarget,
  reapIdle,
} from "../agent-runner/session-plane/pool.js";

const DIGEST = `sha256:${"a".repeat(64)}`;

function validArtifact(over = {}) {
  return {
    schema: HARNESS_ARTIFACT_SCHEMA,
    id: "claude-code",
    protocol: "acp",
    imageDigest: DIGEST,
    toolSurface: ["Read", "Bash", "Edit"],
    resourceProfile: { cpu: 1, memoryMiB: 1024 },
    ...over,
  };
}

test("us-wxr-harness-ephemeral-artifact A1: harness/1 缺任一字段即被拒，合法制品按 id 解析到唯一来源", () => {
  const ok = validateHarnessArtifact(validArtifact());
  assert.equal(ok.ok, true, JSON.stringify(ok.errors));

  // 五个必填字段，逐个拿掉都要红，并且红在对应字段上
  for (const [field, code] of [
    ["id", "HARNESS_ARTIFACT_ID_INVALID"],
    ["protocol", "HARNESS_ARTIFACT_PROTOCOL_MISSING"],
    ["imageDigest", "HARNESS_ARTIFACT_IMAGE_DIGEST_MISSING"],
    ["toolSurface", "HARNESS_ARTIFACT_TOOL_SURFACE_MISSING"],
    ["resourceProfile", "HARNESS_ARTIFACT_RESOURCE_PROFILE_MISSING"],
  ]) {
    const a = validArtifact();
    delete a[field];
    const r = validateHarnessArtifact(a);
    assert.equal(r.ok, false, `缺 ${field} 应被拒`);
    assert.ok(r.errors.some((e) => e.field === field && e.code === code), `${field} 的错误码：${JSON.stringify(r.errors)}`);
  }

  // 形状不对的值也要拒
  assert.equal(validateHarnessArtifact(validArtifact({ imageDigest: "latest" })).ok, false);
  assert.equal(isValidImageDigest(`ccr.ccs.tencentyun.com/finddata/runtime-acp-claude-code@${DIGEST}`), true);
  assert.equal(validateHarnessArtifact(validArtifact({ toolSurface: [] })).ok, false);
  assert.equal(validateHarnessArtifact(validArtifact({ resourceProfile: { cpu: 1 } })).ok, false);
  assert.equal(validateHarnessArtifact(validArtifact({ schema: "harness/0" })).ok, false);

  // 解析：按 id 唯一命中；重复 id 拒绝；未知 id 拒绝
  const artifacts = [validArtifact(), validArtifact({ id: "qwen" })];
  const hit = resolveHarnessArtifact(artifacts, "claude-code");
  assert.equal(hit.ok, true);
  assert.equal(hit.artifact.id, "claude-code");
  assert.equal(resolveHarnessArtifact(artifacts, "nope").reason, "unknown-harness");
  assert.equal(resolveHarnessArtifact([...artifacts, validArtifact()], "claude-code").reason, "duplicate-harness-id");
});

test("us-wxr-harness-ephemeral-artifact A2: warm 池为 0 时会话仍能跑完并归零（实例不留常驻）", () => {
  const pool = createPool({ targets: {} });
  const picked = claim(pool, { harness: "claude-code", sessionId: "s-zero", now: 1 });
  assert.equal(picked.kind, "cold");
  assert.equal(snapshot(pool).byHarness["claude-code"].claimed, 1);
  assert.equal(snapshot(pool).byHarness["claude-code"].warm, 0);

  const released = release(pool, { slotId: picked.slotId, now: 2 });
  assert.equal(released.kept, "dropped");
  assert.equal(snapshot(pool).slots, 0);
  assert.equal(snapshot(pool).byHarness["claude-code"], undefined, "会话结束后不应残留实例");
});

test("us-wxr-harness-ephemeral-artifact A3: warm 槽回收到 0，池账与实例账对账一致", () => {
  // 实例账：每个 slot 对应一个真实实例（这里用 Set 记账，模拟「池账 vs 实例账」）
  const instances = new Set();
  const pool = createPool({ targets: { qwen: 2, dsh: 1 } });
  for (const s of prewarm(pool, "qwen", 10)) instances.add(s.slotId);
  for (const s of prewarm(pool, "dsh", 10)) instances.add(s.slotId);
  assert.equal(instances.size, 3);
  assert.equal(snapshot(pool).slots, 3);

  // 把一个 qwen 槽认领后，缩池不能动 claimed 的
  const claimed = claim(pool, { harness: "qwen", sessionId: "s-keep", now: 20 });
  assert.equal(claimed.kind, "warm");

  // 1) 把 target 调到 0 → shrinkToTarget 收掉所有 warm（claimed 留着）
  setTarget(pool, "qwen", 0);
  setTarget(pool, "dsh", 0);
  const shrunk = shrinkToTarget(pool);
  assert.equal(shrunk.removed.length, 2, `应回收 2 个 warm（qwen 剩 1 + dsh 1），实际 ${JSON.stringify(shrunk.removed)}`);
  for (const id of shrunk.removed) instances.delete(id);
  assert.equal(snapshot(pool).slots, 1, "只剩被认领的那个槽");
  assert.equal(snapshot(pool).byHarness.qwen.claimed, 1);
  assert.equal(snapshot(pool).byHarness.qwen.warm, 0);
  assert.deepEqual([...instances].sort(), [claimed.slotId], "实例账与池账一致");

  // 2) 会话结束（target 已经是 0 → release 直接丢）→ 池归零、实例归零
  const released = release(pool, { slotId: claimed.slotId, now: 30 });
  assert.equal(released.kept, "dropped");
  instances.delete(claimed.slotId);
  assert.equal(snapshot(pool).slots, 0);
  assert.equal(instances.size, 0);

  // 3) 时间维度的空闲回收：归还入池的 warm 空闲 ≥ idleMs 也回收到 0
  const pool2 = createPool({ targets: { gemini: 1 } });
  prewarm(pool2, "gemini", 0);
  const c = claim(pool2, { harness: "gemini", sessionId: "s-idle", now: 1 });
  assert.equal(release(pool2, { slotId: c.slotId, now: 5 }).kept, "warm");
  assert.equal(snapshot(pool2).byHarness.gemini.warm, 1);
  assert.equal(reapIdle(pool2, { now: 5 + 29_999, idleMs: 30_000 }).removed.length, 0, "未到阈值不回收");
  const reaped = reapIdle(pool2, { now: 5 + 30_000, idleMs: 30_000 });
  assert.deepEqual(reaped.removed, [c.slotId]);
  assert.equal(snapshot(pool2).slots, 0);
});
