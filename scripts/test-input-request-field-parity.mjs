#!/usr/bin/env node
// ── Input-request field parity (unify-conversation-surface 2.6) ───────────────
//
// The in-chat card and the inbox card used to carry near-identical FieldControl
// copies. A field that behaves one way in chat and another in the inbox is the
// exact drift this change exists to stop. This pins:
//
//   1. exactly one FieldControl definition under web/src (the inbox imports it)
//   2. the inbox renders every field kind with the shared control's testids/markup
//
//   node --test scripts/test-input-request-field-parity.mjs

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
const esbuildBin = path.join(webDir, "node_modules", ".bin", "esbuild");
const skip = existsSync(esbuildBin) ? false : "web/node_modules not installed (esbuild missing) — run `npm --prefix web ci`";

function sourceFiles(dir, out = []) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === "node_modules") continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) sourceFiles(full, out);
    else if (/\.(ts|tsx)$/.test(entry.name)) out.push(full);
  }
  return out;
}

test("one FieldControl, imported by both hosts", () => {
  const defs = sourceFiles(path.join(webDir, "src"))
    .filter((f) => /(?:^|\n)\s*(?:export\s+)?function\s+FieldControl\b/.test(readFileSync(f, "utf8")))
    .map((f) => path.relative(root, f));
  assert.deepEqual(defs, ["web/src/components/chat-kit/InputRequestCard.tsx"]);
  const inbox = readFileSync(path.join(webDir, "src/components/InputRequestInboxCard.tsx"), "utf8");
  assert.match(inbox, /FieldControl\s*\}\s*from\s*"@\/components\/chat-kit"/);
});

const ENTRY = `
import i18next from "i18next";
import { initReactI18next } from "react-i18next";
import { renderToStaticMarkup } from "react-dom/server";
import zhCN from "./src/locales/zh-CN/common.json";
import { InputRequestInboxCard } from "./src/components/InputRequestInboxCard";

async function main() {
  await i18next.use(initReactI18next).init({
    lng: "zh-CN",
    fallbackLng: false,
    defaultNS: "common",
    resources: { "zh-CN": { common: zhCN } },
    interpolation: { escapeValue: false },
  });
  const request = {
    requestId: "ir_1",
    state: "pending",
    expiresAt: Date.now() + 3600000,
    card: {
      type: "form",
      title: "T",
      fields: [
        { key: "name", kind: "text", label: "Name", required: true },
        { key: "qty", kind: "number", label: "Qty", unit: "kg" },
        { key: "when", kind: "date", label: "When" },
        { key: "notes", kind: "multiline", label: "Notes" },
        { key: "kind", kind: "enum", label: "Kind", options: [{ value: "a", label: "A" }, { value: "b", label: "B" }] },
        { key: "agree", kind: "boolean", label: "Agree" },
        { key: "doc", kind: "file", label: "Doc" },
      ],
    },
  };
  process.stdout.write("---RENDERCHECK---" + JSON.stringify(renderToStaticMarkup(<InputRequestInboxCard request={request} />)));
}

main();
`;

let markup = null;
function render() {
  if (markup) return markup;
  const entry = path.join(webDir, ".test-input-request-field-parity.tsx");
  const dir = mkdtempSync(path.join(tmpdir(), "input-request-field-parity-"));
  const bundle = path.join(dir, "bundle.cjs");
  try {
    writeFileSync(entry, ENTRY, "utf8");
    execFileSync(
      esbuildBin,
      [
        entry,
        "--bundle",
        "--platform=node",
        "--format=cjs",
        "--loader:.json=json",
        `--outfile=${bundle}`,
        "--log-level=error",
        // web's vite build aliases the kit to source (pre-publish); raw esbuild
        // must be told too or any settings import fails to resolve in CI.
        `--alias:@finddatatechnology/facet-components=${path.join(root, "packages/facet-components/src/index.ts")}`,
        // The inbox card's chat-kit now reaches OTHER web/src modules through
        // `@/…`, so the entry needs web's own `@` alias as well.
        `--alias:@=${path.join(webDir, "src")}`,
        // chat-kit ALSO rides an `@/…`-free chain here, but the npm-published
        // package resolves fine in CI; preferring the in-repo source when it
        // exists keeps a source checkout building without a publish.
        ...(existsSync(path.join(root, "packages/chat-kit/src/index.ts"))
          ? [`--alias:@finddatatechnology/chat-kit=${path.join(root, "packages/chat-kit/src/index.ts")}`]
          : []),
      ],
      { cwd: webDir, stdio: "inherit" },
    );
    const stdout = execFileSync(process.execPath, [bundle], { encoding: "utf8", maxBuffer: 64 << 20 });
    const marker = "---RENDERCHECK---";
    markup = JSON.parse(stdout.slice(stdout.indexOf(marker) + marker.length));
    return markup;
  } finally {
    rmSync(entry, { force: true });
    rmSync(dir, { recursive: true, force: true });
  }
}

test("inbox renders every field kind through the shared control", { skip }, () => {
  const out = render();
  for (const testid of [
    "input-request-input",
    "input-request-multiline",
    "input-request-option",
    "input-request-boolean",
    "input-request-file",
  ]) {
    assert.match(out, new RegExp(`data-testid="${testid}"`), `missing ${testid}`);
  }
  // The inbox keeps its own DOM-id prefix so both cards can coexist on a page.
  assert.match(out, /id="inbox-ir-name"/);
  assert.match(out, /id="inbox-ir-doc"/);
  // Shared classes mean shared shape, not a second lookalike.
  assert.match(out, /rounded-md border border-border bg-background px-2 py-1/);
});
