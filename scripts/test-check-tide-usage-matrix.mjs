#!/usr/bin/env node
// Unit tests exercise the gate's OWN judge functions (no parallel copy of the rules).
import { test } from "node:test";
import assert from "node:assert/strict";
import { execSync } from "node:child_process";
import {
  extractChatDefaultHarness,
  extractAcpHarnessFallback,
  extractNamesFromFixture,
  checkMatrixCoverage,
  checkDoubaoStartupWindow,
  checkFableRedLine,
} from "./check-tide-usage-matrix.mjs";

const MATRIX_BASE = `# harness 与模型：实测矩阵（agent 用）
## 一、facet chat --harness 的合法值

| 名 | 实质 | 凭证来源 |
|---|---|---|
| \`dsh\` | 内建会话线 | facet provider |
| \`acp\` | 别名 | 同 claude |
| \`claude\` | claude agent | claude settings |
| \`doubao\` | doubao acp serve | 豆包登录 |

## 三、豆包模板
ACP_STARTUP_TIMEOUT_MS=120000 facet chat --harness doubao ...

## 六、模型红线
- **fable 禁止用于 worker 回合**：其他会话已把它用满。
`;

const FACET_JS = `const CHAT_DEFAULT_HARNESS = "dsh";\nlet acpHarnesses = new Set(["acp", "claude"]);\nacpHarnesses = new Set(["acp", ...Object.keys(LOCAL_ACP_HARNESSES)]);\n`;
const ACP_LOCAL = `export const LOCAL_ACP_HARNESSES = Object.freeze({\n  doubao: {},\n  claude: {},\n});\n`;

test("extractChatDefaultHarness returns value from source", () => {
  assert.equal(extractChatDefaultHarness(FACET_JS), "dsh");
});

test("extractChatDefaultHarness returns null when source shape changes", () => {
  assert.equal(extractChatDefaultHarness("const X = 1;"), null);
  assert.equal(extractChatDefaultHarness("// CHAT_DEFAULT_HARNESS = \"x\""), null);
});

test("extractAcpHarnessFallback returns acp alias", () => {
  assert.equal(extractAcpHarnessFallback(FACET_JS), "acp");
});

test("extractAcpHarnessFallback returns null when source shape changes", () => {
  assert.equal(extractAcpHarnessFallback("let x = new Set([\"foo\"]);"), null);
});

test("extractNamesFromFixture returns 4 names from baseline", () => {
  const names = extractNamesFromFixture(FACET_JS, ACP_LOCAL);
  assert.notEqual(names, null);
  assert.equal(names.length, 4);
  assert.ok(names.includes("dsh"));
  assert.ok(names.includes("acp"));
  assert.ok(names.includes("doubao"));
  assert.ok(names.includes("claude"));
});

test("extractNamesFromFixture returns 5 names with injected kimi", () => {
  const kimiAcp = `export const LOCAL_ACP_HARNESSES = Object.freeze({\n  doubao: {},\n  claude: {},\n  kimi: {},\n});\n`;
  const names = extractNamesFromFixture(FACET_JS, kimiAcp);
  assert.notEqual(names, null);
  assert.equal(names.length, 5);
  assert.ok(names.includes("kimi"));
});

test("extractNamesFromFixture returns null when CHAT_DEFAULT_HARNESS missing", () => {
  assert.equal(extractNamesFromFixture("const X = 1;", ACP_LOCAL), null);
});

test("extractNamesFromFixture returns null when acpHarnesses line missing", () => {
  const noAcpLine = `const CHAT_DEFAULT_HARNESS = "dsh";\nexport const LOCAL_ACP_HARNESSES = Object.freeze({});\n`;
  assert.equal(extractNamesFromFixture(noAcpLine, ACP_LOCAL), null);
});

test("extractNamesFromFixture returns null when acp-local-harnesses missing", () => {
  assert.equal(extractNamesFromFixture(FACET_JS, "const X = 1;"), null);
});

test("derived-set-proven-by-third-harness: inject kimi then matrix lacks row", () => {
  // The key proof: the derived set includes kimi, so the matrix must have a kimi row.
  // If the gate only checked hardcoded names, kimi would not be in the set and
  // the gate would pass even though the matrix is missing a row.
  const names = extractNamesFromFixture(FACET_JS, `export const LOCAL_ACP_HARNESSES = Object.freeze({\n  doubao: {},\n  claude: {},\n  kimi: {},\n});\n`);
  assert.notEqual(names, null);
  assert.ok(names.includes("kimi"), "kimi must be in derived set");
  // The gate's own coverage judge must fail on the unchanged matrix once kimi is in the set.
  const problems = checkMatrixCoverage(MATRIX_BASE, names);
  assert.ok(problems.some((p) => p.includes("kimi")), "kimi row missing must be reported by the gate");
});

test("double-check: matrix BASE contains ACP_STARTUP_TIMEOUT_MS=120000", () => {
  assert.ok(MATRIX_BASE.includes("ACP_STARTUP_TIMEOUT_MS=120000"));
});

test("double-check: matrix BASE contains fable red line", () => {
  assert.ok(MATRIX_BASE.includes("fable 禁止用于 worker"));
});

test("deleting ACP_STARTUP_TIMEOUT_MS=120000 makes the gate's startup check fail", () => {
  const modified = MATRIX_BASE.replace("ACP_STARTUP_TIMEOUT_MS=120000 facet chat", "facet chat");
  assert.ok(checkDoubaoStartupWindow(modified).some((p) => p.includes("ACP_STARTUP_TIMEOUT_MS=120000")));
});

test("deleting fable red line makes the gate's red-line check fail", () => {
  const modified = MATRIX_BASE.replace("fable 禁止用于 worker 回合", "");
  assert.ok(checkFableRedLine(modified).length > 0);
});

test("negative-control-removes-doubao-row: 删 doubao 行必红", () => {
  const modified = MATRIX_BASE.replace("| `doubao` | doubao acp serve | 豆包登录 |", "");
  const names = extractNamesFromFixture(FACET_JS, ACP_LOCAL);
  assert.ok(names.includes("doubao"));
  assert.ok(checkMatrixCoverage(modified, names).some((p) => p.includes("doubao")));
});

// Integration: run the actual script and check exit codes
test("integration: self-test exits 0", () => {
  const result = execSync("node scripts/check-tide-usage-matrix.mjs --self-test", { encoding: "utf8" });
  assert.ok(result.includes("self-test passed"));
});

test("integration: direct check exits 0 on real tree", () => {
  const result = execSync("node scripts/check-tide-usage-matrix.mjs", { encoding: "utf8" });
  assert.ok(result.includes("rc=0"));
  assert.ok(result.includes("LOCAL_ACP_HARNESSES"));
});