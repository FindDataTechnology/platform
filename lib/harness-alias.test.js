import test from "node:test";
import assert from "node:assert/strict";
import {
  HARNESS_ALIASES,
  canonicalHarnessName,
  canonicalHarnessList,
  facetHarnessName,
  legacyHarnessNames,
} from "./harness-alias.js";

test("canonicalHarnessName: 旧名 doubao 归一为 doubao-cdp；其它名字/空值原样", () => {
  assert.equal(canonicalHarnessName("doubao"), "doubao-cdp");
  assert.equal(canonicalHarnessName("claude"), "claude");
  assert.equal(canonicalHarnessName("doubao-cdp"), "doubao-cdp");
  assert.equal(canonicalHarnessName(""), "");
  assert.equal(canonicalHarnessName(undefined), undefined);
  assert.equal(canonicalHarnessName(null), null);
  assert.deepEqual(HARNESS_ALIASES, { doubao: "doubao-cdp" });
});

test("facetHarnessName: tide 通道名 → facet chat 认的 catalog 名", () => {
  assert.equal(facetHarnessName("doubao-cdp"), "doubao");
  assert.equal(facetHarnessName("doubao"), "doubao");
  assert.equal(facetHarnessName("claude"), "claude");
  assert.equal(facetHarnessName("codex"), "codex");
});

test("canonicalHarnessList: 逐项归一保序、丢空", () => {
  assert.deepEqual(canonicalHarnessList(["doubao", "claude", "", null]), ["doubao-cdp", "claude"]);
});

test("legacyHarnessNames: doubao-cdp 的旧名是 doubao；其余为空", () => {
  assert.deepEqual(legacyHarnessNames("doubao-cdp"), ["doubao"]);
  assert.deepEqual(legacyHarnessNames("doubao"), ["doubao"]);
  assert.deepEqual(legacyHarnessNames("claude"), []);
});
