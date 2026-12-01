// Steward business-profile merge tests (optimize-steward-default-agent 2.2/2.3).
// Pure — no db, no server. Run: node --test scripts/test-steward-profile.mjs

import test from "node:test";
import assert from "node:assert/strict";
import { mergeBusinessProfile, summarizeProfile, mergeProfileForMatching, LIST_CAP, ITEM_CAP } from "../server/steward-profile.js";

test("merge joins, dedups (case/space-insensitive), and keeps all fields", () => {
  const { profile, changed } = mergeBusinessProfile(
    { goals: ["做跨境电商"], pains: ["合规不清"] },
    { goals: ["  做跨境电商 ", "盯汇率"], constraints: ["预算有限"] },
  );
  assert.equal(changed, true);
  assert.deepEqual(profile.goals, ["做跨境电商", "盯汇率"]); // deduped, trimmed
  assert.deepEqual(profile.pains, ["合规不清"]);
  assert.deepEqual(profile.constraints, ["预算有限"]);
  assert.deepEqual(profile.assets, []);
  assert.equal(profile.note, "");
});

test("no-op patch reports changed=false and does not invent fields", () => {
  const base = { goals: ["a"], constraints: [], pains: [], assets: [], note: "x" };
  const { profile, changed } = mergeBusinessProfile(base, {});
  assert.equal(changed, false);
  assert.deepEqual(profile, base);
});

test("note replace when provided, preserved otherwise", () => {
  const a = mergeBusinessProfile({ note: "old" }, {}).profile;
  assert.equal(a.note, "old");
  const b = mergeBusinessProfile({ note: "old" }, { note: "  new  " }).profile;
  assert.equal(b.note, "new");
});

test("list cap keeps the most recent items; item length capped", () => {
  const many = Array.from({ length: LIST_CAP + 5 }, (_, i) => `g${i}`);
  const { profile } = mergeBusinessProfile({}, { goals: many });
  assert.equal(profile.goals.length, LIST_CAP);
  assert.equal(profile.goals.at(-1), `g${LIST_CAP + 4}`); // tail kept
  const long = "x".repeat(ITEM_CAP + 50);
  const trimmed = mergeBusinessProfile({}, { goals: [long] }).profile.goals[0];
  assert.equal(trimmed.length, ITEM_CAP);
});

test("summarizeProfile marks empty fields as missing (未采集)", () => {
  const s = summarizeProfile({ goals: ["a"], pains: ["b"] });
  assert.equal(s.counts.goals, 1);
  assert.deepEqual(s.missing.sort(), ["assets", "constraints"]);
});


test("mergeProfileForMatching folds intent + remembered memory for the sweep", () => {
  const m = mergeProfileForMatching({
    intent: { roles: ["stock", "legal"], note: "做跨境电商" },
    memory: { goals: ["盯汇率"], pains: ["合规不清"], constraints: [], note: "预算有限" },
  });
  assert.deepEqual(m.roles, ["stock", "legal"]);
  for (const s of ["做跨境电商", "预算有限", "盯汇率", "合规不清"]) assert.ok(m.note.includes(s), s);
});

test("mergeProfileForMatching tolerates empty/missing inputs", () => {
  assert.deepEqual(mergeProfileForMatching({}), { roles: [], note: "" });
  assert.deepEqual(mergeProfileForMatching({ intent: { roles: "x" } }).roles, []);
});
