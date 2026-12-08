// conversational-build-and-trial 4.2 — after installing a pack from the facet
// shell, the "next step: open chat" wizard footer must land somewhere, not be
// silently suppressed. Facet has no conversation surface of its own, so the
// handler hands off to 壹座's chat (same as the fork deep link). Red-before:
// `onOpenChat={null}` suppressed the footer, so the user had no next step.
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

test("the next-step handler has a real landing (壹座 chat)", () => {
  const m = appSrc.match(/onOpenChat=\{([^\n]+)\}/);
  assert.ok(m, "PackDetailPage must wire an onOpenChat handler");
  assert.match(m[1], /platform\.finddatatech\.cloud/, "handoff targets 壹座");
  assert.match(m[1], /\/chat/, "handoff lands on the chat surface");
});
