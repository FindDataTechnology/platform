// Interval schedule text parity (fix-cron-state-interval-and-update-broadcast
// 2.1/2.2/4.1): an interval task has type "recurring" and cron === null, so the
// old formatter rendered blank (mini-program) / "" (app) / "on demand" (web).
// Both shared formatters must read job.interval and phrase the every-N rule.
//
// Node's built-in type stripping imports the real .ts helpers; their only
// imports are `import type` (erased), so no build or node_modules is needed.

import { test } from "node:test";
import assert from "node:assert/strict";
import { describeJobSchedule as describeWeb } from "../web/src/lib/cron-text.ts";
import { describeJobSchedule as describeMp } from "../miniapp/src/lib/cron-text.ts";

// Fake TFunction: encode the chosen key + options so the test can assert which
// branch ran and that `n` reached the message.
const fakeT = (_key, opts) => `${_key}|${JSON.stringify(opts ?? {})}`;

const base = {
  type: "recurring",
  cron: null,
  when: null,
  tz: null,
};

test("web: interval task reads job.interval, never falls to onDemand", () => {
  const job = { ...base, interval: { number: 3, unit: "hour" } };
  const text = describeWeb(fakeT, job, "en");
  assert.equal(text, 'tasks.schedule.everyNHours|{"n":3}');
  assert.ok(!text.includes("onDemand"));
});

test("web: every interval unit maps to its own message key", () => {
  for (const [unit, key] of [
    ["minute", "tasks.schedule.everyNMinutes"],
    ["hour", "tasks.schedule.everyNHours"],
    ["day", "tasks.schedule.everyNDays"],
    ["week", "tasks.schedule.everyNWeeks"],
  ]) {
    const text = describeWeb(fakeT, { ...base, interval: { number: 2, unit } }, "en");
    assert.equal(text, `${key}|{"n":2}`, unit);
  }
});

test("mini-program: interval task renders 每 N <unit>", () => {
  const job = { ...base, interval: { number: 3, unit: "hour" } };
  assert.equal(describeMp(job), "每 3 小时");
  assert.equal(describeMp({ ...base, interval: { number: 5, unit: "minute" } }), "每 5 分钟");
  assert.equal(describeMp({ ...base, interval: { number: 1, unit: "day" } }), "每 1 天");
  assert.equal(describeMp({ ...base, interval: { number: 2, unit: "week" } }), "每 2 周");
});

test("both clients agree on the interval number and unit semantics", () => {
  const job = { ...base, interval: { number: 4, unit: "day" } };
  const web = describeWeb(fakeT, job, "en");
  const mp = describeMp(job);
  // Same count, both say "day" (web key / zh literal); neither is blank/onDemand.
  assert.match(web, /everyNDays\|{"n":4}/);
  assert.equal(mp, "每 4 天");
});

test("cron tasks still format as before (no regression)", () => {
  const t = (key, opts) => (key === "tasks.schedule.daily" ? `daily at ${opts.time}` : key);
  assert.equal(describeWeb(t, { ...base, cron: "0 9 * * *" }, "en"), "daily at 09:00");
});
