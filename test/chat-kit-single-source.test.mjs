// conversation-multi-agent-ux — 2.3 交付：chat-kit single-source 闸自测。
//
// 闸本体在 scripts/check-chat-kit-single-source.mjs：对话呈现只能有一份，
// 住在 web/src/components/chat-kit/。这里做两件事：
//  1. 真实树是绿的（没有第二个副本 / 第二个 Markdown 渲染器）；
//  2. 往临时树里注入违规样本时闸会变红（scanChatKitSingleSource 有违规，
//     CLI 退出码 1）——防止闸退化成永远 ok 的空壳。
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

import { scanChatKitSingleSource } from "../scripts/check-chat-kit-single-source.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(here, "..");
const gateScript = path.join(repoRoot, "scripts/check-chat-kit-single-source.mjs");
const realRoot = path.join(repoRoot, "web/src");

function withTempTree(files, fn) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "chat-kit-gate-"));
  try {
    for (const [rel, body] of Object.entries(files)) {
      const full = path.join(dir, rel);
      fs.mkdirSync(path.dirname(full), { recursive: true });
      fs.writeFileSync(full, body, "utf8");
    }
    return fn(dir);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

function runGate(root) {
  return spawnSync(process.execPath, [gateScript, root], { encoding: "utf8" });
}

test("real web/src tree is green — no second chat-kit copy or Markdown renderer", () => {
  assert.deepEqual(scanChatKitSingleSource(realRoot), []);
  const r = runGate(realRoot);
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /chat-kit single-source gate: ok/);
});

test("a component defined inside components/chat-kit/ is allowed", () => {
  const violations = withTempTree(
    { "components/chat-kit/AssistantTurn.tsx": "export function AssistantTurn() { return null; }\n" },
    (root) => scanChatKitSingleSource(root),
  );
  assert.deepEqual(violations, []);
});

test("injected second-component outside chat-kit turns the gate red", () => {
  const violations = withTempTree(
    { "pages/SecondChat.tsx": "export function AssistantTurn() { return null; }\n" },
    (root) => {
      const v = scanChatKitSingleSource(root);
      const r = runGate(root);
      assert.equal(r.status, 1, "CLI must exit 1 on a violation");
      assert.match(r.stderr, /second-component: pages\/SecondChat\.tsx/);
      return v;
    },
  );
  assert.equal(violations.length, 1);
  assert.equal(violations[0].rule, "second-component");
  assert.equal(violations[0].file, "pages/SecondChat.tsx");
});

test("injected react-markdown import outside chat-kit turns the gate red", () => {
  const violations = withTempTree(
    { "pages/RogueMarkdown.tsx": 'import ReactMarkdown from "react-markdown";\nexport const X = ReactMarkdown;\n' },
    (root) => scanChatKitSingleSource(root),
  );
  assert.ok(violations.some((v) => v.rule === "second-markdown" && v.file === "pages/RogueMarkdown.tsx"));
});

test("injected local renderMarkdown definition turns the gate red", () => {
  const violations = withTempTree(
    { "lib/render.ts": "export function renderMarkdown(src: string) { return src; }\n" },
    (root) => scanChatKitSingleSource(root),
  );
  assert.ok(violations.some((v) => v.rule === "second-markdown" && v.file === "lib/render.ts"));
});

test("CLI exits 1 when violations exist and 0 on a clean tree", () => {
  withTempTree(
    {
      "pages/Clean.tsx": "export function Page() { return null; }\n",
      "pages/Bad.tsx": "export const ToolBlock = () => null;\n",
    },
    (root) => {
      const bad = runGate(root);
      assert.equal(bad.status, 1);
      assert.match(bad.stderr, /chat-kit single-source gate: 1 violation/);
    },
  );
  withTempTree({ "pages/Clean.tsx": "export function Page() { return null; }\n" }, (root) => {
    const ok = runGate(root);
    assert.equal(ok.status, 0, ok.stderr);
  });
});