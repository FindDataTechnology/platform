// 统一裁决点：纯函数判据 + 影子档语义 + 团队继承收窄。
// Run: node --test test/rbac-decision.test.mjs
import test from "node:test";
import assert from "node:assert/strict";
import {
  ACTIONS,
  decisionRecord,
  evaluate,
  matchResource,
  principalMatches,
  validatePolicy,
} from "../lib/rbac-decision.js";

const policy = (over = {}) => ({
  id: "p1",
  principal: { kind: "agent", id: "impl" },
  resource: "fs:/data/out/*",
  actions: ["read", "create"],
  effect: "allow",
  mode: "enforce",
  ...over,
});

test("matchResource: 通配、前缀、精确三档", () => {
  assert.equal(matchResource("*", "/api/x"), true);
  assert.equal(matchResource("/api/tide/*", "/api/tide/stories"), true);
  assert.equal(matchResource("/api/tide/*", "/api/pack/x"), false);
  assert.equal(matchResource("/api/x", "/api/x"), true);
  assert.equal(matchResource("/api/x", "/api/xy"), false);
  assert.equal(matchResource("", "/api/x"), false);
});

test("validatePolicy: 未知 action / 非法 effect 具名拒收", () => {
  assert.equal(validatePolicy(policy()).ok, true);
  const bad = validatePolicy(policy({ actions: ["read", "purge"] }));
  assert.equal(bad.ok, false);
  assert.match(bad.errors.join(), /未知 action：purge/);
  assert.equal(validatePolicy(policy({ effect: "maybe" })).ok, false);
  assert.equal(validatePolicy(policy({ mode: "loud" })).ok, false);
  assert.equal(validatePolicy(null).ok, false);
});

test("principalMatches: team 策略覆盖其下 agent（继承入口）", () => {
  assert.equal(
    principalMatches({ kind: "team", id: "t1" }, { kind: "agent", id: "a1", teamId: "t1" }),
    true,
  );
  assert.equal(
    principalMatches({ kind: "team", id: "t1" }, { kind: "agent", id: "a1", teamId: "t2" }),
    false,
  );
  assert.equal(
    principalMatches({ kind: "user", id: "bruce" }, { kind: "agent", id: "a1", ownerId: "bruce" }),
    true,
  );
});

test("evaluate: 命中 allow → 放行；未声明动作 → 不命中", () => {
  const principal = { kind: "agent", id: "impl" };
  const ok = evaluate({ principal, action: "create", resource: "fs:/data/out/a.txt", policies: [policy()] });
  assert.equal(ok.verdict, "allow");
  assert.equal(ok.decision, true);
  const miss = evaluate({ principal, action: "delete", resource: "fs:/data/out/a.txt", policies: [policy()] });
  assert.equal(miss.verdict, "default-allow");
  assert.equal(miss.matched, false);
});

test("evaluate: deny 优先压过 allow 且 enforce 档真拦", () => {
  const principal = { kind: "agent", id: "impl", teamId: "t1" };
  const policies = [
    policy({ id: "team-allow", principal: { kind: "team", id: "t1" }, effect: "allow" }),
    policy({ id: "job-deny", principal: { kind: "agent", id: "impl" }, effect: "deny", mode: "enforce" }),
  ];
  const r = evaluate({ principal, action: "create", resource: "fs:/data/out/a.txt", policies });
  assert.equal(r.verdict, "deny");
  assert.equal(r.decision, false);
  assert.equal(r.enforced, true);
  assert.equal(r.policyId, "job-deny");
});

test("evaluate: 影子档记 deny 但放行（收编期不炸链路）", () => {
  const principal = { kind: "agent", id: "impl" };
  const r = evaluate({
    principal,
    action: "create",
    resource: "fs:/data/out/a.txt",
    policies: [policy({ effect: "deny", mode: "shadow" })],
  });
  assert.equal(r.verdict, "deny");
  assert.equal(r.decision, true);
  assert.equal(r.enforced, false);
  assert.match(r.reason, /影子档/);
});

test("evaluate: 无策略走默认档，defaultEffect=deny 时收紧", () => {
  const principal = { kind: "user", id: "bruce" };
  const base = { principal, action: "read", resource: "/api/x", policies: [] };
  assert.equal(evaluate(base).verdict, "default-allow");
  const strict = evaluate({ ...base, defaultEffect: "deny" });
  assert.equal(strict.verdict, "default-deny");
  assert.equal(strict.decision, false);
});

test("evaluate: 未知 action fail-closed，缺失入参走默认档不抛", () => {
  const r = evaluate({ principal: { kind: "agent", id: "a" }, action: "purge", resource: "x", policies: [] });
  assert.equal(r.verdict, "deny");
  assert.equal(r.enforced, true);
  const empty = evaluate({ principal: null, action: "read", resource: "x", policies: [] });
  assert.equal(empty.verdict, "default-allow");
});

test("evaluate: 已撤销策略不再命中（撤销即时生效的纯函数侧）", () => {
  const principal = { kind: "agent", id: "impl" };
  const revoked = policy({ effect: "deny", revokedAt: "2026-12-24T00:00:00Z" });
  const r = evaluate({ principal, action: "create", resource: "fs:/data/out/a.txt", policies: [revoked] });
  assert.equal(r.verdict, "default-allow");
});

test("decisionRecord: 同 schema 五字段齐（principal/action/resource/verdict/reason）", () => {
  const r = evaluate({
    principal: { kind: "agent", id: "impl", teamId: "t1" },
    action: "create",
    resource: "fs:/data/out/a.txt",
    policies: [policy()],
  });
  const rec = decisionRecord(r, { channel: "test", requestId: "req-1" });
  for (const k of ["principalKind", "principalId", "action", "resource", "verdict", "reason", "channel", "requestId"]) {
    assert.ok(k in rec, `缺少字段 ${k}`);
  }
  assert.equal(rec.principalId, "impl");
  assert.equal(rec.teamId, "t1");
  assert.equal(rec.verdict, "allow");
  assert.equal(rec.channel, "test");
});

test("ACTIONS 是公开枚举，前端下拉据此渲染", () => {
  assert.deepEqual([...ACTIONS], ["read", "create", "update", "delete", "call"]);
});
