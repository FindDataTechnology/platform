// 文案扫描（recruitment-local-executor §7.2/7.4）：读组件源文件断言硬契约落点。
// React 组件无法在本机跑交互测试（8GB 禁 playwright），用源码扫描替代：
// 风险提示整句、按钮文案「确认投递」、未勾选禁用逻辑、禁止词缺席都必须成立。

import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { recruitmentSourceNotices } from "./recruitmentSourceCopy.ts";

const here = dirname(fileURLToPath(import.meta.url));
const read = (rel: string) => readFileSync(join(here, rel), "utf8");

const MODAL = read("../components/recruitment/RecruitmentApplyModal.tsx");
const CARD = read("../components/recruitment/RecruitmentJobCard.tsx");
const RESULT = read("../components/recruitment/RecruitmentResult.tsx");

test("confirm modal carries the exact risk disclosure and a fixed 确认投递 button (7.2/7.4)", () => {
  // 整句在 recruitmentGate 里（含单测断言），弹窗经常量渲染。
  assert.ok(MODAL.includes("RISK_DISCLOSURE"));
  assert.ok(MODAL.includes("确认投递"));
  // 未勾选禁用：disabled 与 checkbox 状态绑定。
  assert.ok(/disabled=\{[^}]*acknowledged/.test(MODAL) || /disabled=\{!acknowledged\}/.test(MODAL));
});

test("result view never claims submitted for unknown (7.3)", () => {
  assert.ok(RESULT.includes("已投递"));
  assert.ok(RESULT.includes("已投过"));
  assert.ok(RESULT.includes("结果未知"));
  assert.ok(RESULT.includes("被平台阻断"));
  assert.ok(RESULT.includes("失败"));
  assert.ok(!RESULT.includes("一键海投"));
});

test("job card gates the apply button on offline startup command (7.1)", () => {
  assert.ok(CARD.includes("fd-recruitment-bridge run"));
  assert.ok(CARD.includes("本机执行器离线"));
});

test("result view renders failure recovery copy for known error codes (D10)", () => {
  // 十种失败的文案在 recruitmentGate（含单测断言），结果页负责渲染「原因 + 下一步」。
  assert.ok(RESULT.includes("failureRecovery(errorCode)"));
  assert.ok(RESULT.includes("下一步："));
  assert.ok(RESULT.includes("data-testid=\"recruitment-recovery\""));
});

const FOUR_STATES = {
  manualPaste: "手动粘贴，非官方接入",
  localTool: "本地工具，非官方接入，账号风险由用户承担",
  anchorRequired: "需主体锚",
  gatedApi: "需企业授权",
};
const localeKeys = (name: string) => JSON.parse(read(join("..", "locales", name, "common.json"))).recruitmentProvenance;

test("6.1 four exact disclosure states exist in every locale", () => {
  const zh = localeKeys("zh-CN");
  for (const [key, wording] of Object.entries(FOUR_STATES)) assert.equal(zh[key], wording, `zh-CN.${key}`);
  for (const name of ["en", "zh-CN", "ja", "fr", "es"]) {
    const block = localeKeys(name);
    for (const key of Object.keys(FOUR_STATES)) assert.ok(block[key]?.trim(), `${name}.${key} missing`);
  }
});

test("6.1 notice mapping fires on real field values and never claims authorization", () => {
  assert.deepEqual(recruitmentSourceNotices({ captureMode: "manual_paste" }), ["manualPaste"]);
  assert.deepEqual(recruitmentSourceNotices({ captureMode: "local_mcp" }), ["localTool"]);
  assert.deepEqual(recruitmentSourceNotices({ captureMode: "local_cli", companyAnchor: "unresolved" }), [
    "localTool",
    "anchorRequired",
  ]);
  assert.deepEqual(recruitmentSourceNotices({ officialApiGated: true }), ["gatedApi"]);
  assert.deepEqual(recruitmentSourceNotices({ captureMode: "official_api" }), []);
});

test("6.1 card and page render the provenance blocks; no hardcoded disclosure", () => {
  assert.ok(CARD.includes("RecruitmentSourceMeta"));
  assert.ok(!CARD.includes("本地工具，非官方接入"));
  const page = read("../pages/RecruitmentPage.tsx");
  assert.ok(page.includes("<RecruitmentSourceMeta"));
  assert.ok(page.includes("captured_at") && page.includes("company_anchor"));
});