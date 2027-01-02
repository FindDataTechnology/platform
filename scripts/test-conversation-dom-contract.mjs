#!/usr/bin/env node
// ── Four-surface conversation DOM contract (unify-conversation-surface 8.4) ─
//
// One turn must look the same wherever it is read: 壹座 main chat, the
// in-surface copilot, 智语 (member room + guest embed), and FACET. This pins
// that the surfaces CONSUME the shared chat-kit presentation instead of each
// hand-rolling a second bubble/markdown — the divergence 8.2's global gate
// (check-chat-kit-single-source.mjs) catches anywhere; this pins it PER SURFACE
// with red/green fixtures, so a surface that stops importing the kit goes red
// even if the copied component it grew happens to sit outside the gate's scan.
//
// Why source-level: the kit components are store-bound (useChatStore) and the
// unit lane runs without a web build. What a surface renders is answered
// exactly by which shared file it imports; a copied bubble shows up as the
// same DOM classes living outside chat-kit.
//
// Run: node --test scripts/test-conversation-dom-contract.mjs

import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (rel) => readFileSync(path.join(root, rel), "utf8");

const KIT = "web/src/components/chat-kit";

// The single bubble's DOM contract, read off the one implementation. Every
// surface renders user text through it; a hand-rolled bubble will not carry
// all of these in one class string.
const BUBBLE_CONTRACT = [
  "rounded-2xl",
  "px-4 py-2",
  "text-sm",
  "whitespace-pre-wrap",
  "break-words",
  "bg-chat-user-bubble", // user fill (chat semantic token, 3.1)
  "bg-muted", // assistant surface
];

// A surface's source files plus the shared import it is REQUIRED to use.
// `files` is also where hand-rolled bubbles are hunted.
const SURFACES = [
  {
    name: "壹座主对话",
    files: ["web/src/pages/ChatPage.tsx"],
    // ChatPage moved to packages/core (web/src/pages/ChatPage.tsx is a symlink to
    // the shared page); the shared kit barrel import is relative now.
    requires: [{ file: "web/src/pages/ChatPage.tsx", includes: ['from "../components/chat-kit'] }],
  },
  {
    // The copilot does not draw rows: it iframes the SAME ChatPage with
    // embed=copilot, so both sides of the frame must route through the kit.
    name: "面内副驾",
    files: ["web/src/components/CopilotDock.tsx", "web/src/pages/ChatPage.tsx"],
    requires: [
      { file: "web/src/components/CopilotDock.tsx", includes: ["/chat?embed=copilot"] },
      { file: "web/src/pages/ChatPage.tsx", includes: ['from "../components/chat-kit'] },
    ],
  },
  {
    name: "智语（站内房间 + 访客嵌入）",
    files: [
      "web/src/pages/ZhiyuRoomPage.tsx",
      "web/src/pages/ZhiyuEmbedPage.tsx",
      "web/src/components/zhiyu/RoomComposer.tsx",
    ],
    requires: [
      {
        file: "web/src/pages/ZhiyuRoomPage.tsx",
        includes: ['from "@/components/chat-kit/MessageBubble"'],
      },
      {
        file: "web/src/pages/ZhiyuEmbedPage.tsx",
        includes: ['from "@/components/chat-kit/MessageBubble"', "ZhiyuRoomClient"],
      },
      // Both room surfaces' message body is the shared Markdown, not pre-wrap.
      { file: "web/src/components/zhiyu/RoomComposer.tsx", includes: ['from "@/components/chat-kit/Markdown"'] },
    ],
  },
  {
    // FACET has no conversation surface of its own; since the surface migration
    // (2026-12-31) it consumes the shared @platform/core source instead of the
    // `@` alias into web/src. The contract: the alias resolves to repo-root
    // packages/core/src (same source as 壹座), and facet ships no bubble/markdown copy.
    name: "FACET（facet）",
    files: ["facet/web/src/App.tsx", "facet/web/vite.config.ts", "facet/web/tsconfig.json"],
    requires: [
      {
        file: "facet/web/vite.config.ts",
        includes: ['"@platform/core": path.resolve(import.meta.dirname, "../../packages/core/src")'],
      },
      {
        file: "facet/web/tsconfig.json",
        includes: ['"@platform/core/*": [', '"../../packages/core/src/*"'],
      },
      {
        file: "facet/web/src/App.tsx",
        includes: ['"@platform/core/shared/components/packs/PackDetailPage"'],
      },
    ],
  },
];

