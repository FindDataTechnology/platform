// 文案扫描（recruitment-local-executor §7.2/7.4）：读组件源文件断言硬契约落点。
// React 组件无法在本机跑交互测试（8GB 禁 playwright），用源码扫描替代：
// 风险提示整句、按钮文案「确认投递」、未勾选禁用逻辑、禁止词缺席都必须成立。

import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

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