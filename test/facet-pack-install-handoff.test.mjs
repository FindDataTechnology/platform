// conversational-build-and-trial 4.2 — after installing a pack from the facet
// shell, the "next step: open chat" wizard footer must land somewhere, not be
// silently suppressed. When this test was written facet had no conversation
// surface of its own, so the handler jumped to 壹座's chat.
//
// facet-market-conversation-surface 2.2 reverses that: the footer now opens
// facet's OWN in-page window, and 壹座 stays as the secondary "去壹座做更多"
// link. The spec's negative case is explicit — still jumping out of FACET fails.
// Red-before: `onOpenChat={null}` suppressed the footer, so the user had no
// next step at all.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const appSrc = fs.readFileSync(path.resolve(here, "../facet/web/src/App.tsx"), "utf8");

test("facet PackDetailPage does not suppress the next-step wizard", () => {
  assert.doesNotMatch(appSrc, /onOpenChat=\{null\}/, "onOpenChat must not be null");
});

test("the next-step handler opens the in-page window, not a jump to 壹座", () => {
  const m = appSrc.match(/onOpenChat=\{([^\n]+)\}/);
  assert.ok(m, "PackDetailPage must wire an onOpenChat handler");
  // The handler opens the facet conversation window…
  assert.match(m[1], /setChatTarget/, "handler opens the in-page conversation window");
  // …and does not push the visitor out of FACET (spec: still-jumping fails).
  assert.doesNotMatch(m[1], /window\.open|location\.assign/, "no more jumping out of FACET");
  assert.doesNotMatch(m[1], /platform\.finddatatech\.cloud/, "the handler itself never leaves the page");
  // The window is mounted, and the 壹座 landing survives as the secondary link.
  assert.match(appSrc, /<ConversationWindow/, "the in-page window is mounted");
  assert.match(appSrc, /platform\.finddatatech\.cloud/, "壹座 remains reachable as the secondary link");
  assert.match(appSrc, /\/chat/, "the secondary link still lands on the chat surface");
});
