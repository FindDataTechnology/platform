#!/usr/bin/env node
// ── Facet conversation reuse + render smoke (unify-conversation-surface 6.1/6.2) ─
//
// FACET (facet) has no conversation surface of its own, but it must be able to
// reuse the shared chat-kit presentation through the shared alias without
// instantiating 壹座's store or adding zustand to its dependencies (6.1), and a
// fake controller must render a turn containing a tool/ask with the SAME DOM
// shape 壹座 renders (6.2).
//
// Two lanes:
//   • source lane (always): facet imports the kit via `@platform/core`
//     (add-surface-contract 3.3 replaced the old `@` → web/src alias with the
//     canonical shared-core alias), keeps zustand out of its own dependency
//     list, and its presenter never touches useChatStore.
//   • render lane (skipped when tooling is absent): esbuild + react-dom/server
//     renders facet's presenter with a fake controller and asserts the shared
//     kit's DOM contract appears — the same testids/bubble tokens 壹座 emits.
//
// Run: node --test scripts/test-facet-conversation-smoke.mjs

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, "..");
const facetWeb = path.join(root, "facet/web");
const facetSrc = path.join(facetWeb, "src");
// The render lane runs through web's toolchain: one React copy (facet and web
// resolve their own installs otherwise — the vite config dedupes them, plain
// esbuild does not). The facet presenter is imported relatively; its `@/…`
// imports resolve through web/tsconfig.json into the same web/src tree.
const webDir = path.join(root, "web");
const presenter = path.join(facetSrc, "ConversationTranscript.tsx");
const read = (p) => readFileSync(p, "utf8");

const esbuildBin = path.join(webDir, "node_modules/.bin/esbuild");
const skip = existsSync(esbuildBin) ? false : "web/node_modules not installed (esbuild missing) — run `npm --prefix web ci`";

const ENTRY = `
import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter } from "react-router-dom";
import { ConversationTranscript } from "../facet/web/src/ConversationTranscript";

// A fake snapshot: exactly the turns a facet host would inject. No store, no
// identity/credit. One user turn; one assistant turn with a tool/ask block (an
// errored ask defaults the activity group open so the shared card renders) and
// a text block (the shared Markdown). ConversationTranscript takes a
// ConversationSnapshot ({turns, streaming, status}), not the old controller prop.
const snapshot = {
  streaming: false,
  status: "connected",
  turns: [
    { id: "u1", role: "user", text: "帮我看看这个" },
    {
      id: "a1",
      role: "assistant",
      status: "done",
      blocks: [
        { kind: "text", text: "好的，先确认一个问题。" },
        {
          kind: "tool",
          id: "b1",
          name: "ask_user_question",
          args: { questions: [{ id: "q1", question: "选哪个？", options: [{ label: "A" }, { label: "B" }] }] },
          state: "error",
          result: "cancelled",
          open: false,
        },
      ],
    },
  ],
};

const markup = renderToStaticMarkup(
  <MemoryRouter>
    <ConversationTranscript snapshot={snapshot} />
  </MemoryRouter>,
);

process.stdout.write("---RENDERCHECK---" + JSON.stringify({ markup }));
`;

let rendered = null;
function render() {
  if (rendered) return rendered;
  const entry = path.join(webDir, ".test-facet-conversation.tsx");
  const dir = mkdtempSync(path.join(tmpdir(), "facet-conversation-smoke-"));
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
        `--outfile=${bundle}`,
        "--log-level=error",
        // Raw esbuild has no Vite glob transform; keep web/src/i18n importable
        // in the Node render bundle (the shared kit pulls i18n through hooks).
        "--define:import.meta.glob=__tideImportGlob",
        "--banner:js=globalThis.__tideImportGlob = () => ({});",
        // facet's vite build aliases these; raw esbuild needs both spelled out.
        // Point at the SOURCE DIRECTORIES (prefix-wise), the same shape
        // facet/web/vite.config.ts uses: `@platform/core` is imported with
        // subpaths (`@platform/core/shared/...`, `@platform/core/store/...`),
        // and facet-components' chat/primitives is a subpath as well. A file
        // target would turn `.../index.ts/shared/...` into a missing path.
        `--alias:@platform/core=${path.join(root, "packages/core/src")}`,
        `--alias:@platform/lib=${path.join(root, "lib")}`,
        `--alias:@finddatatechnology/facet-components=${path.join(root, "packages/facet-components/src")}`,
        // facet/web's own vite config aliases chat-kit to the in-repo SOURCE
        // (vite.config.ts: "chat-kit ships source (no prebuilt dist in this
        // checkout)"). Without the same alias here, esbuild resolves the
        // PUBLISHED 0.1.3 dist, which lacks ForkableTurn/VersionToggle →
        // "No matching export" (cdc20216 shard 4, 2026-12-11).
        `--alias:@finddatatechnology/chat-kit=${path.join(root, "packages/chat-kit/src/index.ts")}`,
        // The source alias makes chat-kit resolve react from the REPO ROOT while
        // the entry's react-dom comes from web/ — two React copies, and
        // ForkableTurn's useState hits the null dispatcher ("Invalid hook call",
        // same family as the NODE_PATH note below). Pin both to web's copy.
        // Alias the PACKAGE DIRECTORIES: esbuild applies aliases prefix-wise,
        // so subpaths (react/jsx-runtime, react-dom/server) resolve inside.
        `--alias:react=${path.join(webDir, "node_modules/react")}`,
        `--alias:react-dom=${path.join(webDir, "node_modules/react-dom")}`,
      ],
      // facet/web has no node_modules in CI; its JSX compiles to
      // "react/jsx-runtime" and resolves from the importer's tree, so point the
      // resolver at web's copy — the same single install the entry uses.
      { cwd: webDir, stdio: "inherit", env: { ...process.env, NODE_PATH: path.join(webDir, "node_modules") } },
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

