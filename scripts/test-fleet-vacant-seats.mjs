#!/usr/bin/env node
// ── Fleet vacant-seat read-face tests (name-vacant-fleet-seats) ──────────────
//
// The provisioner already returns per-item `missing`/`conflicts` with
// `{ref,title,kind}` (conflicts also carry the occupying fleet/post). The old
// wizard collapsed them into a bare count. These tests pin the new read face:
//
//   1. a payload with several seats of DIFFERENT kind yields one row per seat,
//      each with its OWN cause label + next step — not just a total;
//   2. the same holds in all five locales (en/zh-CN/es/fr/ja), so kind → copy
//      parity can never silently rot;
//   3. conflicts are a separate group whose cause is "target taken", distinct
//      from missing-cause, and carry the occupying fleet/post;
//   4. an unknown kind is listed with the generic fallback, never hidden;
//   5. the component actually renders these rows (source assertion — web has
//      no DOM runner, this is the repo's component-test convention).
//
// Run: node --test scripts/test-fleet-vacant-seats.mjs

import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { buildVacantSeats, VACANT_KIND_KEYS } from "../web/src/lib/fleet-vacant-seats.ts";

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, "..");
const LOCALES = ["en", "zh-CN", "es", "fr", "ja"];

function loadLocale(l) {
  return JSON.parse(fs.readFileSync(path.join(root, "web/src/locales", l, "common.json"), "utf8"));
}

function getByPath(obj, key) {
  let cur = obj;
  for (const part of key.split(".")) {
    if (cur == null || typeof cur !== "object") return undefined;
    cur = cur[part];
  }
  return cur;
}

// Minimal i18next stand-in: resolve nested key, interpolate {{vars}}, and
// return the key itself when absent so a missing translation is detectable.
function makeT(locale) {
  const data = loadLocale(locale);
  return (key, opts) => {
    const raw = getByPath(data, key);
    if (typeof raw !== "string") return key;
    return raw.replace(/\{\{\s*(\w+)\s*\}\}/g, (_, name) => String(opts?.[name] ?? `{{${name}}}`));
  };
}

const MISSING = [
  { ref: "m1", title: "行情岗", kind: "tool" },
  { ref: "m2", title: "策略岗", kind: "pack-preset" },
  { ref: "m3", title: "监察岗", kind: "auditor" },
];
const CONFLICTS = [
  { ref: "c1", title: "研究岗", kind: "existing-persona", occupiedBy: { fleetId: "f1", fleetName: "Alpha队", postTitle: "研究员" } },
  { ref: "c2", title: "数据岗", kind: "existing-cluster", intraTemplate: true },
];

test("multi-kind missing payload renders one actionable row per seat (all locales)", () => {
  for (const locale of LOCALES) {
    const t = makeT(locale);
    const seats = buildVacantSeats(MISSING, CONFLICTS, t);

    // one row per seat — not a total
    assert.equal(seats.missing.length, MISSING.length, `${locale}: missing row count`);
    assert.deepEqual(seats.missing.map((s) => s.title), MISSING.map((s) => s.title), `${locale}: titles preserved`);

    // each row carries its OWN cause + next step
    for (const row of seats.missing) {
      assert.ok(row.cause && !row.cause.startsWith("packs."), `${locale}: cause for ${row.kind} resolved`);
      assert.ok(row.nextStep && !row.nextStep.startsWith("packs."), `${locale}: next step for ${row.kind} resolved`);
    }
    const causes = new Set(seats.missing.map((s) => s.cause));
    assert.equal(causes.size, MISSING.length, `${locale}: causes are distinct across kinds`);
    const steps = new Set(seats.missing.map((s) => s.nextStep));
    assert.equal(steps.size, MISSING.length, `${locale}: next steps are distinct across kinds`);

    // causes match the locale's per-kind copy exactly
    assert.equal(seats.missing[0].cause, getByPath(loadLocale(locale), "packs.wizard.vacantKind.tool.cause"));
    assert.equal(seats.missing[1].cause, getByPath(loadLocale(locale), "packs.wizard.vacantKind.pack-preset.cause"));
  }
});

test("conflicts form a separate group with a distinct cause and occupying detail", () => {
  for (const locale of LOCALES) {
    const t = makeT(locale);
    const data = loadLocale(locale);
    const seats = buildVacantSeats(MISSING, CONFLICTS, t);

    assert.equal(seats.conflicts.length, CONFLICTS.length, `${locale}: conflict row count`);
    const conflictCause = data.packs.wizard.vacantKind.conflict.cause;

    // conflict cause is its own cause, distinguishable from a missing cause
    for (const row of seats.conflicts) {
      assert.equal(row.cause, conflictCause, `${locale}: conflict cause`);
      assert.ok(!seats.missing.some((m) => m.cause === row.cause), `${locale}: conflict cause differs from missing causes`);
    }
    // cross-fleet occupancy names the fleet + post; intra-template uses its own copy
    assert.ok(seats.conflicts[0].occupied.includes("Alpha队"), `${locale}: occupying fleet named`);
    assert.ok(seats.conflicts[0].occupied.includes("研究员"), `${locale}: occupying post named`);
    assert.equal(seats.conflicts[1].occupied, data.packs.wizard.vacantOccupiedIntra, `${locale}: intra-template copy`);
  }
});

test("unknown kind is listed with the generic fallback, never hidden", () => {
  for (const locale of LOCALES) {
    const t = makeT(locale);
    const seats = buildVacantSeats([{ ref: "x", title: "神秘岗", kind: "mystery" }], [], t);
    assert.equal(seats.missing.length, 1, `${locale}: unknown kind still listed`);
    assert.equal(seats.missing[0].title, "神秘岗");
    assert.equal(seats.missing[0].cause, getByPath(loadLocale(locale), "packs.wizard.vacantKind.unknown.cause"));
  }
});

test("every kind + conflict/unknown copy exists in every locale", () => {
  const kinds = [...Object.keys(VACANT_KIND_KEYS), "conflict", "unknown"];
  for (const locale of LOCALES) {
    const data = loadLocale(locale);
    for (const kind of kinds) {
      const node = data.packs?.wizard?.vacantKind?.[kind];
      assert.ok(node && typeof node.cause === "string" && node.cause, `${locale}: ${kind}.cause present`);
      assert.ok(node && typeof node.next === "string" && node.next, `${locale}: ${kind}.next present`);
    }
  }
});

test("empty payloads render nothing (no empty block on success)", () => {
  const t = makeT("en");
  const seats = buildVacantSeats(undefined, undefined, t);
  assert.deepEqual(seats, { missing: [], conflicts: [] });
});

test("wizard renders itemized vacant rows, not only a count (read face)", () => {
  const src = fs.readFileSync(path.join(root, "web/src/components/packs/FleetTemplateWizard.tsx"), "utf8");
  assert.match(src, /from "\.\.\/\.\.\/lib\/fleet-vacant-seats"/, "wizard imports the vacant-seat projector");
  assert.ok(src.includes("buildVacantSeats("), "wizard builds per-seat rows");
  assert.ok(src.includes("fleet-wizard-vacant-missing-item"), "wizard renders a row per missing seat");
  assert.ok(src.includes("fleet-wizard-vacant-conflict-item"), "wizard renders a row per conflict seat");
  assert.ok(src.includes("fleet-wizard-vacant-missing") && src.includes("fleet-wizard-vacant-conflicts"), "wizard groups missing vs conflicts");
});
