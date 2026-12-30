// ── Generic chat-kit composer trigger helpers ────────────────────────────────
//
// Run: node --test packages/chat-kit/src/composer/composer-trigger.test.mjs

import assert from "node:assert/strict";
import { test } from "node:test";
import {
  applyCompletion,
  clampHighlight,
  filterMenuItems,
  findTriggerToken,
  matchesMenuQuery,
  moveHighlight,
  scoreMenuQuery,
} from "./composer-trigger.ts";

const commandItems = [
  { id: "cmd-init", trigger: "/", title: "/init", label: "/init", description: "Inspect the project and create or update AGENTS.md.", section: "ACP 命令" },
  { id: "cmd-review", trigger: "/", title: "/review", label: "/review", description: "Review a merge request and provide structured feedback.", section: "ACP 命令" },
  { id: "cmd-compact", trigger: "/", title: "/compact", label: "/compact", description: "Compact the current conversation.", section: "ACP 命令" },
];

const fileItems = [
  { id: "f1", trigger: "@", title: "packs/a.md", label: "@packs/a.md", description: "文件", section: "工作区文件" },
  { id: "f2", trigger: "@", title: "package.json", label: "@package.json", description: "文件", section: "工作区文件" },
  { id: "f3", trigger: "@", title: "app/package.json", label: "@app/package.json", description: "文件", section: "工作区文件" },
];

test("findTriggerToken recognises / and @ tokens at the caret with boundaries", () => {
  assert.deepEqual(findTriggerToken("/re", 3, ["/", "@"]), { trigger: "/", query: "re", start: 0, end: 3 });
  assert.deepEqual(findTriggerToken("请帮我 /rev 一下", 8, ["/", "@"]), { trigger: "/", query: "rev", start: 4, end: 8 });
  assert.deepEqual(findTriggerToken("检查 @package.json", 16, ["/", "@"]), { trigger: "@", query: "package.json", start: 3, end: 16 });
  assert.equal(findTriggerToken("https://example.com", 19, ["/"]), null, "slash inside a word is not a trigger");
  assert.equal(findTriggerToken("hello @", 7, ["/"]), null);
  assert.equal(findTriggerToken("line1\n@file", 5, ["@"]), null);
  assert.deepEqual(findTriggerToken("line1\n@file", 11, ["@"]), { trigger: "@", query: "file", start: 6, end: 11 });
});

test("filterMenuItems ranks command name-prefix matches above description-only hits", () => {
  const out = filterMenuItems(commandItems, "re", { trigger: "/", maxPerSection: 20 });
  assert.equal(out[0]?.title, "/review");
  assert.ok(out.every((item) => matchesMenuQuery(item, "re")));
  assert.ok(scoreMenuQuery(commandItems[1], "re") > scoreMenuQuery(commandItems[0], "re"));
});

test("filterMenuItems ranks prefix file paths above substring-only hits and enforces per-section caps", () => {
  const packed = filterMenuItems(fileItems, "pack", { trigger: "@", maxPerSection: 40 });
  assert.ok(packed[0]?.title.startsWith("pack"), "prefix match should lead");
  assert.notEqual(packed[0]?.title, "app/package.json");
  assert.ok(packed.some((item) => item.title === "app/package.json"));
  const capped = filterMenuItems(commandItems, "", { trigger: "/", maxPerSection: 2 });
  assert.equal(capped.length, 2);
});

test("applyCompletion replaces only the active token and preserves surrounding text", () => {
  const token = findTriggerToken("请 /re 看一下", 5, ["/"]);
  assert.ok(token);
  const done = applyCompletion("请 /re 看一下", token, "/review");
  assert.equal(done.text, "请 /review 看一下");
  assert.equal(done.caret, "请 /review".length);

  const mention = findTriggerToken("@pack", 5, ["@"]);
  assert.ok(mention);
  const noSpace = applyCompletion("@pack", mention, "@package.json", false);
  assert.equal(noSpace.text, "@package.json");
  assert.equal(noSpace.caret, "@package.json".length);
});

test("moveHighlight wraps and clampHighlight keeps the index inside the list", () => {
  assert.equal(moveHighlight(2, 3, 1), 0);
  assert.equal(moveHighlight(0, 3, -1), 2);
  assert.equal(moveHighlight(0, 0, 1), 0);
  assert.equal(clampHighlight(9, 3), 2);
  assert.equal(clampHighlight(-4, 3), 0);
  assert.equal(clampHighlight(1, 0), 0);
});