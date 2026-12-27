import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  QUOTA_CONTINUE_PROMPT,
  quotaContinueConfig,
  quotaNoticeInText,
  quotaNoticeOf,
} from "./quota-continue.mjs";

test("quotaNoticeOf 识别豆包额度用完文本与 quota stopReason", () => {
  assert.equal(QUOTA_CONTINUE_PROMPT, "继续");
  assert.match(quotaNoticeOf({ stopReason: "end_turn", text: "本月额度已用完。升级到标准套餐以获得更多额度。" }) ?? "", /额度/);
  assert.equal(quotaNoticeOf({ stopReason: "quota_exhausted", text: "anything" }), "stopReason=quota_exhausted");
  assert.equal(quotaNoticeOf({ stopReason: "end_turn", text: "已完成实现，测试全部通过。" }), null);
  assert.equal(quotaNoticeOf({ stopReason: "end_turn", text: "我们讨论了 quota exhausted 的处理方案，" + "细节".repeat(700) }), null);
});

test("quotaNoticeInText 识别非零退出输出里的额度提示", () => {
  assert.match(quotaNoticeInText("facet chat exited 1: 本月额度已用完，请稍后重试") ?? "", /额度/);
  assert.match(quotaNoticeInText("HTTP 429 Too Many Requests") ?? "", /429|Too Many/i);
  assert.equal(quotaNoticeInText("Error: TASK_PLAN_REQUIRED"), null);
});

test("quotaContinueConfig 读取次数与间隔并容错", () => {
  assert.deepEqual(quotaContinueConfig({ TIDE_QUOTA_CONTINUE_MAX: "2", TIDE_QUOTA_CONTINUE_DELAY_MS: "1500" }), { max: 2, delayMs: 1500 });
  assert.deepEqual(quotaContinueConfig({}), { max: 4, delayMs: 5000 });
  assert.deepEqual(quotaContinueConfig({ TIDE_QUOTA_CONTINUE_MAX: "bad", TIDE_QUOTA_CONTINUE_DELAY_MS: "-1" }), { max: 4, delayMs: 5000 });
  assert.deepEqual(quotaContinueConfig({ TIDE_QUOTA_CONTINUE_MAX: "0", TIDE_QUOTA_CONTINUE_DELAY_MS: "0" }), { max: 0, delayMs: 0 });
});

test("tide runner 接通额度自动续跑（同会话 --resume + 继续，耗尽落 interrupted）", () => {
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
  const src = readFileSync(path.join(root, "scripts/tide-run-backlog.mjs"), "utf8");
  assert.match(src, /quotaNoticeOf\(j\)/);
  assert.match(src, /prompt: QUOTA_CONTINUE_PROMPT/);
  assert.match(src, /resume: quotaSid/);
  assert.match(src, /quotaNoticeInText\(detail\)/);
  assert.match(src, /quota still exhausted after \$\{quotaContinues\} continue\(s\)/);
  assert.match(src, /err\.code = "ENV_INFRA_ERROR"/);
});