import test from "node:test";
import assert from "node:assert/strict";
import { ABILITY_PROMPT_RENDERER, abilityPromptContext } from "./ability-context.js";

function snapshot(contract) {
  return {
    schema: "ability-mount/1",
    digest: "mount-digest-1",
    abilities: [
      {
        id: "commercial-analysis-store",
        version: "1.0.0",
        digest: "ability-digest-1",
        name: "单店经营",
        description: "单店体检与商业计划",
        contract,
        skills: [{ name: "store-check", content: "SKILL BODY" }],
      },
    ],
  };
}

test("ability prompt renders legacy input/output contract and canonical verifiers/boundary", () => {
  const out = abilityPromptContext(snapshot({
    input: "门店地址",
    output: "四段式体检",
    verifiers: ["金额由计算器产出", "缺基数显式标注"],
    boundary: "不承诺盈利",
  }));
  assert.equal(out.ok, true);
  assert.equal(out.rendererVersion, ABILITY_PROMPT_RENDERER);
  assert.match(out.prompt, /- 输入：门店地址/);
  assert.match(out.prompt, /- 输出：四段式体检/);
  assert.match(out.prompt, /- 验收：金额由计算器产出；缺基数显式标注/);
  assert.match(out.prompt, /- 边界：不承诺盈利/);
  assert.match(out.prompt, /SKILL BODY/);
});

test("ability prompt renders canonical usage/inputs/outputs and object/array contract values", () => {
  const out = abilityPromptContext(snapshot({
    usage: "用于开店前可行性与经营复盘",
    inputs: [{ name: "门店地址", description: "商圈位置" }, "租金"],
    outputs: ["经营体检", { name: "现金流表", detail: "月度" }],
    extra: { note: "保留字段按 key 排序" },
  }));
  assert.match(out.prompt, /- 使用契约：用于开店前可行性与经营复盘/);
  assert.match(out.prompt, /- 输入：门店地址：商圈位置；租金/);
  assert.match(out.prompt, /- 输出：经营体检；现金流表：月度/);
  assert.match(out.prompt, /- 契约 extra：\{"note":"保留字段按 key 排序"\}/);
});

test("ability prompt returns ok=false for empty or invalid mount snapshots", () => {
  const out = abilityPromptContext({ schema: "ability-mount/1", digest: "d", abilities: [] });
  assert.equal(out.ok, false);
  assert.equal(out.prompt, "");
  assert.equal(out.promptChars, 0);
  assert.equal(out.rendererVersion, ABILITY_PROMPT_RENDERER);
});

test("ability prompt appends optional contract section and returns contract summary", () => {
  const out = abilityPromptContext(snapshot({ usage: "检索" }), {
    contract: {
      ok: false,
      requiredMcp: [{ registryName: "legal-search", required: true }],
      resolvedMcp: [],
      unresolvedMcp: [{ registryName: "legal-search", required: true }],
      permissions: ["legal:read"],
      permissionsEvaluated: true,
      missingPermissions: [],
      violations: [{ code: "mcp_unresolved", message: "required MCP missing" }],
    },
  });
  assert.equal(out.ok, true);
  assert.match(out.prompt, /## 能力契约状态/);
  assert.match(out.prompt, /必需 MCP：已接线 无；缺失 legal-search/);
  assert.match(out.prompt, /阻断原因：required MCP missing/);
  assert.equal(out.contract.ok, false);
  const plain = abilityPromptContext(snapshot({ usage: "检索" }));
  assert.equal(plain.contract, null);
  assert.doesNotMatch(plain.prompt, /## 能力契约状态/);
});