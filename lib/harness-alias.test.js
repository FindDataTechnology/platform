import test from "node:test";
import assert from "node:assert/strict";
import {
  HARNESS_ALIASES,
  canonicalHarnessName,
  canonicalHarnessList,
  facetHarnessName,
  legacyHarnessNames,
} from "./harness-alias.js";

test("canonicalHarnessName: 旧名 doubao→doubao-cdp、claude→claude-acp；三条规范名原样；其它名字/空值原样", () => {
  assert.equal(canonicalHarnessName("doubao"), "doubao-cdp");
  assert.equal(canonicalHarnessName("claude"), "claude-acp");
  assert.equal(canonicalHarnessName("doubao-cdp"), "doubao-cdp");
  assert.equal(canonicalHarnessName("doubao-acp"), "doubao-acp");
  assert.equal(canonicalHarnessName("claude-acp"), "claude-acp");
  assert.equal(canonicalHarnessName("codex-acp"), "codex-acp");
  assert.equal(canonicalHarnessName(""), "");
  assert.equal(canonicalHarnessName(undefined), undefined);
  assert.equal(canonicalHarnessName(null), null);
  assert.deepEqual(HARNESS_ALIASES, { doubao: "doubao-cdp", claude: "claude-acp" });
});

test("facetHarnessName: tide 通道名 → facet chat 认的 catalog 名", () => {
  assert.equal(facetHarnessName("doubao-cdp"), "doubao");
  assert.equal(facetHarnessName("doubao-acp"), "doubao");
  assert.equal(facetHarnessName("doubao"), "doubao");
  assert.equal(facetHarnessName("claude-acp"), "claude");
  assert.equal(facetHarnessName("claude"), "claude");
  assert.equal(facetHarnessName("codex-acp"), "codex");
  assert.equal(facetHarnessName("codex"), "codex");
});

test("canonicalHarnessList: 逐项归一保序、丢空", () => {
  assert.deepEqual(canonicalHarnessList(["doubao", "claude", "", null]), ["doubao-cdp", "claude-acp"]);
});

test("legacyHarnessNames: doubao-cdp→doubao，claude-acp→claude，doubao-acp 无旧名", () => {
  assert.deepEqual(legacyHarnessNames("doubao-cdp"), ["doubao"]);
  assert.deepEqual(legacyHarnessNames("doubao"), ["doubao"]);
  assert.deepEqual(legacyHarnessNames("claude-acp"), ["claude"]);
  assert.deepEqual(legacyHarnessNames("claude"), ["claude"]);
  assert.deepEqual(legacyHarnessNames("doubao-acp"), []);
});