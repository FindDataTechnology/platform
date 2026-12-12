// A settle failure must be a visible room fact (openspec:
// fix-zhiyu-settle-failed-hidden).
//   node --test scripts/test-zhiyu-settle-visible.mjs
//
// The server already writes `settle_failed` (room-router.js) but the web event
// catalog did not know it and had no copy, so nonChatVisible() hid the row on
// every surface. This pins the catalog + locale, and keeps the opposite rule:
// an unregistered internal event must still stay hidden.

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";

const ROOT = path.resolve(import.meta.dirname, "..");
const events = await import("../web/src/lib/zhiyu-events.ts");

const row = (meta, content = "") => ({ kind: "event", content, meta });

test("a settle_failed row is visible and labelled", () => {
  const r = row({ event: "settle_failed", code: "SETTLE_UPSTREAM_502", minutes: 1 });
  assert.equal(events.nonChatLabelKey(r), "settle_failed", "catalog knows the event");
  assert.equal(events.nonChatVisible(r), true, "an unbilled answer must not be hidden");
});

test("settle_unbilled stays visible (no regression on the expected sibling)", () => {
  assert.equal(events.nonChatLabelKey(row({ event: "settle_unbilled" })), "settle_unbilled");
  assert.equal(events.nonChatVisible(row({ event: "settle_unbilled" })), true);
});

test("an unregistered internal event is still hidden", () => {
  const hidden = row({ event: "internal_secret_probe" });
  assert.equal(events.nonChatLabelKey(hidden), null);
  assert.equal(events.nonChatVisible(hidden), false);
});

test("settle_failed has copy in every locale", () => {
  const localesDir = path.join(ROOT, "web", "src", "locales");
  const locales = fs.readdirSync(localesDir).filter((d) => fs.statSync(path.join(localesDir, d)).isDirectory());
  assert.ok(locales.length >= 5, `expected all locales, saw ${locales.join(",")}`);
  for (const locale of locales) {
    const data = JSON.parse(fs.readFileSync(path.join(localesDir, locale, "common.json"), "utf8"));
    const copy = data?.zhiyu?.event?.settle_failed;
    assert.ok(typeof copy === "string" && copy.trim(), `${locale}: missing zhiyu.event.settle_failed`);
  }
});
