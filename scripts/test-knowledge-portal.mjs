import test from "node:test";
import assert from "node:assert/strict";
import { tabFromQuery, feedKeyVisible } from "../web/src/lib/knowledge-portal.ts";

// Tab derivation: three sibling surfaces behind one route, deep links win.
test("tabFromQuery: a document deep link wins over every tab", () => {
  assert.equal(tabFromQuery({ doc: "x", tab: "portal" }), "docs");
  assert.equal(tabFromQuery({ doc: "x", page: "y" }), "docs");
});

test("tabFromQuery: page deep link and tab=pages both select pages", () => {
  assert.equal(tabFromQuery({ page: "foo" }), "pages");
  assert.equal(tabFromQuery({ tab: "pages" }), "pages");
});

test("tabFromQuery: tab=portal selects the portal; anything else is docs", () => {
  assert.equal(tabFromQuery({ tab: "portal" }), "portal");
  assert.equal(tabFromQuery({}), "docs");
  assert.equal(tabFromQuery({ tab: "nonsense" }), "docs");
  assert.equal(tabFromQuery({ tab: null, page: null, doc: null }), "docs");
});

// Key-shown-once: the panel only ever renders a key it just received.
test("feedKeyVisible: a freshly issued key shows for its own row only", () => {
  const issued = { id: "feed-a", key: "k_live_secret" };
  assert.equal(feedKeyVisible({ id: "feed-a" }, issued), "k_live_secret");
});

test("feedKeyVisible: another row never sees the key", () => {
  assert.equal(feedKeyVisible({ id: "feed-b" }, { id: "feed-a", key: "k" }), null);
});

test("feedKeyVisible: no issued key means nothing to show", () => {
  assert.equal(feedKeyVisible({ id: "feed-a" }, null), null);
  assert.equal(feedKeyVisible({ id: "feed-a" }, { id: "feed-a", key: "" }), null);
});
