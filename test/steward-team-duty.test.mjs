import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import assert from "node:assert/strict";
import {
  STEWARD_DUTIES,
  WATCH_CAPABILITIES,
  buildDutyPrompt,
  planDutyRun,
  resolveDuty,
  resolveDutyAssignee,
  roleCapabilities,
} from "../lib/steward-team-duty.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const manifest = JSON.parse(fs.readFileSync(path.join(ROOT, "packs/facet-steward-team/manifest.json"), "utf8"));
const seed = JSON.parse(fs.readFileSync(path.join(ROOT, "docs/fleet-templates/facet-steward-team.seed.json"), "utf8"));

test("pack manifest declares watch capabilities on the right roles (no sixth watch post, scout empty)", () => {
  const caps = roleCapabilities(manifest);
  assert.deepEqual(caps.get("planner"), ["watch.observe", "watch.report"]);
  assert.deepEqual(caps.get("strategist"), ["watch.diagnose", "watch.observe", "watch.report"]);
  assert.deepEqual(caps.get("steward"), ["watch.act", "watch.escalate"]);
  assert.deepEqual(caps.get("scribe"), ["watch.record"]);
  assert.deepEqual(caps.get("scout"), []);
  assert.equal(manifest.agents.length, 5, "must stay five posts — duty is a capability, not a new post");
  assert.ok(caps.get("steward").includes("watch.act"), "steward holds the gated watch.act capability");
  for (const id of ["planner", "strategist", "scribe", "scout"]) assert.ok(!caps.get(id).includes("watch.act"), `${id} must not hold watch.act`);
});

test("seed is the same capability source of truth as the shipped pack manifest", () => {
  const packCaps = Object.fromEntries([...roleCapabilities(manifest)].map(([id, caps]) => [id, caps]));
  const seedCaps = Object.fromEntries([...roleCapabilities(seed)].map(([id, caps]) => [id, caps]));
  assert.deepEqual(seedCaps, packCaps);
  const packSkill = manifest.skills.find((s) => s.name === "steward-duty");
  const seedSkill = seed.skills.find((s) => s.name === "steward-duty");
  assert.ok(packSkill?.content && seedSkill?.content, "steward-duty skill missing");
  assert.equal(seedSkill.content, packSkill.content);
  assert.match(packSkill.content, /watch\.observe/);
  assert.match(packSkill.content, /默认只读/);
});

test("tide-watch picks planner as primary watcher", () => {
  const r = resolveDuty({ manifest, duty: "tide-watch" });
  assert.equal(r.ok, true);
  assert.equal(r.assignee.id, "planner");
  assert.equal(r.ownerTeam, "facet-steward-team");
  assert.deepEqual(r.capabilities, ["watch.observe", "watch.report"]);
  assert.equal(r.escalation.role.id, "steward");
  assert.equal(r.escalation.capability, WATCH_CAPABILITIES.escalate);
});

test("tide-watch falls through to strategist when planner is unavailable", () => {
  const r = resolveDuty({ manifest, duty: "tide-watch", unavailable: ["planner"] });
  assert.equal(r.ok, true);
  assert.equal(r.assignee.id, "strategist");
});

test("no eligible role is an honest failure — never falls back to a default post", () => {
  const r = resolveDuty({ manifest, duty: "tide-watch", unavailable: ["planner", "strategist"] });
  assert.equal(r.ok, false);
  assert.equal(r.error.code, "NO_ELIGIBLE_ROLE");
  assert.match(r.error.message, /watch\.observe/);
});

test("capability requirement is strict: planner cannot take diagnosis alone", () => {
  const r = resolveDuty({ manifest, duty: "tide-diagnose", unavailable: ["strategist"] });
  assert.equal(r.ok, false);
  assert.equal(r.error.code, "NO_ELIGIBLE_ROLE");
  assert.match(r.error.message, /watch\.diagnose/);
  const ok = resolveDuty({ manifest, duty: "tide-diagnose" });
  assert.equal(ok.ok, true);
  assert.equal(ok.assignee.id, "strategist");
});

test("resolveDutyAssignee rejects malformed manifests and empty requires", () => {
  assert.equal(resolveDutyAssignee({ manifest: {}, requires: ["watch.observe"] }).error.code, "INVALID_MANIFEST");
  assert.equal(resolveDutyAssignee({ manifest, requires: [] }).error.code, "INVALID_REQUIRES");
  const unknown = resolveDuty({ manifest, duty: "not-a-duty" });
  assert.equal(unknown.ok, false);
  assert.equal(unknown.error.code, "UNKNOWN_DUTY");
});

test("planDutyRun builds prompt carrying runbook, input and honest JSON contract", () => {
  const plan = planDutyRun({
    manifest,
    duty: STEWARD_DUTIES["tide-watch"],
    input: { heartbeatAgeMs: 120, diskFreeGb: 14 },
  });
  assert.equal(plan.ok, true);
  assert.equal(plan.assignee.id, "planner");
  assert.match(plan.prompt, /Tide\/Facet 定时值守/);
  assert.match(plan.prompt, /按只读 runbook/);
  assert.match(plan.prompt, /heartbeatAgeMs/);
  assert.match(plan.prompt, /"status":"healthy\|issue\|unknown"/);
  assert.match(plan.prompt, /"needsUserDecision":false/);
  assert.match(buildDutyPrompt({ duty: STEWARD_DUTIES["tide-diagnose"] }), /异常诊断/);
});

test("resolution does not mutate the manifest", () => {
  const before = JSON.stringify(manifest);
  resolveDuty({ manifest, duty: "tide-watch" });
  resolveDutyAssignee({ manifest, requires: ["watch.diagnose"] });
  assert.equal(JSON.stringify(manifest), before);
});