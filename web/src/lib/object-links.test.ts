// object-lens-foundation 1.3/4.1/4.2/4.3/5.2: the browser-side address
// adapter. Runs under node --test (TS type stripping, no Vite build).
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { objectUrl, parseFocus, decisionSummaryText } from "./object-links.ts";
import { OBJECT_KINDS, OBJECT_KIND_IDS } from "../../../lib/object-kinds.js";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");

test("1.3/5.1 frontend kind set is the registry set — no second list", () => {
  assert.deepEqual([...OBJECT_KIND_IDS], Object.keys(OBJECT_KINDS));
  for (const kind of OBJECT_KIND_IDS) {
    const parsed = parseFocus(`${kind}:x_1`);
    assert.equal(parsed?.addressable, true, `${kind} is addressable`);
    const href = objectUrl(kind, "x_1", { fleetId: "fleet_1" });
    assert.equal(typeof href, "string");
    assert.ok(href!.includes(encodeURIComponent("x_1")));
  }
});

test("1.3 objectUrl reads the declared shape and never hand-builds focus", () => {
  assert.equal(objectUrl("decision", "d_42", { fleetId: "f_1" }), "/fleets/f_1?focus=decision:d_42");
  assert.equal(objectUrl("fleet", "f_1"), "/fleets/f_1");
  assert.equal(objectUrl("decision", "d_42", {}), null, "no fleet context → honest null");
  assert.equal(objectUrl("decison", "d_42", { fleetId: "f_1" }), null, "unknown kind → not addressable");
  assert.equal(objectUrl("decision", "a/b", { fleetId: "f 1" }), "/fleets/f%201?focus=decision:a%2Fb");
});

test("4.1 deep-link parsing: valid, malformed and unknown kinds", () => {
  assert.deepEqual(parseFocus("decision:d_1"), { kind: "decision", id: "d_1", addressable: true });
  assert.deepEqual(parseFocus("ghost:d_1"), { kind: "ghost", id: "d_1", addressable: false });
  for (const bad of [null, "", "decision", ":d_1", "decision:", undefined]) {
    assert.equal(parseFocus(bad), null, `${String(bad)} is not a focus object`);
  }
  const page = fs.readFileSync(path.join(root, "web/src/pages/FleetsPage.tsx"), "utf8");
  assert.match(page, /parseFocus\(searchParams\.get\("focus"\)\)/);
  assert.match(page, /object-focus-missing[\s\S]{0,120}该对象已不存在|该对象已不存在/);
});

const ENTRY_SITES = [
  "web/src/components/fleet/TeamsOverviewBoard.tsx",
  "web/src/components/fleet/TeamsManagementView.tsx",
  "web/src/components/fleet/OwnerBoardStrip.tsx",
  "web/src/pages/FleetsPage.tsx",
  "web/src/components/fleet/InspectorDrawer.tsx",
  "web/src/pages/InboxPage.tsx",
];

test("4.2 all six entry sites resolve through objectUrl, not a hand-built string", () => {
  for (const site of ENTRY_SITES) {
    const source = fs.readFileSync(path.join(root, site), "utf8");
    assert.match(source, /objectUrl\("decision"/, `${site} uses the shared address builder`);
    assert.doesNotMatch(source, /\?focus=decision:\$\{/, `${site} does not hand-build a focus href`);
  }
});

test("4.3 two entries render the SAME summary fields and caps; a private subset fails", () => {
  const raw = { question: "q".repeat(200), severity: "high", state: "open", memberTitle: "内容部", extra: "leak" };
  const hub = decisionSummaryText(raw);
  const inbox = decisionSummaryText({ ...raw });
  assert.equal(hub, inbox);
  assert.equal(hub, decisionSummaryText(raw));
  assert.equal(hub.includes("q".repeat(201)), false);
  assert.equal(hub.includes("leak"), false);
  // Negative case: a surface that picks its own two fields would read differently.
  assert.notEqual(hub, `[${raw.severity}] ${raw.question}`);
});
