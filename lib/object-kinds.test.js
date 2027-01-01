// object-lens-foundation 1.1/1.2/5.1/5.2: the object kind registry is a closed
// zero-dependency data module shared by server and browser. Run: node --test lib/object-kinds.test.js
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  OBJECT_KINDS,
  OBJECT_KIND_IDS,
  assertRegistry,
  assertKnownKind,
  projectSummary,
  validateRegistry,
} from "./object-kinds.js";

const here = path.dirname(fileURLToPath(import.meta.url));

test("registry has the addressable kinds, each with a full declaration", () => {
  // Nine core kinds + the six workbench-link kinds (redesign-tide-workbench D5:
  // project / session / task / flow-card / machine / resource).
  assert.deepEqual([...OBJECT_KIND_IDS], [
    "fleet", "run", "turn", "decision", "report", "input-request", "artifact", "agent", "deployment",
    "project", "session", "task", "flow-card", "machine", "resource",
  ]);
  assert.deepEqual(validateRegistry(), []);
  assert.equal(assertRegistry(), OBJECT_KINDS);
  for (const spec of Object.values(OBJECT_KINDS)) {
    assert.equal(typeof spec.idShape, "string");
    assert.ok(Object.keys(spec.summary).length > 0);
    // Address templates use `:name` or `<id>` (session links `/chat/<id>`).
    assert.ok(spec.url.includes(":") || spec.url.includes("<id>"), `${spec.id} url must be a template`);
    assert.ok(Array.isArray(spec.actions));
  }
});

test("registry module reaches neither express nor a DB handle", () => {
  const source = fs.readFileSync(path.join(here, "object-kinds.js"), "utf8").replace(/\/\/.*$/gm, "");
  assert.equal(/\b(import|require)\s*\(/.test(source), false, "no imports at all");
  assert.equal(/express|better-sqlite3|getFleetDatabase|server\//.test(source), false);
});

test("unknown kind is rejected, not silently defaulted", () => {
  assert.throws(() => assertKnownKind("decison"), /unknown object kind 'decison'.*decision/);
  assert.throws(() => projectSummary("ghost", { question: "x" }), /unknown object kind 'ghost'/);
  assert.equal(Object.hasOwn(OBJECT_KINDS, "ghost"), false);
});

test("nested forbidden declaration key is refused with its path", () => {
  const bad = structuredClone(OBJECT_KINDS);
  bad.decision.actions[0].meta = { query: "SELECT 1" };
  const errors = validateRegistry(bad);
  assert.ok(errors.some((e) => e.includes("decision.actions[0].meta.query")), errors.join("; "));
  assert.throws(() => assertRegistry(bad), /decision\.actions\[0\]\.meta\.query/);
});

test("a nested url/credential/token is refused at any depth", () => {
  const bad = structuredClone(OBJECT_KINDS);
  bad.run.actions[0].meta = { nested: { apiKey: "x" } };
  bad.turn.actions[0].url = "http://example.test";
  const errors = validateRegistry(bad).join("; ");
  assert.match(errors, /run\.actions\[0\]\.meta\.nested\.apiKey/);
  assert.match(errors, /turn\.actions\[0\]\.url/);
});

test("actions are data only: no execution surface on the registry", () => {
  for (const spec of Object.values(OBJECT_KINDS)) {
    for (const action of spec.actions) {
      assert.deepEqual(Object.keys(action).sort(), ["endpoint", "name", "risk"]);
      assert.equal(typeof action.endpoint, "string");
    }
  }
});

test("projection uses the declared field subset and caps (shared by all entries)", () => {
  const raw = { question: "q".repeat(200), severity: "high", state: "open", memberTitle: "内容部", extra: "must not leak" };
  const a = projectSummary("decision", raw);
  const b = projectSummary("decision", { ...raw });
  assert.deepEqual(a, b);
  assert.deepEqual(Object.keys(a), Object.keys(OBJECT_KINDS.decision.summary));
  assert.equal(a.question.length, 80);
  assert.equal(Object.hasOwn(a, "extra"), false);
  // Negative case: a surface that picks its own fields would produce this,
  // and MUST NOT compare equal to the shared projection.
  const handPicked = { question: raw.question, severity: raw.severity };
  assert.notDeepEqual(a, handPicked);
});
