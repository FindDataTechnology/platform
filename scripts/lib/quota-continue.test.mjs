import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  QUOTA_CONTINUE_PROMPT,
  quotaContinueConfig,
  quotaExhaustedCooldownMs,
  quotaNoticeInText,
  quotaNoticeOf,
} from "./quota-continue.mjs";
import { HARNESS_429_COOLDOWN_MS_DEFAULT } from "./harness-health.mjs";

test("quotaNoticeOf 识别豆包额度用完文本与 quota stopReason", () => {
  assert.equal(QUOTA_CONTINUE_PROMPT, "继续");
  assert.match(quotaNoticeOf({ stopReason: "end_turn", text: "本月额度已用完。升级到标准套餐以获得更多额度。" }) ?? "", /额度/);
  assert.equal(quotaNoticeOf({ stopReason: "quota_exhausted", text: "anything" }), "stopReason=quota_exhausted");
  assert.equal(quotaNoticeOf({ stopReason: "end_turn", text: "已完成实现，测试全部通过。" }), null);
  assert.equal(quotaNoticeOf({ stopReason: "end_turn", text: "我们讨论了 quota exhausted 的处理方案，" + "细节".repeat(700) }), null);
});

test("quotaNoticeOf / quotaNoticeInText 识别豆包配额错误 URL（含长 URL 与 URL 编码）", () => {
  const quotaUrl = "https://www.doubao.com/chat/?message_id=65243979659804674&enter_method=answer_quota_limit&feature_key=doubao_asynchronous_task&trigger_scene=total_quota_limit&payload=" + "x".repeat(1500);
  assert.match(quotaNoticeOf({ stopReason: "end_turn", text: quotaUrl }) ?? "", /quota_limit/);
  assert.match(quotaNoticeOf({ stopReason: "end_turn", text: "https://www.doubao.com/chat/?data=%7B%22trigger_scene%22%3A%22total_quota_limit%22%7D" }) ?? "", /quota_limit/);
  assert.match(quotaNoticeInText("facet chat exited 1: " + quotaUrl) ?? "", /quota_limit/);
  assert.equal(quotaNoticeOf({ stopReason: "end_turn", text: quotaUrl.replaceAll("quota", "status") }), null);
});

test("quotaNoticeInText 识别非零退出输出里的额度提示", () => {
  assert.match(quotaNoticeInText("facet chat exited 1: 本月额度已用完，请稍后重试") ?? "", /额度/);
  assert.match(quotaNoticeInText("HTTP 429 Too Many Requests") ?? "", /429|Too Many/i);
  assert.equal(quotaNoticeInText("Error: TASK_PLAN_REQUIRED"), null);
});

test("quotaContinueConfig 读取次数与间隔并容错", () => {
  assert.deepEqual(quotaContinueConfig({ TIDE_QUOTA_CONTINUE_MAX: "2", TIDE_QUOTA_CONTINUE_DELAY_MS: "1500" }), { max: 2, delayMs: 1500 });
  assert.deepEqual(quotaContinueConfig({}), { max: 10, delayMs: 5000 });
  assert.deepEqual(quotaContinueConfig({ TIDE_QUOTA_CONTINUE_MAX: "bad", TIDE_QUOTA_CONTINUE_DELAY_MS: "-1" }), { max: 10, delayMs: 5000 });
  assert.deepEqual(quotaContinueConfig({ TIDE_QUOTA_CONTINUE_MAX: "0", TIDE_QUOTA_CONTINUE_DELAY_MS: "0" }), { max: 0, delayMs: 0 });
});

test("quotaExhaustedCooldownMs：默认 30min，env 可覆盖，坏值回落默认", () => {
  assert.equal(quotaExhaustedCooldownMs({}), 30 * 60 * 1000);
  assert.equal(quotaExhaustedCooldownMs({ TIDE_QUOTA_EXHAUSTED_COOLDOWN_MS: "600000" }), 600000);
  assert.equal(quotaExhaustedCooldownMs({ TIDE_QUOTA_EXHAUSTED_COOLDOWN_MS: "0" }), 30 * 60 * 1000);
  assert.equal(quotaExhaustedCooldownMs({ TIDE_QUOTA_EXHAUSTED_COOLDOWN_MS: "bad" }), 30 * 60 * 1000);
  // 与 429 冷却分离：额度是账号级事实，不该套用 5 分钟的限流窗口。
  assert.notEqual(quotaExhaustedCooldownMs({}), HARNESS_429_COOLDOWN_MS_DEFAULT);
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

test("额度冷却只对 doubao-acp 生效，且必须真的调用（不许被短路）", () => {
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
  const src = readFileSync(path.join(root, "scripts/tide-run-backlog.mjs"), "utf8");
  const at = src.indexOf(`quota still exhausted after \${quotaContinues} continue(s)`);
  assert.ok(at > 0, "找不到额度耗尽分支");
  const window = src.slice(Math.max(0, at - 1800), at);
  // 作用域：必须显式限定在 doubao-acp 一个通道上——别的 harness 的额度语义不同，
  // 不能因为豆包月额度而冷却别的通道。
  assert.match(window, /canonicalHarnessName\([^)]*\)\s*===\s*"doubao-acp"/, "额度冷却没有限定在 doubao-acp");
  assert.match(window, /noteHarnessCooldown\("doubao-acp"/, "额度冷却的目标通道必须写死 doubao-acp，不能是「当前通道」变量");
  assert.match(window, /reason: "quota_exhausted"/, "额度冷却的 reason 必须是 quota_exhausted（不与 rate_limit 混桶）");
  // 真调用：排除被注释、被 `void 0 &&` 之类短路的情形。
  const active = window
    .split("\n")
    .filter((l) => !/^\s*(\/\/|\*)/.test(l))
    .join("\n");
  assert.match(active, /\n\s*noteHarnessCooldown\("doubao-acp", \{/, "noteHarnessCooldown 必须在活跃代码里被调用");
});