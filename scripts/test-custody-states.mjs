// Settings → Storage readout states (openspec: customer-data-custody 5.3).
//
// The three copy states 5.3 requires must be distinguishable from the summary
// alone: no backup, drill failed, target unreachable. Every branch below is a
// real shape GET /api/storage/summary can return.
import test from "node:test";
import assert from "node:assert/strict";
import { deriveBackupState, parsePolicyInput, targetError } from "../web/src/lib/custodyState.ts";

const run = (patch) => ({ status: "ready", usable: false, error: null, startedAt: "2026-12-02T00:00:00.000Z", lastDrill: null, ...patch });

test("no backups: configured target with no run yet", () => {
  assert.equal(deriveBackupState({ configured: true, enabled: true, lastRun: null }), "none");
});

test("drill failed: ready backup whose latest drill did not pass", () => {
  assert.equal(
    deriveBackupState({
      configured: true,
      enabled: true,
      lastRun: run({ lastDrill: { at: "2026-12-02T00:05:00.000Z", ok: false, detail: "hash mismatch" } }),
    }),
    "drill-failed",
  );
});

test("target unreachable: no target configured outranks everything", () => {
  assert.equal(deriveBackupState({ configured: false, enabled: false, lastRun: null }), "unreachable");
});

test("target unreachable: failed run naming the target/socket", () => {
  assert.equal(
    deriveBackupState({
      configured: true,
      enabled: true,
      lastRun: run({ status: "failed", error: "backup target not configured (RustFS endpoint/bucket/credentials)" }),
    }),
    "unreachable",
  );
  assert.equal(
    deriveBackupState({ configured: true, enabled: true, lastRun: run({ status: "failed", error: "connect ECONNREFUSED 203.0.113.10:9000" }) }),
    "unreachable",
  );
});

test("distinguish a generic backup failure from an unreachable target", () => {
  assert.equal(
    deriveBackupState({ configured: true, enabled: true, lastRun: run({ status: "failed", error: "archive build failed: ENOENT" }) }),
    "backup-failed",
  );
});

test("ready but never drilled is 待验证, not a failure", () => {
  assert.equal(deriveBackupState({ configured: true, enabled: true, lastRun: run({}) }), "unverified");
});

test("usable only after a successful drill", () => {
  assert.equal(
    deriveBackupState({
      configured: true,
      enabled: true,
      lastRun: run({ usable: true, lastDrill: { at: "2026-12-02T00:05:00.000Z", ok: true, detail: null } }),
    }),
    "usable",
  );
});

test("running is in-progress, not a failure", () => {
  assert.equal(deriveBackupState({ configured: true, enabled: true, lastRun: run({ status: "running" }) }), "in-progress");
});

test("targetError only matches target/socket wording", () => {
  assert.equal(targetError("RustFS read failed: 503"), true);
  assert.equal(targetError("upload failed: 403"), true);
  assert.equal(targetError(null), false);
  assert.equal(targetError("zip entry missing"), false);
});

test("policy input: whole non-negative numbers only", () => {
  assert.deepEqual(parsePolicyInput({ windowDays: "0", keepLast: "0" }), { ok: true, windowDays: 0, keepLast: 0 });
  assert.deepEqual(parsePolicyInput({ windowDays: "30", keepLast: "" }), { ok: true, windowDays: 30, keepLast: 0 });
  assert.deepEqual(parsePolicyInput({ windowDays: "7", keepLast: "3" }), { ok: true, windowDays: 7, keepLast: 3 });
});

test("policy input: negatives, fractions and blanks are refused, not coerced", () => {
  // A typo in a deletion policy must not silently become a different policy.
  assert.deepEqual(parsePolicyInput({ windowDays: "-1", keepLast: "0" }), { ok: false, error: "windowDays" });
  assert.deepEqual(parsePolicyInput({ windowDays: "1.5", keepLast: "0" }), { ok: false, error: "windowDays" });
  assert.deepEqual(parsePolicyInput({ windowDays: "", keepLast: "0" }), { ok: false, error: "windowDays" });
  assert.deepEqual(parsePolicyInput({ windowDays: "0", keepLast: "-2" }), { ok: false, error: "keepLast" });
  assert.deepEqual(parsePolicyInput({ windowDays: "0", keepLast: "two" }), { ok: false, error: "keepLast" });
});