test("6.1 facet reuses the shared kit through the @ alias", () => {
  assert.ok(existsSync(presenter), "facet presenter exists");
  const src = read(presenter);
  // The turn renderers are the kit's own files, not a facet copy.
  // add-surface-contract 3.3: the old `@` → ../../web/src alias was removed;
  // facet/web now imports shared UI through the canonical `@platform/core`.
  assert.match(src, /from ["']@platform\/core\/shared\/components\/chat-kit\/AssistantTurn["']/);
  assert.match(src, /from ["']@platform\/core\/shared\/components\/chat-kit\/UserTurn["']/);
  // The alias mechanism is the canonical shared-core alias.
  assert.match(
    read(path.join(facetWeb, "vite.config.ts")),
    /"@platform\/core":\s*path\.resolve\(import\.meta\.dirname,\s*"\.\.\/\.\.\/packages\/core\/src"\)/,
  );
  assert.match(
    read(path.join(facetWeb, "tsconfig.json")),
    /"@platform\/core\/\*":\s*\[\s*"\.\.\/\.\.\/packages\/core\/src\/\*"/,
  );
  // The cross-app `@` alias must stay deleted (import gate: no facade back into web/src).
  assert.doesNotMatch(read(path.join(facetWeb, "vite.config.ts")), /"@":\s*WEB_SRC/);
});

test("6.1 facet keeps zustand out and never instantiates the 壹座 store", () => {
  const pkg = JSON.parse(read(path.join(facetWeb, "package.json")));
  const deps = { ...pkg.dependencies, ...pkg.devDependencies };
  assert.equal(deps.zustand, undefined, "facet must not declare zustand");
  assert.equal(deps["@platform/core"], "file:../packages/core", "core stays the source package, not a fork");

  const facetSources = [
    presenter,
    ...readdirRecursive(facetSrc).filter((f) => f !== presenter && /\.(ts|tsx)$/.test(f)),
  ];
  for (const file of facetSources) {
    const src = read(file);
    assert.doesNotMatch(src, /from ["']zustand["']/, `${path.relative(root, file)}: no direct zustand import`);
    assert.doesNotMatch(
      src,
      /import[^;]*\buseChatStore\b/,
      `${path.relative(root, file)}: must not import the 壹座 store`,
    );
  }
});

test("6.2 a fake controller renders a tool/ask turn with the kit's DOM contract", { skip }, () => {
  const { markup } = render();
  // Same top-level containers 壹座 renders.
  assert.match(markup, /data-testid="facet-conversation"/);
  assert.match(markup, /data-testid="turn-user"/);
  assert.match(markup, /data-testid="turn-assistant"/);
  // The tool/ask card is the kit's, not a facet hand-roll.
  assert.match(markup, /data-testid="activity-group"/);
  assert.match(markup, /data-testid="question-card"/);
  // The user bubble carries the one shared bubble contract (3.1 tokens).
  assert.match(markup, /bg-chat-user-bubble/);
  assert.match(markup, /rounded-2xl px-4 py-2 text-sm/);
});

function readdirRecursive(dir, out = []) {
  for (const entry of readdirSyncSafe(dir)) {
    if (entry === "node_modules" || entry === "dist") continue;
    const full = path.join(dir, entry);
    if (isDir(full)) readdirRecursive(full, out);
    else out.push(full);
  }
  return out;
}

// tiny fs shims so the walker reads cleanly above
function readdirSyncSafe(dir) {
  try {
    return readdirSync(dir);
  } catch {
    return [];
  }
}
function isDir(p) {
  try {
    return statSync(p).isDirectory();
  } catch {
    return false;
  }
}
