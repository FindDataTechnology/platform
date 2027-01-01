#!/usr/bin/env node
// ── ChatWelcome slots (unify-conversation-surface 2.4) ────────────────────────
//
// The welcome state is now one structure with four injectable slots (greeting,
// suggestions, recents, primary action). A weakened host (embed, line copilot)
// passes only what it has; 壹座 passes its full inventory. This pins:
//
//   1. a weak host renders injected greeting + suggestions and NO recents
//   2. clicking a suggestion PREFILLS the composer — it never sends
//   3. ChatWelcome renders through the shared structure (one welcome, not two)
//
//   node --test scripts/test-chat-kit-welcome-slots.mjs

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, "..");
const webDir = path.join(root, "web");
const esbuildBin = path.join(webDir, "node_modules", ".bin", "esbuild");
const skip = existsSync(esbuildBin) ? false : "web/node_modules not installed (esbuild missing) — run `npm --prefix web ci`";

const ENTRY = `
import { renderToStaticMarkup } from "react-dom/server";
import { Welcome, WelcomeSuggestions, WelcomeRecents } from "./src/components/chat-kit/Welcome";

// React elements are plain objects; walk them to find the rendered buttons.
function walk(node, fn) {
  if (node == null || typeof node !== "object") return;
  if (Array.isArray(node)) {
    for (const child of node) walk(child, fn);
    return;
  }
  if (node.props) {
    fn(node);
    walk(node.props.children, fn);
  }
}

const items = [
  { key: "docs", title: "读文档", text: "帮我总结这份合同\\n并列出风险点" },
  { key: "write", title: "写作", text: "写一封求职信" },
];

// A weakened host: greeting + suggestions only. No recents, no footer.
const weakMarkup = renderToStaticMarkup(
  <Welcome
    testId="weak-welcome"
    greeting="你好，我是弱化宿主"
    suggestions={<WelcomeSuggestions heading="试试这些" items={items} onPrefill={() => {}} />}
  />,
);

// Click the first suggestion by invoking its handler on the element tree.
const prefilled = [];
let sent = 0;
const onSend = () => { sent += 1; };
const tree = WelcomeSuggestions({ items, onPrefill: (text) => prefilled.push(text), onSend });
const buttons = [];
walk(tree, (el) => {
  if (el.props && el.props["data-testid"] === "welcome-prompt-card") buttons.push(el);
});
if (buttons.length !== 2) throw new Error("expected 2 suggestion buttons, got " + buttons.length);
buttons[0].props.onClick();

// Recents render through the same structure and call onOpen with the id.
const opened = [];
const recentMarkup = renderToStaticMarkup(
  <WelcomeRecents
    heading="最近"
    items={[{ id: "s1", title: "会话一", updatedAt: 0 }]}
    onOpen={(id) => opened.push(id)}
    viewAllLabel="全部"
    viewLessLabel="收起"
  />,
);

process.stdout.write(
  "---RENDERCHECK---" +
    JSON.stringify({ weakMarkup, recentMarkup, prefilled, sent, buttonCount: buttons.length }),
);
`;

let result = null;
function render() {
  if (result) return result;
  const entry = path.join(webDir, ".test-chat-kit-welcome-slots.tsx");
  const dir = mkdtempSync(path.join(tmpdir(), "chat-kit-welcome-slots-"));
  const bundle = path.join(dir, "bundle.cjs");
  try {
    writeFileSync(entry, ENTRY, "utf8");
    execFileSync(
      esbuildBin,
      [entry, "--bundle", "--platform=node", "--format=cjs", `--outfile=${bundle}`, "--log-level=error",
        "--define:import.meta.glob=__tideImportGlob",
        "--banner:js=globalThis.__tideImportGlob = () => ({});"],
      { cwd: webDir, stdio: "inherit" },
    );
    const stdout = execFileSync(process.execPath, [bundle], { encoding: "utf8", maxBuffer: 64 << 20 });
    const marker = "---RENDERCHECK---";
    result = JSON.parse(stdout.slice(stdout.indexOf(marker) + marker.length));
    return result;
  } finally {
    rmSync(entry, { force: true });
    rmSync(dir, { recursive: true, force: true });
  }
}

test("a weakened host injects greeting + suggestions and nothing it did not pass", { skip }, () => {
  const { weakMarkup } = render();
  assert.match(weakMarkup, /data-testid="weak-welcome"/);
  assert.match(weakMarkup, /你好，我是弱化宿主/);
  assert.match(weakMarkup, /试试这些/);
  assert.equal((weakMarkup.match(/data-testid="welcome-prompt-card"/g) || []).length, 2);
  assert.doesNotMatch(weakMarkup, /welcome-recent-row/);
  assert.doesNotMatch(weakMarkup, /<footer/);
});

test("clicking a suggestion PREFILLS with the full text and never sends", { skip }, () => {
  const { prefilled, sent, buttonCount } = render();
  assert.equal(buttonCount, 2);
  assert.deepEqual(prefilled, ["帮我总结这份合同\n并列出风险点"]);
  assert.equal(sent, 0, "a suggestion click must not send");
});

test("recents are part of the same structure and open by id", { skip }, () => {
  const { recentMarkup } = render();
  assert.match(recentMarkup, /data-testid="welcome-recent-row" data-session-id="s1"/);
  assert.match(recentMarkup, /会话一/);
});

test("ChatWelcome renders through the shared welcome structure", () => {
  const source = readFileSync(path.join(webDir, "src/components/chat-kit/ChatWelcome.tsx"), "utf8");
  assert.match(source, /import \{[^}]*Welcome[^}]*\} from "\.\/Welcome"/);
  assert.match(source, /<Welcome\b/);
  const exported = readFileSync(path.join(webDir, "src/components/chat-kit/index.ts"), "utf8");
  assert.match(exported, /Welcome, WelcomeSuggestions, WelcomeRecents/);
});
