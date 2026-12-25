// Steward duty work-card templates: valid run cards, 30-minute half-hour cadence,
// capability-gated to steward-duty, and tide-diagnose stays manual (no cadence).
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { validateRunCard, nextOccurrence } from "../packages/facet-kernel/src/work.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const CARDS = path.join(ROOT, "packs/facet-steward-team/work-cards");

function readCard(name) {
  return JSON.parse(fs.readFileSync(path.join(CARDS, name), "utf8"));
}

test("tide-watch card: valid, 30-minute Asia/Shanghai half-hour cadence, steward-duty gated", () => {
  const card = validateRunCard(readCard("tide-watch.card.json"));
  assert.equal(card.id, "steward-tide-watch");
  assert.equal(card.space, "tide");
  assert.equal(card.input.duty, "tide-watch");
  assert.deepEqual(card.requires.capabilities, ["steward-duty"]);
  assert.deepEqual(card.requires.kinds, ["harness"]);
  assert.equal(card.cadence.kind, "every");
  assert.deepEqual(card.cadence.every, { number: 30, unit: "minute" });
  assert.equal(card.cadence.anchor, "2026-12-25T16:00:00.000Z"); // 2026-12-26T00:00:00+08:00
  // Any declared instant lands on a Shanghai :00/:30 boundary and steps by 30 min.
  const from = Date.parse("2026-12-26T06:07:00+08:00");
  const first = nextOccurrence(card.cadence, from);
  const second = nextOccurrence(card.cadence, first);
  assert.equal(new Date(first).toISOString(), "2026-12-25T22:30:00.000Z"); // 2026-12-26T06:30:00+08:00
  assert.equal(second - first, 30 * 60 * 1000);
  assert.equal(new Date(second).toISOString(), "2026-12-25T23:00:00.000Z"); // 07:00+08:00
});

test("tide-diagnose card: manual/issue-triggered, no cadence", () => {
  const card = validateRunCard(readCard("tide-diagnose.card.json"));
  assert.equal(card.id, "steward-tide-diagnose");
  assert.equal(card.space, "tide");
  assert.equal(card.input.duty, "tide-diagnose");
  assert.deepEqual(card.requires.capabilities, ["steward-duty"]);
  assert.equal(card.cadence, null);
});