// Consumer tests: context pack budget/language from an interaction profile.
import test from "node:test";
import assert from "node:assert/strict";
import { buildContextPack, renderContextPackMarkdown } from "../lib/work-narrative-context.js";
import { SYSTEM_DEFAULT_PROFILE_CONFIG } from "../lib/collab-profiles.js";

const clone = (v) => JSON.parse(JSON.stringify(v));
const NOW = 1_800_000_000_000;
const narrative = {
  narrativeId: "goal:g-profile",
  kind: "goal",
  subjectId: "g-profile",
  title: "目标：交互 profile",
  objective: "让上下文预算和语言来自 profile",
  status: "active",
  phase: "local_converging",
  summary: "进行中 · 第 1 轮",
  nextAction: "读取 profile",
  evidence: [{ kind: "test", label: "测试", value: "npm test" }],
  metadata: { refs: ["goal:g-profile"] },
  lastSeq: 1,
  updatedAt: NOW,
};
const events = [
  { eventId: "ev-1", seq: 1, kind: "goal_declared", title: "目标声明", body: "", occurredAt: NOW - 1000, evidence: [] },
];

test("buildContextPack consumes profile tokenBudget + language and marks fallback", () => {
  const config = clone(SYSTEM_DEFAULT_PROFILE_CONFIG);
  config.context.tokenBudget = 900;
  config.context.language = "en";
  const pack = buildContextPack({
    narrative,
    events,
    role: "worker",
    harness: "doubao-acp",
    profileId: "exec-weekly",
    profileVersion: "v2",
    tenantId: "default",
    profileFallback: false,
    profileConfig: config,
    language: "en",
    now: NOW,
  });
  assert.equal(pack.budget.tokenBudget, 900);
  assert.equal(pack.profile.language, "en");
  assert.equal(pack.profileSource, "store");
  assert.equal(pack.language, "en");
  const md = renderContextPackMarkdown(pack);
  assert.match(md, /^# Agent context pack:/);
  assert.match(md, /> profile exec-weekly@v2/);
  assert.match(md, /## Objective/);

  const fallbackConfig = clone(SYSTEM_DEFAULT_PROFILE_CONFIG);
  const fallbackPack = buildContextPack({
    narrative,
    events,
    role: "worker",
    harness: "doubao-acp",
    profileId: "system-default",
    profileVersion: "v1",
    tenantId: "default",
    profileFallback: true,
    profileConfig: fallbackConfig,
    now: NOW,
  });
  assert.equal(fallbackPack.budget.tokenBudget, 2400);
  assert.equal(fallbackPack.profile.language, "zh-CN");
  assert.equal(fallbackPack.profileSource, "system-default");
  assert.equal(fallbackPack.profile.profileFallback, true);
  const zhMd = renderContextPackMarkdown(fallbackPack);
  assert.match(zhMd, /## 目标/);
  assert.match(zhMd, /> profile system-default@v1/);
});

test("buildContextPack explicit tokenBudget overrides profile budget", () => {
  const config = clone(SYSTEM_DEFAULT_PROFILE_CONFIG);
  config.context.tokenBudget = 900;
  const pack = buildContextPack({ narrative, events, tokenBudget: 1500, profileConfig: config, profileFallback: false, now: NOW });
  assert.equal(pack.budget.tokenBudget, 1500);
  assert.equal(pack.profile.language, "zh-CN");
});

test("work-narratives board consumes profile API for density/layout/fields/language/fallback", async () => {
  const fs = await import("node:fs");
  const path = await import("node:path");
  const { fileURLToPath } = await import("node:url");
  const html = fs.readFileSync(path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../facet/web/public/work-narratives.html"), "utf8");
  for (const needle of [
    "/api/collab/profiles/resolve",
    "/api/collab/profiles${",
    "profile-select",
    "profile-banner",
    "profileFallback=true",
    "dataset.density",
    "dataset.layout",
    "hide-f-${field}",
    "DEFAULT_PROFILE_CONFIG",
    "data-field=\"summary\"",
    "profileQueryString()",
  ]) assert.ok(html.includes(needle), `board missing ${needle}`);
});
