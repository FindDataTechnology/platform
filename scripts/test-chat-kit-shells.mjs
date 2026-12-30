#!/usr/bin/env node
// ── Conversation shells: page / dock / embed (unify-conversation-surface 3.2) ─
//
// The three mount shapes differ ONLY in chrome: page has a side rail, dock a
// context bar, embed an identity + quota bar. Everything below the bars — the
// body a turn renders into — must be byte-identical, so switching the shell
// never changes conversation behavior.
//
//   1. each variant renders its own slots and none of the other variants'
//   2. the conversation body markup is identical in all three shapes
//   3. 壹座's ChatPage routes through the shell only behind the CHAT_KIT switch
//      (default off), and the switch defaults to the old path
//   4. exactly one ConversationShell definition exists under web/src
//
//   node --test scripts/test-chat-kit-shells.mjs

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, "..");
const webDir = path.join(root, "web");
const srcDir = path.join(webDir, "src");
const esbuildBin = path.join(webDir, "node_modules", ".bin", "esbuild");
const skip = existsSync(esbuildBin) ? false : "web/node_modules not installed (esbuild missing) — run `npm --prefix web ci`";

const ENTRY = `
import { renderToStaticMarkup } from "react-dom/server";
import { ConversationShell } from "./src/components/chat-kit/ConversationShell";

const body = <span data-turn="u1">same turn</span>;
const render = (props) =>
  renderToStaticMarkup(<ConversationShell {...props}>{body}</ConversationShell>);

const page = render({
  variant: "page",
  sidebar: <nav data-slot="sidebar">rail</nav>,
  contextBar: <div data-slot="context">ctx</div>,
  identityBar: <div data-slot="identity">id</div>,
  quotaBar: <div data-slot="quota">quota</div>,
});
const dock = render({ variant: "dock", contextBar: <div data-slot="context">ctx</div> });
const embed = render({
  variant: "embed",
  identityBar: <div data-slot="identity">id</div>,
  quotaBar: <div data-slot="quota">quota</div>,
});

process.stdout.write("---RENDERCHECK---" + JSON.stringify({ page, dock, embed }));
`;

let rendered = null;
function render() {
  if (rendered) return rendered;
  const entry = path.join(webDir, ".test-chat-kit-shells.tsx");
  const dir = mkdtempSync(path.join(tmpdir(), "chat-kit-shells-"));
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
    const stdout = execFileSync(process.execPath, [bundle], { encoding: "utf8", maxBuffer: 16 << 20 });
    const marker = "---RENDERCHECK---";
    rendered = JSON.parse(stdout.slice(stdout.indexOf(marker) + marker.length));
    return rendered;
  } finally {
    rmSync(entry, { force: true });
    rmSync(dir, { recursive: true, force: true });
  }
}

const BODY_MARKUP = /<div data-testid="conversation-body"[^>]*><span data-turn="u1">same turn<\/span><\/div>/;

test("page shell renders the side rail and no dock/embed bars", { skip }, () => {
  const { page } = render();
  assert.match(page, /data-shell="page"/);
  assert.match(page, /data-slot="sidebar"/);
  assert.doesNotMatch(page, /data-slot="context"/);
  assert.doesNotMatch(page, /data-slot="identity"/);
  assert.doesNotMatch(page, /data-slot="quota"/);
  assert.match(page, BODY_MARKUP);
});

test("dock shell renders only the context bar", { skip }, () => {
  const { dock } = render();
  assert.match(dock, /data-shell="dock"/);
  assert.match(dock, /data-slot="context"/);
  assert.doesNotMatch(dock, /data-slot="sidebar"/);
  assert.doesNotMatch(dock, /data-slot="identity"/);
  assert.doesNotMatch(dock, /data-slot="quota"/);
  assert.match(dock, BODY_MARKUP);
});

test("embed shell renders identity + quota bars", { skip }, () => {
  const { embed } = render();
  assert.match(embed, /data-shell="embed"/);
  assert.match(embed, /data-slot="identity"/);
  assert.match(embed, /data-slot="quota"/);
  assert.doesNotMatch(embed, /data-slot="sidebar"/);
  assert.doesNotMatch(embed, /data-slot="context"/);
  assert.match(embed, BODY_MARKUP);
});

test("switching the shell does not change the conversation body", { skip }, () => {
  const { page, dock, embed } = render();
  const extract = (markup) => markup.match(BODY_MARKUP)[0];
  assert.equal(extract(page), extract(dock));
  assert.equal(extract(dock), extract(embed));
});

test("CHAT_KIT defaults off and only 1/on turns the shell on", async () => {
  const { chatKitEnabled } = await import(path.join(srcDir, "lib/chat-kit-flag.ts"));
  assert.equal(chatKitEnabled(undefined), false, "unset must keep the old path");
  assert.equal(chatKitEnabled(""), false);
  assert.equal(chatKitEnabled("0"), false);
  assert.equal(chatKitEnabled("off"), false);
  assert.equal(chatKitEnabled("1"), true);
  assert.equal(chatKitEnabled(" on "), true);
});

test("ChatPage routes through ConversationShell behind the switch", () => {
  const page = readFileSync(path.join(srcDir, "pages/ChatPage.tsx"), "utf8");
  assert.match(page, /import \{[^}]*ConversationShell[^}]*\} from "@\/components\/chat-kit"/);
  assert.match(page, /import \{[^}]*\bchatKitEnabled\b[^}]*\} from "@\/lib\/chat-kit-flag"/);
  assert.match(page, /const shellEnabled = chatKitEnabled\(\)/);
  assert.match(page, /\{shellEnabled \? \(\s*<ConversationShell/);
  assert.match(page, /variant=\{embedMode \? "dock" : "page"\}/);
  // The old two-column pane is still the fallback, not deleted.
  assert.match(page, /\) : \(\s*conversationPane\s*\)\}/);
});

test("the kit exports the shell and has exactly one definition", () => {
  const exported = readFileSync(path.join(srcDir, "components/chat-kit/index.ts"), "utf8");
  assert.match(exported, /export \{ ConversationShell \} from "\.\/ConversationShell"/);
  assert.match(exported, /ConversationShellProps/);
  const hits = [];
  const walk = (dir) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(p);
      else if (/\.(tsx?|jsx?)$/.test(entry.name)) {
        if (/export function ConversationShell\b/.test(readFileSync(p, "utf8"))) hits.push(p);
      }
    }
  };
  walk(srcDir);
  assert.deepEqual(hits, [path.join(srcDir, "components/chat-kit/ConversationShell.tsx")]);
});
