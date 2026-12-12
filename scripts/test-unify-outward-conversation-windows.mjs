#!/usr/bin/env node
// Gate for unify-outward-conversation-windows 4.2: chat-kit theme contrast,
// outward-window locale parity, and one markdown renderer.
// Run: node --test scripts/test-unify-outward-conversation-windows.mjs

import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { collectKeys, diffLocale } from "./locale-parity.mjs";
import { scanChatKitSingleSource, HOST_MARKDOWN_ALLOWLIST } from "./check-chat-kit-single-source.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, "..");

// WCAG contrast from hex sRGB. oklch pairs are covered by test-palette-contrast;
// --fd-chat-* is host-authored hex, so it needs its own arithmetic.
function luminance(hex) {
  const channels = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255);
  const [r, g, b] = channels.map((v) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}
function contrast(fg, bg) {
  const [hi, lo] = [luminance(fg), luminance(bg)].sort((a, b) => b - a);
  return (hi + 0.05) / (lo + 0.05);
}

// Pinned from fd-wanxing/wanxing-web/src/index.css (the only host setting
// --fd-chat-* today). The kit ships light fallbacks only and 0.1.3 has no dark
// theme; when a kit-owned theme lands, parse that instead of this fixture.
const HOST_THEMES = {
  light: {
    "user-fg": "#ffffff",
    "user-bg": "#a6402f",
    "quiet-fg": "#475569",
    "quiet-bg": "#f8fafc",
    accent: "#a6402f",
    surface: "#ffffff",
  },
  dark: {
    "user-fg": "#ffffff",
    "user-bg": "#b5544a",
    "quiet-fg": "#94a3b8",
    "quiet-bg": "#0f172a",
    accent: "#d98a77",
    surface: "#0f172a",
  },
};
// Pairs the kit actually renders: bubble text on its fill, quiet/note text on
// its surface, and accent labels/icons on the surface.
const TOKEN_PAIRS = [
  ["user-fg", "user-bg", 4.5],
  ["quiet-fg", "quiet-bg", 4.5],
  ["accent", "surface", 4.5],
];

test("contrast: every --fd-chat-* pair clears AA in light and dark", () => {
  assert.ok(contrast("#ffffff", "#ffffff") < 4.5, "the contrast helper must reject a bad pair");
  for (const [theme, tokens] of Object.entries(HOST_THEMES)) {
    const failures = TOKEN_PAIRS.filter(
      ([fg, bg, min]) => contrast(tokens[fg], tokens[bg]) < min,
    ).map(([fg, bg, min]) => `${fg} on ${bg} (${min}:1)`);
    assert.deepEqual(failures, [], `${theme} host theme contrast failures`);
  }
  // In the workspace, check the pin against the real host stylesheet so the
  // fixture cannot go stale. CI only checks out paas, so this is opt-in.
  const cssFile = process.env.FD_WANXING_CSS;
  if (!cssFile) return;
  const css = fs.readFileSync(cssFile, "utf8");
  const rootBlocks = [...css.matchAll(/:root\s*\{([^}]*)\}/g)].map((m) => m[1]);
  const lightBlock = rootBlocks.find((b) => b.includes("--fd-chat-accent")) ?? "";
  const blocks = {
    light: lightBlock,
    dark:
      [...css.matchAll(/@media\s*\(prefers-color-scheme:\s*dark\)\s*\{\s*:root\s*\{([^}]*)\}/g)]
        .map((m) => m[1])
        .find((b) => b.includes("--fd-chat-accent")) ?? "",
  };
  for (const [theme, tokens] of Object.entries(HOST_THEMES)) {
    assert.ok(blocks[theme], `${theme} host theme block missing from ${cssFile}`);
    for (const [token, hex] of Object.entries(tokens)) {
      const re = new RegExp(`--fd-chat-${token}:\\s*(#[0-9a-fA-F]{6})`);
      const actual = (blocks[theme].match(re)?.[1] ?? lightBlock.match(re)?.[1])?.toLowerCase();
      assert.equal(actual, hex, `${theme} --fd-chat-${token} drifted from the pinned fixture`);
    }
  }
});

const LOCALES_DIR = path.join(root, "web", "src", "locales");
// The outward conversation surfaces are the chat window and the site copilot.
const CONVERSATION_PREFIXES = ["chat.", "copilot."];
const conversationKeys = (data) =>
  Object.fromEntries(
    Object.entries(data).filter(([k]) =>
      CONVERSATION_PREFIXES.some((p) => k === p.slice(0, -1) || k.startsWith(p)),
    ),
  );

test("i18n: every locale carries the same chat-kit/conversation key set", () => {
  const load = (locale) =>
    JSON.parse(fs.readFileSync(path.join(LOCALES_DIR, locale, "common.json"), "utf8"));
  const source = new Set(collectKeys(conversationKeys(load("en"))));
  assert.ok(source.size > 0, "english must define conversation keys");
  const locales = fs.readdirSync(LOCALES_DIR).filter((d) => fs.statSync(path.join(LOCALES_DIR, d)).isDirectory());
  assert.ok(locales.includes("en"), "en locale must exist");
  for (const locale of locales) {
    const { missing, extra, empty } = diffLocale(source, conversationKeys(load(locale)));
    assert.deepEqual(
      { missing, extra, empty },
      { missing: [], extra: [], empty: [] },
      `${locale} conversation locale drift`,
    );
  }
});

function fixture(files) {
  const dir = mkdtempUnderHost();
  for (const [rel, body] of Object.entries(files)) {
    const full = path.join(dir, rel);
    fs.mkdirSync(path.dirname(full), { recursive: true });
    fs.writeFileSync(full, body);
  }
  return dir;
}
function mkdtempUnderHost() {
  const parent = fs.mkdtempSync(path.join(os.tmpdir(), "outward-windows-"));
  return path.join(parent, "wanxing-web", "src");
}

const DEFINITION = "export function renderMarkdown(text) { return text; }\n";
const CALL = "import { renderMarkdown } from '../chat-core.js';\nexport const html = renderMarkdown('x');\n";

test("markdown: the documented host renderer is allowed; a new one is not", () => {
  assert.ok(HOST_MARKDOWN_ALLOWLIST.get("wanxing-web/src")?.has("chat-core.js"));
  const allowed = fixture({ "chat-core.js": DEFINITION, "views/ChatView.jsx": CALL });
  const rogue = fixture({ "chat-core.js": DEFINITION, "views/Rogue.jsx": DEFINITION });
  try {
    assert.deepEqual(scanChatKitSingleSource(allowed), [], "call sites are not a second renderer");
    const violations = scanChatKitSingleSource(rogue);
    assert.equal(violations.length, 1);
    assert.equal(violations[0].rule, "second-markdown");
    assert.match(violations[0].file, /Rogue\.jsx$/);
  } finally {
    for (const dir of [allowed, rogue]) fs.rmSync(path.dirname(path.dirname(dir)), { recursive: true, force: true });
  }
});

test("markdown: real trees have no unexplained second renderer", () => {
  assert.deepEqual(scanChatKitSingleSource(path.join(root, "web", "src")), []);
  // Cross-repo proof when this gate runs in the workspace: pass the real host
  // src explicitly (CI only has paas, so the fixture above encodes its truth).
  const wanxingSrc = process.env.FD_WANXING_SRC;
  if (wanxingSrc) assert.deepEqual(scanChatKitSingleSource(wanxingSrc), []);
});
