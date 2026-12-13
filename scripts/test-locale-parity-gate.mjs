#!/usr/bin/env node
// ── five-locale key-parity gate: red/green self-proof (unify-conversation-surface 8.3) ──
//
// check-locales.js judges every non-en bundle against `en`: same key set, no
// empty values. This pins that judgment with fixtures — a missing key, a
// stale/extra key, and an empty value must each surface as drift (red), and an
// identical tree must pass (green). Same red/green pattern as the transport
// (8.1) and chat-kit (8.2) gate proofs.
//
//   node --test scripts/test-locale-parity-gate.mjs

import test from "node:test";
import assert from "node:assert/strict";
import { collectKeys, diffLocale, emptyKeys } from "./locale-parity.mjs";

const en = { a: "A", nested: { b: "B", c: "C" }, list: ["x"] };
const enKeys = new Set(collectKeys(en));

test("collectKeys flattens nested objects to dotted leaves; arrays stay leaves", () => {
  assert.deepEqual(collectKeys(en).sort(), ["a", "list", "nested.b", "nested.c"]);
});

test("identical key set is green (no drift)", () => {
  const d = diffLocale(enKeys, { a: "甲", nested: { b: "乙", c: "丙" }, list: ["y"] });
  assert.deepEqual(d.missing, []);
  assert.deepEqual(d.extra, []);
  assert.deepEqual(d.empty, []);
});

test("missing key is red", () => {
  const d = diffLocale(enKeys, { a: "甲", nested: { b: "乙" }, list: ["y"] });
  assert.deepEqual(d.missing, ["nested.c"]);
});

test("stale/extra key is red", () => {
  const d = diffLocale(enKeys, { a: "甲", nested: { b: "乙", c: "丙", z: "辛" }, list: ["y"] });
  assert.deepEqual(d.extra, ["nested.z"]);
});

test("empty value is red", () => {
  const d = diffLocale(enKeys, { a: "", nested: { b: null, c: "丙" }, list: ["y"] });
  assert.deepEqual(d.empty.sort(), ["a", "nested.b"]);
});

test("emptyKeys flags ''/null/undefined but not arrays", () => {
  assert.deepEqual(emptyKeys({ a: "", b: null, c: "x", d: ["y"] }).sort(), ["a", "b"]);
});
