#!/usr/bin/env node
// ── conversation design-doc gate (unify-conversation-surface 8.5) ───────────
// The two design docs must keep pointing at the chat-kit single source and must
// keep stating the two rules a host cannot re-invent: token injection and the
// one dark mechanism. Docs rot silently otherwise — this is the reader.
//
//   node --test scripts/test-conversation-design-doc.mjs

import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const KIT_FILES = [
  "Composer",
  "AssistantTurn",
  "UserTurn",
  "MessageBubble",
  "ActivityGroup",
  "ToolBlock",
  "InputRequestCard",
  "Welcome",
  "Markdown",
];

/** Required pointers per doc. Keep this the one list the test and red proof share. */
const REQUIRED = {
  "DESIGN.md": ["chat-kit", "--color-chat-accent", "light-dark()", "color-scheme", "inject"],
  "web/DESIGN.md": ["chat-kit", "light-dark()", "color-scheme", "inject"],
};

// A `?mode=dark` mention is fine only as an explicit prohibition; a doc that
// prescribes it has re-opened the second dark mechanism this change closed.
export function lineViolations(file, text) {
  const violations = [];
  for (const needle of REQUIRED[file]) {
    if (!text.toLowerCase().includes(needle.toLowerCase())) {
      violations.push(`${file}: missing "${needle}"`);
    }
  }
  for (const line of text.split("\n")) {
    if (line.includes("?mode=dark") && !/no url parameter|must not|never/i.test(line)) {
      violations.push(`${file}: prescribes ?mode=dark as a dark mechanism`);
    }
  }
  return violations;
}

export function kitFileViolations(exists = existsSync) {
  return KIT_FILES.filter((name) => !exists(path.join(root, "web/src/components/chat-kit", `${name}.tsx`)))
    .map((name) => `web/src/components/chat-kit/${name}.tsx: cited signature component missing`);
}

test("real design docs point at chat-kit, token injection, and the one dark mechanism", () => {
  const violations = [];
  for (const file of Object.keys(REQUIRED)) {
    const full = path.join(root, file);
    assert.ok(existsSync(full), `${file} must exist`);
    violations.push(...lineViolations(file, readFileSync(full, "utf8")));
  }
  // real tree: every cited component actually ships in the kit
  violations.push(...kitFileViolations());
  assert.deepEqual(violations, []);
});

test("red proof: a doc that never names chat-kit is rejected", () => {
  const violations = lineViolations(
    "web/DESIGN.md",
    "Composer lives here. Colors are light-dark(). color-scheme decides. Injection allowed.",
  );
  assert.ok(violations.some((v) => v.includes('missing "chat-kit"')), violations.join("\n"));
});

test("red proof: a doc prescribing ?mode=dark is rejected", () => {
  const violations = lineViolations(
    "DESIGN.md",
    "chat-kit --color-chat-accent light-dark() color-scheme inject. Use ?mode=dark to switch the embed.",
  );
  assert.ok(violations.some((v) => v.includes("prescribes ?mode=dark")), violations.join("\n"));
});

test("red proof: a cited kit component that does not ship is rejected", () => {
  const violations = kitFileViolations((fullPath) => !fullPath.endsWith("MessageBubble.tsx"));
  assert.equal(violations.length, 1);
  assert.match(violations[0], /MessageBubble\.tsx/);
});
