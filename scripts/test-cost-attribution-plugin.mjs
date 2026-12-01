#!/usr/bin/env node
// The cost-attribution plugin's tag rules (task-flow cost lineage).
import assert from "node:assert/strict";
import { test } from "node:test";

import { requestTag } from "../dsh-profile-template/platform-cost-attribution.js";

test("the tag starts with the session id (the lineage the stamper matches)", () => {
  const tag = requestTag("task-card_1795926712594_daa3dd");
  assert.ok(tag.startsWith("task-card_1795926712594_daa3dd-"), tag);
});

test("every call gets a distinct tag (usage_logs is unique on request_id)", () => {
  const a = requestTag("task-card_x");
  const b = requestTag("task-card_x");
  assert.notEqual(a, b, "a reused id would silently drop the second usage row");
});

test("the tag fits sub2api's 64-byte cap after the client: prefix", () => {
  const tag = requestTag("task-" + "x".repeat(200));
  assert.ok(tag.length <= 56, `len=${tag.length}`);
  assert.ok("client:".length + tag.length <= 64);
});

test("no session id means no header (never a guess)", () => {
  assert.equal(requestTag(undefined), null);
  assert.equal(requestTag("   "), null);
});

test("path separators are neutralised", () => {
  assert.ok(!requestTag("task/../../etc/passwd").includes("/"));
}); 
