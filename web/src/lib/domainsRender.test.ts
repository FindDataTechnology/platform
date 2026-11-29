import test from "node:test";
import assert from "node:assert/strict";
import { groupDomains, domainById, evidenceState, backingKind, type DomainPayload } from "./domainsRender.ts";

const payload: DomainPayload = {
  lines: [
    { id: "wire", label: "Wire" },
    { id: "erp", label: "ERP" },
  ],
  domains: [
    { id: "a", label: "A", tagline: "t", line: "wire", entry: { kind: "web", name: "A", url: "https://a" }, state: "clickable", externalLinkAllowed: true },
    { id: "b", label: "B", tagline: "t", line: "erp", entry: { kind: "web", name: "B", url: "https://b" }, state: "clickable", externalLinkAllowed: true },
    { id: "c", label: "C", tagline: "t", line: "wire", entry: { kind: "web", name: "C", url: "https://c" }, state: "clickable", externalLinkAllowed: true },
  ],
};

const ids = (groups: ReturnType<typeof groupDomains>) => groups.flatMap((g) => g.items.map((d) => d.id)).sort();

test("groupDomains keeps every domain and groups by line", () => {
  const groups = groupDomains(payload);
  assert.deepEqual(ids(groups), ["a", "b", "c"]);
  assert.deepEqual(groups.map((g) => g.line.id), ["wire", "erp"]);
});

test("an undeclared line is surfaced, never dropped", () => {
  const p = structuredClone(payload);
  p.domains[0]!.line = "ghost";
  const groups = groupDomains(p);
  assert.deepEqual(ids(groups), ["a", "b", "c"]);
  assert.ok(groups.some((g) => g.line.id === "__other"));
});

test("a dropped domain is visible as a set mismatch", () => {
  const p = structuredClone(payload);
  p.domains.pop();
  assert.notDeepEqual(ids(groupDomains(p)), ["a", "b", "c"]);
});

test("domainById finds or returns null", () => {
  assert.equal(domainById(payload, "b")?.id, "b");
  assert.equal(domainById(payload, "nope"), null);
});

test("evidenceState recomputes freshness at render time", () => {
  const now = Date.parse("2026-11-29T12:00:00Z");
  const base = { present: true, checked_at: "2026-11-29T00:00:00Z", public_ok: true, click_ok: true, reset_ok: true, fresh: true };
  assert.equal(evidenceState(base, now), "fresh");
  assert.equal(evidenceState({ ...base, checked_at: "2026-11-27T00:00:00Z" }, now), "stale");
  assert.equal(evidenceState({ ...base, present: false, checked_at: null }, now), "none");
  assert.equal(evidenceState(null, now), "none");
});

test("backingKind never invents a bundle", () => {
  assert.equal(backingKind({ kind: "pack", packs: ["x"], recipe: null }), "pack");
  assert.equal(backingKind({ kind: "pack", packs: [], recipe: null }), "none");
  assert.equal(backingKind({ kind: "recipe", packs: [], recipe: "stock" }), "recipe");
  assert.equal(backingKind({ kind: "none", packs: [], recipe: null }), "none");
  assert.equal(backingKind(null), "none");
});
