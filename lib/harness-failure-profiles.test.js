import test from "node:test";
import assert from "node:assert/strict";
import {
  HARNESS_FAILURE_PROFILES,
  classifyHarnessFailure,
  harnessProfileKey,
  harnessInitGateLimit,
  matchHarnessFailureProfile,
} from "./harness-failure-profiles.js";

// 2027-01-02 实测 doubao CLI 2.41.1 共享 js-service 起不来时 facet 侧看到的原文。
const DOUBAO_CODE3 = "ACP initialize failed: ACP agent exited (code 3, signal null)";
const DOUBAO_MCP_NOT_READY = "ACP session/new Internal error: MCP servers did not become ready in time.";

test("harness 画像优先：doubao 的共享服务签名落在 harness_unavailable，而不是通用 systemic", () => {
  const v = classifyHarnessFailure(DOUBAO_CODE3, { harness: "doubao" });
  assert.equal(v.source, "harness");
  assert.equal(v.kind, "harness_unavailable");
  assert.equal(v.ruleId, "doubao-runtime-unavailable");
  assert.equal(v.reason, "doubao_runtime_unavailable");
  assert.equal(v.retryable, true);
  assert.equal(v.noInPacketRetry, true);
  // 没传 harness 时同一条文本走通用表（= 旧行为，systemic）——画像只在认得出 harness 时生效。
  const generic = classifyHarnessFailure(DOUBAO_CODE3, {});
  assert.equal(generic.source, "generic");
  assert.equal(generic.kind, "systemic");
  assert.equal(generic.noInPacketRetry, false);
});

test("doubao 画像不吞 MCP 就绪超时：它可能是慢启动，仍走通用 transient 同会话重试", () => {
  const v = classifyHarnessFailure(DOUBAO_MCP_NOT_READY, { harness: "doubao" });
  assert.equal(v.source, "generic");
  assert.equal(v.kind, "systemic");
  assert.equal(v.noInPacketRetry, false);
});

test("doubao 画像不吞别的失败：其它签名照旧落通用分类", () => {
  const transient = classifyHarnessFailure("ACP agent exited (code 137, signal null)", { harness: "doubao" });
  assert.equal(transient.source, "generic");
  assert.equal(transient.kind, "transient");

  const systemic = classifyHarnessFailure("ACP session/new The requested permission mode is unavailable.", { harness: "doubao" });
  assert.equal(systemic.source, "generic");
  assert.equal(systemic.kind, "systemic");

  const candidate = classifyHarnessFailure("model said something odd", { harness: "doubao" });
  assert.equal(candidate.source, "generic");
  assert.equal(candidate.kind, "candidate");
  assert.equal(candidate.retryable, false);
});

test("同样的文本换一个 harness：没有画像就走通用兜底（特异化不外溢到别的 harness）", () => {
  const claude = classifyHarnessFailure(DOUBAO_CODE3, { harness: "claude" });
  assert.equal(claude.source, "generic");
  assert.equal(claude.kind, "systemic");
  assert.equal(claude.harness, "claude");

  const codex = classifyHarnessFailure(DOUBAO_CODE3, { harness: "codex" });
  assert.equal(codex.source, "generic");
  assert.equal(codex.kind, "systemic");

  const unknown = classifyHarnessFailure(DOUBAO_CODE3, { harness: "some-future-harness" });
  assert.equal(unknown.source, "generic");
  assert.equal(unknown.kind, "systemic");
});

test("harness 名归一：tide 通道名（doubao-acp / doubao-cdp）与 catalog 名（doubao）同一画像", () => {
  assert.equal(harnessProfileKey("doubao"), "doubao");
  assert.equal(harnessProfileKey("doubao-acp"), "doubao");
  assert.equal(harnessProfileKey("doubao-cdp"), "doubao");
  assert.equal(harnessProfileKey(" DOUBAO-ACP "), "doubao");
  assert.equal(harnessProfileKey("claude-acp"), "claude");
  assert.equal(harnessProfileKey("codex-acp"), "codex");
  assert.equal(harnessProfileKey(""), "");
  assert.equal(harnessProfileKey(null), "");
  for (const name of ["doubao-acp", "doubao-cdp", "doubao"]) {
    assert.equal(classifyHarnessFailure(DOUBAO_CODE3, { harness: name }).kind, "harness_unavailable");
  }
  assert.equal(matchHarnessFailureProfile(DOUBAO_CODE3, "doubao-acp")?.ruleId, "doubao-runtime-unavailable");
});

test("画像表结构：doubao 有画像，规则都是非全局正则且字段齐全", () => {
  assert.deepEqual(Object.keys(HARNESS_FAILURE_PROFILES), ["doubao"]);
  for (const [key, profile] of Object.entries(HARNESS_FAILURE_PROFILES)) {
    assert.equal(profile.harness, key);
    assert.ok(profile.rules.length > 0);
    for (const rule of profile.rules) {
      assert.equal(rule.test.global, false, "global 正则会带 lastIndex 状态，分类必须纯");
      assert.ok(rule.id);
      assert.equal(rule.kind, "harness_unavailable");
      assert.equal(typeof rule.retryable, "boolean");
    }
  }
});

test("空文本 / null 不炸：落通用 candidate", () => {
  for (const text of ["", null, undefined]) {
    const v = classifyHarnessFailure(text, { harness: "doubao" });
    assert.equal(v.source, "generic");
    assert.equal(v.kind, "candidate");
    assert.equal(v.retryable, false);
  }
  assert.equal(matchHarnessFailureProfile("", "doubao"), null);
});

test("doubao 画像声明 ACP 初始化闸 limit=1（并发 initialize 起不来共享 js-service）；别的 harness 不加闸", () => {
  assert.equal(harnessInitGateLimit("doubao"), 1);
  assert.equal(harnessInitGateLimit(" Doubao "), 1);
  assert.equal(harnessInitGateLimit("claude"), null);
  assert.equal(harnessInitGateLimit("codex"), null);
  assert.equal(harnessInitGateLimit(null), null);
  assert.equal(harnessInitGateLimit(""), null);
  for (const [key, profile] of Object.entries(HARNESS_FAILURE_PROFILES)) {
    if (profile.initGate) assert.ok(Number(profile.initGate.limit) >= 1, `${key} 的 initGate.limit 得是正整数`);
  }
});
