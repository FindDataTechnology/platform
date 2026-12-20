#!/usr/bin/env node
// Red/green proof for scripts/check-chat-kit-single-source.mjs (task 8.2).
// A gate that never fires is not a gate — assert both sides, then the real tree.

import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { scanChatKitSingleSource } from "./check-chat-kit-single-source.mjs";

function fixture(files) {
  const root = mkdtempSync(path.join(tmpdir(), "chat-kit-gate-"));
  for (const [rel, body] of Object.entries(files)) {
    const full = path.join(root, rel);
    mkdirSync(path.dirname(full), { recursive: true });
    writeFileSync(full, body);
  }
  return root;
}

test("a second Markdown renderer outside chat-kit is flagged (red proof)", () => {
  const root = fixture({
    "components/rogue/Md.tsx": 'import ReactMarkdown from "react-markdown";\nexport const M = () => <ReactMarkdown />;\n',
  });
  try {
    const bad = scanChatKitSingleSource(root);
    assert.equal(bad.length, 1);
    assert.equal(bad[0].rule, "second-markdown");
    assert.match(bad[0].file, /rogue\/Md\.tsx$/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("a second bubble/card definition outside chat-kit is flagged (red proof)", () => {
  const root = fixture({
    "pages/Rogue.tsx": "export function MessageBubble({ children }: { children: string }) {\n  return <div>{children}</div>;\n}\n",
  });
  try {
    const bad = scanChatKitSingleSource(root);
    assert.equal(bad.length, 1);
    assert.equal(bad[0].rule, "second-component");
    assert.match(bad[0].detail, /MessageBubble/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("chat-kit itself and the documented authoring editor are exempt (green)", () => {
  const root = fixture({
    "components/chat-kit/Markdown.tsx": 'import ReactMarkdown from "react-markdown";\nexport function Markdown() { return <ReactMarkdown />; }\n',
    "components/knowledge/KnowledgeWorkspace.tsx":
      'import ReactMarkdown from "react-markdown";\nexport function Editor() { return <ReactMarkdown />; }\n',
    "pages/ChatPage.tsx": 'import { Markdown } from "@/components/chat-kit";\n',
  });
  try {
    assert.deepEqual(scanChatKitSingleSource(root), []);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("the real web/src tree has one conversation presentation source", () => {
  assert.deepEqual(scanChatKitSingleSource(), []);
});
