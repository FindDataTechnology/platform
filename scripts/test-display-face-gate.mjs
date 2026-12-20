// ── Display-face publish gate (enforce-pack-display-face-gate D5) ───────────
//
// Before this gate, `displayGaps` was only reported AFTER a successful publish,
// so an official pack could ship with no display surface at all. Now:
//   · official + NEW pack   → enforce by default (names every missing field)
//   · official + version-append → warn by default (existing packs not cut off)
//   · PACK_DISPLAY_FACE_GATE=warn → warn for both; =enforce → enforce for both
//   · community authors are never constrained
//
// Run: node --test scripts/test-display-face-gate.mjs

import test from "node:test";
import assert from "node:assert/strict";
import { collectPublishVerdict } from "../gateway/pack-publish-gates.js";

const SKILL = { name: "s", description: "技能", content: "做点事" };
const FULL = {
  name: "官方全字段包",
  description: "d",
  skills: [SKILL],
  identity: { mark: { kind: "glyph", value: "律" }, accent: "lex" },
  promise: "一屏可见的风险清单。",
  audience: ["legal"],
  outcomes: [
    { title: "风险清单", detail: "逐条定位" },
    { title: "修订建议" },
  ],
  examples: [
    { title: "问风险", prompt: "这条有什么风险" },
    { title: "要建议", prompt: "怎么改" },
  ],
  domain: ["legal"],
};
const EN = {
  en: {
    promise: "A one-screen risk list.",
    outcomes: [
      { title: "Risk list", detail: "Located item by item" },
      { title: "Fix advice" },
    ],
    examples: [
      { title: "Ask risk", prompt: "What risk does this have" },
      { title: "Ask advice", prompt: "How to fix" },
    ],
  },
};

const verdictFor = (manifest, opts = {}) => collectPublishVerdict(manifest, { env: {}, ...opts });
const displayFace = (items) => items.find((i) => i.stage === "displayFace");

test("official new pack with no display fields is rejected, naming every field", async () => {
  const items = await verdictFor({ name: "裸官方包", description: "d", skills: [SKILL] }, {
    officialAuthor: true,
    newPack: true,
    shortCircuit: true,
  });
  const gate = displayFace(items);
  assert.ok(gate, "the displayFace gate must fire");
  assert.equal(gate.status, 400);
  assert.equal(gate.body.displayFace, true);
  const fields = gate.body.errors.filter((e) => e.code === "display_field_missing").map((e) => e.field);
  assert.deepEqual(fields.sort(), ["audience", "domain", "examples", "identity", "outcomes", "promise"].sort());
});

test("official new pack with declared fields but no i18n.en is rejected", async () => {
  const items = await verdictFor(FULL, { officialAuthor: true, newPack: true, shortCircuit: true });
  const gate = displayFace(items);
  assert.ok(gate, "missing en coverage must fire");
  assert.ok(
    gate.body.errors.some((e) => e.code === "display_en_missing" && e.field === "promise"),
    "promise's missing en counterpart is named",
  );
});

test("official new pack with full fields + en coverage passes", async () => {
  const items = await verdictFor({ ...FULL, i18n: EN }, { officialAuthor: true, newPack: true, shortCircuit: true });
  assert.deepEqual(items, [], "a complete official pack must publish");
});

test("version-append defaults to warn even when the env says enforce", async () => {
  const items = await verdictFor({ name: "存量官方包", description: "d", skills: [SKILL] }, {
    officialAuthor: true,
    newPack: false,
    shortCircuit: true,
  });
  assert.equal(displayFace(items), undefined, "an existing pack's next version is not blocked");
});

test("PACK_DISPLAY_FACE_GATE=warn downgrades a new official pack", async () => {
  const items = await verdictFor({ name: "降档官方包", description: "d", skills: [SKILL] }, {
    officialAuthor: true,
    newPack: true,
    shortCircuit: true,
    env: { PACK_DISPLAY_FACE_GATE: "warn" },
  });
  assert.equal(displayFace(items), undefined, "warn mode never rejects");
});

test("PACK_DISPLAY_FACE_GATE=enforce holds a version-append too", async () => {
  const items = await verdictFor({ name: "强制官方包", description: "d", skills: [SKILL] }, {
    officialAuthor: true,
    newPack: false,
    shortCircuit: true,
    env: { PACK_DISPLAY_FACE_GATE: "enforce" },
  });
  assert.ok(displayFace(items), "explicit enforce overrides the append default");
});

test("community authors are never constrained", async () => {
  const items = await verdictFor({ name: "社区包", description: "d", skills: [SKILL] }, {
    officialAuthor: false,
    newPack: true,
    shortCircuit: true,
  });
  assert.equal(displayFace(items), undefined, "zero community impact");
});
