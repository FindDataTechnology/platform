// Cadence declaration and occurrence math (facet-work-route 3.1/3.3). Only
// three portable forms exist; everything else is a structured rejection with
// the legal shape in the error. Occurrence math is pure and DST-safe.

import { test } from "node:test";
import assert from "node:assert/strict";
import {
  parseCadence,
  nextOccurrence,
  occurrencesBetween,
  cadencePeriodMs,
  CADENCE_KINDS,
} from "../packages/facet-kernel/src/work.js";

function rejection(fn) {
  try {
    fn();
    return null;
  } catch (err) {
    return err;
  }
}

test("three forms: cron + explicit IANA tz, absolute at, every 1–200 × unit", () => {
  const cron = parseCadence({ cron: "*/15 9-18 * * 1-5", tz: "Asia/Shanghai" });
  assert.equal(cron.kind, "cron");
  assert.equal(cron.tz, "Asia/Shanghai");

  const at = parseCadence({ at: "2026-12-09T09:00:00+08:00" });
  assert.equal(at.kind, "at");
  assert.equal(at.at, "2026-12-09T01:00:00.000Z");

  const every = parseCadence({ every: { number: 40, unit: "day" }, anchor: "2026-01-01T00:00:00Z" });
  assert.equal(every.kind, "every");
  assert.equal(every.stepMs, 40 * 86_400_000);
  assert.deepEqual([...CADENCE_KINDS], ["cron", "at", "every"]);
});

test("6-field / seconds / macros / missing tz are rejected with the legal shape", () => {
  for (const [label, cadence, pattern] of [
    ["6-field", { cron: "0 0 9 * * *", tz: "Asia/Shanghai" }, /5-field/],
    ["macro", { cron: "@daily", tz: "Asia/Shanghai" }, /macro/],
    ["no tz", { cron: "0 9 * * *" }, /IANA tz/],
    ["bad tz", { cron: "0 9 * * *", tz: "Shanghai" }, /IANA zone/],
    ["epoch at", { at: 1790000000000 }, /ISO timestamp/],
  ]) {
    const err = rejection(() => parseCadence(cadence));
    assert.ok(err, `${label} must be rejected`);
    assert.equal(err.code, "INVALID_CADENCE", label);
    assert.ok(pattern.test(err.message), `${label}: ${err.message}`);
    assert.ok(err.details?.legal, `${label} carries the legal shape`);
  }
});

test("every bounds and shared options fail closed", () => {
  for (const [label, cadence, message] of [
    ["n=0", { every: { number: 0, unit: "minute" }, anchor: "2026-01-01T00:00:00Z" }, /1–200/],
    ["n=201", { every: { number: 201, unit: "hour" }, anchor: "2026-01-01T00:00:00Z" }, /1–200/],
    ["unit", { every: { number: 2, unit: "second" }, anchor: "2026-01-01T00:00:00Z" }, /minute\|hour\|day\|week/],
    ["no anchor", { every: { number: 2, unit: "day" } }, /anchor/],
    ["maxRuns on at", { at: "2026-12-09T00:00:00Z", maxRuns: 2 }, /recurring/],
    ["catchUp without tolerance", { cron: "0 9 * * *", tz: "UTC", missPolicy: "catchUpOnce" }, /toleranceMs/],
    ["tolerance without catchUp", { cron: "0 9 * * *", tz: "UTC", toleranceMs: 1000 }, /catchUpOnce/],
    ["unknown key", { cron: "0 9 * * *", tz: "UTC", seconds: 0 }, /unknown field/],
    ["two forms", { cron: "0 9 * * *", tz: "UTC", every: { number: 1, unit: "hour" }, anchor: "2026-01-01T00:00:00Z" }, /exactly one form/],
  ]) {
    const err = rejection(() => parseCadence(cadence));
    assert.ok(err, label);
    assert.equal(err.code, "INVALID_CADENCE", label);
    assert.ok(message.test(err.message), `${label}: ${err.message}`);
  }
});

