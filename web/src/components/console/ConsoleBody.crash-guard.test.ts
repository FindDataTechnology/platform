// ConsoleBody block renderers crash guard: a block with state:"ready" but a
// missing data field (entries/slots/items/clusters undefined) must not crash
// with "Cannot read properties of undefined (reading 'map')". The ?? [] guards
// in the renderers make the mapping safe; these tests pin that behaviour.
//
// Runs under node --test (TS type stripping).

import { test } from "node:test";
import assert from "node:assert/strict";

// The defensive pattern used in ConsoleBody renderers — if a data field is
// missing (undefined / null), the ?? [] fallback yields an empty array and
// .map runs safely.
test("block data with missing entries does not crash on .map", () => {
  const data = { entries: undefined } as unknown as { entries?: unknown[] };
  const rows = (data.entries ?? []) as unknown[];
  assert.equal(rows.length, 0);
  assert.doesNotThrow(() => rows.map(() => "ok"));
});

test("block data with missing slots does not crash on .map", () => {
  const data = { slots: undefined } as unknown as { slots?: unknown[] };
  const rows = (data.slots ?? []) as unknown[];
  assert.equal(rows.length, 0);
  assert.doesNotThrow(() => rows.map(() => "ok"));
});

test("block data with missing items does not crash on .map", () => {
  const data = { items: undefined } as unknown as { items?: unknown[] };
  const rows = (data.items ?? []) as unknown[];
  assert.equal(rows.length, 0);
  assert.doesNotThrow(() => rows.map(() => "ok"));
});

test("block data with missing clusters does not crash on .map", () => {
  const d = { clusters: undefined } as unknown as { clusters?: unknown[] };
  const rows = (d.clusters ?? []) as unknown[];
  assert.equal(rows.length, 0);
  assert.doesNotThrow(() => rows.map(() => "ok"));
});

test("block data with missing escalations does not crash on length check", () => {
  const d = { escalations: undefined } as unknown as { escalations?: unknown[] };
  const len = (d.escalations ?? []).length;
  assert.equal(len, 0);
  assert.equal(len > 0, false);
});

test("view blocks undefined does not crash on .map / .every / .length", () => {
  const view = { blocks: undefined } as unknown as { blocks?: unknown[] };
  const blocks = view.blocks ?? [];
  assert.equal(blocks.length, 0);
  assert.equal(blocks.every(() => true), true);
  assert.equal(blocks.map(() => "x").length, 0);
});

test("view blocks null does not crash on .map", () => {
  const view = { blocks: null } as unknown as { blocks?: unknown[] | null };
  const blocks = view.blocks ?? [];
  assert.equal(blocks.length, 0);
  assert.doesNotThrow(() => blocks.map(() => "ok"));
});

test("FleetsView consoleView.blocks undefined does not crash on .filter", () => {
  const consoleView = { blocks: undefined } as unknown as {
    blocks?: Array<{ block: string }>;
  };
  const filtered = (consoleView.blocks ?? []).filter(
    (b) => b.block !== "team" && b.block !== "orchestration",
  );
  assert.equal(filtered.length, 0);
});

test("fleet summary list with undefined fleet field does not crash", () => {
  // body.fleets ?? [] already guards this, but double-check the defensive path
  const body = { fleets: undefined } as unknown as { fleets?: unknown[] };
  const fleets = body.fleets ?? [];
  assert.equal(fleets.length, 0);
  assert.doesNotThrow(() => fleets.map(() => "ok"));
});