const FORBIDDEN = [
  { re: /function MessageBubble\s*\(/, why: "defines a second bubble instead of importing the kit's" },
  { re: /import\s+\w+\s+from\s+["']react-markdown["']/, why: "imports a second Markdown renderer directly" },
  {
    re: /rounded-2xl[^"'`\n]*px-4 py-2 text-sm/,
    why: "hand-rolls the bubble's DOM contract outside chat-kit",
  },
];

// Pure so the fixtures below run the exact analyzer the real surfaces do.
function violations(surface, readFile, fileExists = (rel) => existsSync(path.join(root, rel))) {
  const out = [];
  for (const file of surface.files) {
    if (!fileExists(file)) {
      out.push(`${surface.name}: missing renderer file ${file}`);
      continue;
    }
    const src = readFile(file);
    for (const { re, why } of FORBIDDEN) {
      if (re.test(src)) out.push(`${surface.name}: ${file} ${why}`);
    }
  }
  for (const { file, includes } of surface.requires) {
    const src = readFile(file);
    for (const needle of includes) {
      if (!src.includes(needle)) out.push(`${surface.name}: ${file} does not use shared kit (${needle})`);
    }
  }
  return out;
}

const disk = (rel) => read(rel);

test("the kit bubble actually carries the DOM contract the surfaces must share", () => {
  const src = read(`${KIT}/MessageBubble.tsx`);
  for (const token of BUBBLE_CONTRACT) {
    assert.ok(src.includes(token), `MessageBubble lost contract token ${token}`);
  }
});

test("every real surface consumes the shared kit (no divergent hand-rolled DOM)", () => {
  for (const surface of SURFACES) {
    assert.deepEqual(violations(surface, disk), [], surface.name);
  }
});

// Green: a conforming surface fixture passes the same analyzer.
test("green fixture: a surface importing the kit is accepted", () => {
  const surface = {
    name: "fixture-conforming",
    files: ["fixture.tsx"],
    requires: [{ file: "fixture.tsx", includes: ['from "@/components/chat-kit"'] }],
  };
  const src = 'import { MessageBubble, Markdown } from "@/components/chat-kit";\nexport const X = () => null;\n';
  assert.deepEqual(violations(surface, () => src, () => true), []);
});

// Red: a surface that hand-rolls the bubble's DOM is flagged.
test("red fixture: a hand-rolled bubble is rejected", () => {
  const surface = {
    name: "fixture-divergent",
    files: ["fixture.tsx"],
    requires: [{ file: "fixture.tsx", includes: ['from "@/components/chat-kit"'] }],
  };
  const src = [
    "export function MessageBubble({ role, children }) {",
    '  return <div className="rounded-2xl px-4 py-2 text-sm whitespace-pre-wrap break-words bg-secondary">{children}</div>;',
    "}",
  ].join("\n");
  const found = violations(surface, () => src, () => true);
  assert.ok(found.some((v) => v.includes("second bubble")), found.join("\n"));
  assert.ok(found.some((v) => v.includes("hand-rolls the bubble")), found.join("\n"));
  assert.ok(found.some((v) => v.includes("does not use shared kit")), found.join("\n"));
});

// Red: a surface that reaches around the kit for its own Markdown is flagged.
test("red fixture: a second Markdown renderer is rejected", () => {
  const surface = {
    name: "fixture-second-markdown",
    files: ["fixture.tsx"],
    requires: [{ file: "fixture.tsx", includes: ['from "@/components/chat-kit"'] }],
  };
  const src = 'import ReactMarkdown from "react-markdown";\nexport const X = () => null;\n';
  assert.ok(violations(surface, () => src, () => true).some((v) => v.includes("second Markdown renderer")));
});