test("cron refuses the non-portable field vocabulary", () => {
  for (const expr of ["0 9 * * 1#2", "0 9 ? * *", "0 9 L * *", "0 9 * * 1,2,3,4,5,6,7,8"]) {
    const err = rejection(() => parseCadence({ cron: expr, tz: "UTC" }));
    assert.ok(err, expr);
    assert.match(err.message, /5-field|not supported|out of range/);
  }
});

test("cron occurrence: 09:00 local keeps its wall time across DST", () => {
  const c = parseCadence({ cron: "0 9 * * *", tz: "America/New_York" });
  let cursor = Date.parse("2027-03-01T00:00:00Z");
  for (let i = 0; i < 6; i++) {
    cursor = nextOccurrence(c, cursor);
    const wall = new Intl.DateTimeFormat("en-US", {
      timeZone: "America/New_York", hourCycle: "h23", hour: "2-digit", minute: "2-digit",
    }).format(new Date(cursor));
    assert.equal(wall, "09:00", `occurrence ${i} stayed at 09:00 local`);
  }
});

test("cron occurrence: a DST-gap wall time is skipped, not shifted silently", () => {
  const c = parseCadence({ cron: "30 2 * * *", tz: "America/New_York" });
  const first = nextOccurrence(c, Date.parse("2027-03-13T00:00:00Z"));
  const second = nextOccurrence(c, first);
  // 2027-03-14 02:30 does not exist (spring forward); the next real reading is
  // 03-15. The schedule never invents an approximation.
  assert.equal(new Date(first).toISOString(), "2027-03-13T07:30:00.000Z");
  assert.equal(new Date(second).toISOString(), "2027-03-15T06:30:00.000Z");
});

test("a cron cadence that went through the store (JSON round-trip) still yields occurrences", () => {
  // The store persists the normalized cadence as JSON: Set fields inside
  // `parsed` arrive as `{}`. Occurrence math must re-derive the parse from
  // `expr` instead of trusting the round-tripped Sets.
  const stored = JSON.parse(JSON.stringify(parseCadence({ cron: "0 22 * * *", tz: "UTC" })));
  assert.equal(nextOccurrence(stored, Date.parse("2026-12-23T00:00:00Z")), Date.parse("2026-12-23T22:00:00Z"));
  assert.deepEqual(
    occurrencesBetween(stored, Date.parse("2026-12-23T00:00:00Z"), Date.parse("2026-12-25T00:00:00Z")),
    { count: 2, capped: false },
  );
});

test("every 40 days steps on the anchor grid, never a cron approximation", () => {
  const c = parseCadence({ every: { number: 40, unit: "day" }, anchor: "2026-01-01T00:00:00Z" });
  const times = [];
  let cursor = Date.parse("2026-01-01T00:00:00Z");
  for (let i = 0; i < 3; i++) {
    cursor = nextOccurrence(c, cursor);
    times.push(new Date(cursor).toISOString());
  }
  assert.deepEqual(times, [
    "2026-02-10T00:00:00.000Z",
    "2026-03-22T00:00:00.000Z",
    "2026-05-01T00:00:00.000Z",
  ]);
  assert.equal(cadencePeriodMs(c), 40 * 86_400_000);
});

test("occurrencesBetween counts the window, bounded and flagged", () => {
  const c = parseCadence({ every: { number: 10, unit: "minute" }, anchor: "2026-01-01T00:00:00Z" });
  const window = occurrencesBetween(c, Date.parse("2026-01-01T00:10:00Z"), Date.parse("2026-01-01T00:35:00Z"));
  assert.equal(window.count, 2, "grid points 00:20 and 00:30 fall inside (00:10, 00:35]");
  assert.equal(window.capped, false);
  const one = parseCadence({ at: "2026-01-01T00:20:00Z" });
  assert.equal(occurrencesBetween(one, Date.parse("2026-01-01T00:10:00Z"), Date.parse("2026-01-01T00:30:00Z")).count, 1);
});

test("pause is a declaration flag, not a scheduling side effect", () => {
  const c = parseCadence({ cron: "0 9 * * *", tz: "UTC", paused: true, maxRuns: 3 });
  assert.equal(c.paused, true);
  assert.equal(c.maxRuns, 3);
});
