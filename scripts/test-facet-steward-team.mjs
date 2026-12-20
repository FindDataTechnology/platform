#!/usr/bin/env node
// ── facet-steward-team tests (add-facet-steward-team 1.1) ────────────────────
//
// Pins the 主理人团队 starter seed and its sequence entry:
//   - the seed passes the SAME shared template parser every official seed
//     clears (placeholder fill → parseFleetTemplate), with agents[] ↔
//     pack-preset posts 1:1 and NO cadence anywhere (five passive posts —
//     the team wakes when called, never on a timer);
//   - orchestration narrative: dispatch×4 (steward→four) + report×4
//     (four→steward), and every report edge follows the org tree;
//   - the STARTER_TEAMS entry is the single `steward` slot, leads the
//     sequence (design D1), and is SAME-SOURCED with the seed: the entry's
//     oneLine names every member title the seed declares, so a card can
//     never say N posts while the seed ships M.
//
// Run: node --test scripts/test-facet-steward-team.mjs

import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, "..");
const SEED_FILE = "facet-steward-team.seed.json";
const SEED_PATH = path.join(root, "docs/fleet-templates", SEED_FILE);

const { parseFleetTemplate } = await import("../server/fleet-template.js");
const { STARTER_TEAMS } = await import("../web/src/lib/packGuides.ts").catch(async () => {
  // Same plain-TS fallback the starter-sequence test uses (type stripping).
  const src = fs.readFileSync(path.join(root, "web/src/lib/packGuides.ts"), "utf8");
  const js = src
    .replace(/export interface[\s\S]*?\n}\n/g, "")
    .replace(/: PackGuide\b/g, "")
    .replace(/: StarterTeam\[\]/g, "")
    .replace(/: "steward" \| "preferred" \| "secondary" \| "advanced" \| "builder"/g, "")
    .replace(/: "preferred" \| "secondary" \| "advanced"/g, "")
    .replace(/: string;/g, ";")
    .replace(/: \[PackGuideStep, PackGuideStep, PackGuideStep\];/g, ";")
    .replace(/: PackPromptCard\[\];/g, ";");
  return import(`data:text/javascript;base64,${Buffer.from(js).toString("base64")}`);
});

const raw = JSON.parse(fs.readFileSync(SEED_PATH, "utf8"));
// The seed carries {{PACK_ID}} for the casting step to substitute — the same
// benign fill every official seed gets in the seed-library test.
const filled = JSON.parse(JSON.stringify(raw).replace(/\{\{([A-Z_]+)\}\}/g, (_, key) => (key === "PACK_ID" ? "pack_seed" : `${key.toLowerCase()}-ref`)));

test("seed passes the shared parser: five pack-preset posts, 1:1 agents, all passive", () => {
  const parsed = parseFleetTemplate(filled);
  assert.equal(parsed.ok, true, parsed.error);
  const members = parsed.template.members;
  assert.equal(members.length, 5, "five posts (主理人/寻队官/计划官/军师/书记)");

  // agents[] ↔ pack-preset posts 1:1 — every self-carried preset is bound by
  // exactly one post, no orphans.
  const boundPresetIds = members
    .filter((m) => m.target.kind === "pack-preset")
    .map((m) => m.target.presetId);
  assert.equal(boundPresetIds.length, members.length, "every post binds a self-carried pack-preset");
  assert.deepEqual([...boundPresetIds].sort(), raw.agents.map((a) => a.id).sort(), "agents[] 1:1 with posts");

  // All passive: no cadence posts — the steward team is called, not scheduled.
  assert.equal(members.filter((m) => m.cadence).length, 0, "five passive posts, zero cadence");
});

test("orchestration narrative: dispatch×4 steward→four, report×4 four→steward (tree-following)", () => {
  const parsed = parseFleetTemplate(filled);
  assert.equal(parsed.ok, true, parsed.error);
  const edges = parsed.template.orchestration?.edges ?? [];
  const dispatch = edges.filter((e) => e.kind === "dispatch");
  const report = edges.filter((e) => e.kind === "report");
  assert.ok(dispatch.length >= 4, `dispatch ≥ 4, found ${dispatch.length}`);
  assert.ok(report.length >= 4, `report ≥ 4, found ${report.length}`);
  for (const e of dispatch) assert.equal(e.from, "steward", `dispatch ${e.from}→${e.to} starts at the steward`);
  for (const e of report) {
    assert.equal(e.to, "steward", `report ${e.from}→${e.to} reports up to the steward`);
    // A report edge must follow the org tree (same rule the live validator pins).
    const child = parsed.template.members.find((m) => m.ref === e.from);
    assert.equal(child?.parentRef, "steward", `${e.from} is parented to the steward`);
  }
});

test("starter sequence: exactly one 自带 entry, leads the sequence, same-sourced with the seed", () => {
  const stewards = STARTER_TEAMS.filter((t) => t.role === "steward");
  assert.equal(stewards.length, 1, "exactly one steward slot");
  const entry = stewards[0];
  assert.equal(STARTER_TEAMS[0], entry, "自带球队 leads the sequence (design D1: 自带 → 首选 → 造队 → …)");
  assert.equal(entry.seedFile, SEED_FILE);
  assert.equal(entry.name, raw.fleet.name, "card name === seed fleet name");
  assert.ok(fs.existsSync(path.join(root, "docs/fleet-templates", entry.seedFile)), `${entry.seedFile} exists`);

  // Same source: the card's oneLine must name every member title the seed
  // declares — no "卡说 N 岗实为 M 岗" drift.
  const titles = raw.fleet.members.map((m) => m.title);
  assert.equal(titles.length, 5);
  for (const title of titles) {
    assert.ok(entry.oneLine.includes(title), `card oneLine names the seed post '${title}'`);
  }
});
