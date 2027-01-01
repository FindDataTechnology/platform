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
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { collectKeys, collectLiteralKeyRefs, classifyUnknownKeys, diffLocale, emptyKeys, hasLocaleKey } from "./locale-parity.mjs";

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

// ── code-side raw-key gate: the judgment that reddened image run 50477506221 ──
//
// 2026-12-19 the public `image` workflow died at `npm run web:build` because
// RoleMentionPicker.tsx referenced composer.roleMention.fromFleet/current/
// noMatches while no locale bundle carried them. The locale parity tests above
// were all green: they only compare bundles with each other, so "missing from
// every bundle" is exactly the shape they cannot see. These tests pin the
// second judgment in check-locales.js on REAL inputs — the real en bundle and
// the real component source — not on a hand-written payload.

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const realEn = new Set(collectKeys(JSON.parse(readFileSync(path.join(REPO, "web/src/locales/en/common.json"), "utf8"))));
const pickerFile = "web/src/components/chat-kit/RoleMentionPicker.tsx";
const pickerText = readFileSync(path.join(REPO, pickerFile), "utf8");
const classify = (keySet, text = pickerText, extra = {}) =>
  classifyUnknownKeys(collectLiteralKeyRefs([{ file: pickerFile, text }]), {
    baselineKeys: new Set(),
    enforcedPrefixes: [],
    enforcedExempt: [],
    hasKey: (k) => hasLocaleKey(keySet, k),
    ...extra,
  });

test("the 12-19 raw-key shape still fires: keys absent from every locale are fresh red", () => {
  // Real file, real bundle, minus the five keys the 12-20 hotfix added.
  const withoutRoleMention = new Set([...realEn].filter((k) => !k.startsWith("composer.roleMention.")));
  const { fresh } = classify(withoutRoleMention);
  assert.deepEqual(
    fresh.map(([k]) => k).sort(),
    ["composer.roleMention.current", "composer.roleMention.fromFleet", "composer.roleMention.noMatches"],
    "a component key missing from every locale must be reported as fresh",
  );
  assert.deepEqual(fresh[0][1], [pickerFile], "the report must name the file that references the key");
});

test("the same file is green against the real HEAD bundle — the criterion flips on real data", () => {
  const { fresh, enforced } = classify(realEn);
  assert.deepEqual(fresh, []);
  assert.deepEqual(enforced, []);
});

test("plural forms resolve a base key (i18next count suffix)", () => {
  const text = 't("fleet.live.summary", { count: n })';
  assert.deepEqual(classify(new Set(["fleet.live.summary_one", "fleet.live.summary_other"]), text).fresh, []);
  assert.deepEqual(classify(new Set(["fleet.live.summary"]), text).fresh, []);
  assert.equal(classify(new Set(["fleet.live.other"]), text).fresh.length, 1);
});

test("a baselined key is not fresh; an enforced prefix cannot hide behind the baseline", () => {
  const text = 't("zhiyu.event.x") t("composer.old.key")';
  const keySet = new Set();
  const base = { baselineKeys: new Set(["zhiyu.event.x", "composer.old.key"]), enforcedPrefixes: ["zhiyu."], enforcedExempt: [] };
  const r = classify(keySet, text, base);
  assert.deepEqual(r.fresh, []);
  assert.deepEqual(r.enforced.map(([k]) => k), ["zhiyu.event.x"]);
  assert.deepEqual(r.baselined.map(([k]) => k), ["composer.old.key"]);
});

test("a baseline line is stale once the key resolves or is no longer referenced", () => {
  // composer.roleMention.current is in the real bundle → its baseline line must go.
  // composer.gone.key is never referenced at all → that line must go too.
  const r = classify(realEn, pickerText, { baselineKeys: new Set(["composer.roleMention.current", "composer.gone.key"]) });
  assert.deepEqual(r.staleBaseline, ["composer.gone.key", "composer.roleMention.current"]);
});

test("non-dotted strings, allowlisted keys and non-t() strings are not counted", () => {
  const text = 'const x = "composer.roleMention.current"; t("plainword"); t("allowed.key")';
  const r = classify(realEn, text, { allowlist: new Set(["allowed.key"]) });
  assert.deepEqual(r.fresh, []);
});
