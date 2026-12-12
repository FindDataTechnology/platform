// 逐次确认弹窗（recruitment-local-executor §6.1）：确认页八字段结构断言。
// 本机禁本地 build / react render，无法挂载组件，故按组件源码做静态结构断言：
// 每个文案字段必须有对应渲染路径（文案 + 数据绑定），八字段缺一即红。
// 运行：node --test web/src/components/recruitment/RecruitmentApplyModal.render.test.ts

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const src = readFileSync(
  fileURLToPath(new URL("./RecruitmentApplyModal.tsx", import.meta.url)),
  "utf8",
);

test("确认页渲染八字段（§6.1）", () => {
  // 1 岗位标题 / 2 公司显示名 / 3 来源 / 4 工具名+版本 / 5 简历别名
  for (const [label, binding] of [
    ["岗位", "payload.job.title"],
    ["公司", "payload.job.company"],
    ["来源", "payload.job.source"],
    ["工具", "payload.sourceTool"],
    ["简历", "payload.resumeAlias"],
  ] as const) {
    assert.ok(
      src.includes(`>${label}</dt>`) && src.includes(binding),
      `确认页缺「${label}」字段`,
    );
  }

  // 6 答案摘要（脱敏）
  assert.ok(
    src.includes(">答案</dt>") && src.includes("maskAnswerValue(value)"),
    "确认页缺「答案」脱敏摘要",
  );

  // 7 风险提示（固定文案 RISK_DISCLOSURE）
  assert.ok(
    src.includes('data-testid="recruitment-risk"') &&
      src.includes("RISK_DISCLOSURE"),
    "确认页缺风险提示",
  );

  // 8 勾选框 + 未勾选禁用确认 + 按钮文案固定
  assert.ok(
    src.includes('type="checkbox"') &&
      src.includes('data-testid="recruitment-risk-checkbox"'),
    "确认页缺风险勾选框",
  );
  assert.ok(
    src.includes("disabled={!acknowledged}") && src.includes("确认投递"),
    "确认按钮未勾选时未禁用或文案非「确认投递」",
  );
});