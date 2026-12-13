// jobs.json reconciliation (facet-work-route 3.2): the report must account for
// EVERY record and every rejection must name the legal shape + a transcription
// suggestion. A silent drop is the failure this test exists to prevent.

import { test } from "node:test";
import assert from "node:assert/strict";
import { compatReport, translateJob } from "../scripts/facet-work-compat.mjs";

const base = {
  id: "job_1",
  trigger: "schedule",
  type: "recurring",
  prompt: "do it",
};

test("cron with a legacy null tz is accepted with UTC made explicit", () => {
  const out = translateJob({ ...base, cron: "0 9 * * *", tz: null });
  assert.equal(out.status, "accepted");
  assert.equal(out.cadence.kind, "cron");
  assert.equal(out.cadence.tz, "UTC");
  assert.ok(out.notes.some((note) => note.includes("tz was null")));
});

test("interval is declared as every, never approximated to cron", () => {
  const out = translateJob({ ...base, interval: { number: 40, unit: "day" }, anchor: "2026-01-01T00:00:00Z" });
  assert.equal(out.status, "accepted");
  assert.equal(out.cadence.kind, "every");
  assert.equal(out.cadence.every.number, 40);
  assert.equal(out.cadence.every.unit, "day");
});

test("one-shot absolute time is accepted; manual tasks are explicitly excluded", () => {
  const once = translateJob({ ...base, type: "once", cron: null, when: "2026-12-09T00:00:00Z" });
  assert.equal(once.status, "accepted");
  assert.equal(once.cadence.kind, "at");
  const manual = translateJob({ ...base, trigger: "manual", type: "manual" });
  assert.equal(manual.status, "excluded");
  assert.match(manual.reason, /manual task/);
});

test("rejections carry the legal shape and a suggestion — no silent drop", () => {
  const sixField = translateJob({ ...base, cron: "0 0 9 * * *", tz: "Asia/Shanghai" });
  assert.equal(sixField.status, "rejected");
  assert.match(sixField.reason, /6-field/);
  assert.ok(sixField.suggestion);
  const macro = translateJob({ ...base, cron: "@daily", tz: "UTC" });
  assert.equal(macro.status, "rejected");
  assert.ok(macro.suggestion);
  const badInterval = translateJob({ ...base, cron: null, interval: { number: 0, unit: "minute" }, anchor: "2026-01-01T00:00:00Z" });
  assert.equal(badInterval.status, "rejected");
  assert.match(badInterval.reason, /1–200/);
});

test("report covers every input record and every rejection is explained", () => {
  const jobs = [
    { ...base, id: "a", cron: "0 9 * * *", tz: "UTC" },
    { ...base, id: "b", trigger: "manual", type: "manual" },
    { ...base, id: "c", cron: "bad expr here", tz: "UTC" },
    { ...base, id: "d", cron: "0 0 9 * * *", tz: "UTC" },
    { ...base, id: "e", interval: { number: 2, unit: "hour" }, anchor: "2026-01-01T00:00:00Z" },
  ];
  const report = compatReport(jobs);
  assert.equal(report.total, jobs.length);
  assert.equal(report.items.length, jobs.length);
  assert.equal(report.accepted + report.excluded + report.rejected, jobs.length);
  for (const item of report.items) {
    assert.ok(["accepted", "excluded", "rejected"].includes(item.status));
    if (item.status === "rejected") {
      assert.ok(item.reason, `${item.id} has a reason`);
      assert.ok(item.suggestion, `${item.id} has a suggestion`);
      assert.ok(item.legal, `${item.id} carries the legal shape`);
    }
  }
  assert.equal(report.accepted, 2);
  assert.equal(report.excluded, 1);
  assert.equal(report.rejected, 2);
});
