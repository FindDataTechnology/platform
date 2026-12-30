#!/usr/bin/env node
// ── Chat composer shell (unify-conversation-surface 2.3) ─────────────────────
//
// The conversation input frame lives in exactly one place —
// web/src/components/chat-kit/ComposerShell.tsx. Both hosts (壹座's Composer
// and 智语's RoomComposer) render through it and inject their own slots (voice,
// attachments, control strip, mention). This pins:
//
//   1. both hosts import and render <ComposerShell> and carry no drag/card
//      frame of their own (no second hand-rolled composer frame)
//   2. the shell renders every injected slot in order: above → leading →
//      attachments → status → body → controls
//   3. exactly one <ComposerShell> definition exists under web/src
//
//   node --test scripts/test-chat-kit-composer-shell.mjs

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

const HOSTS = {
  chat: path.join(srcDir, "components/chat-kit/Composer.tsx"),
  room: path.join(srcDir, "components/zhiyu/RoomComposer.tsx"),
};

const ENTRY = `
import { renderToStaticMarkup } from "react-dom/server";
import { ComposerShell } from "./src/components/chat-kit/ComposerShell";

const markup = renderToStaticMarkup(
  <ComposerShell
    layout="column"
    className="host-outer"
    cardClassName="host-card"
    above=<span data-slot="above">A</span>
    leading=<span data-slot="leading">L</span>
    attachments=<span data-slot="attachments">T</span>
    status=<span data-slot="status">S</span>
    controls=<span data-slot="controls">C</span>
    onDropFiles={() => {}}
    dropHint=<span data-slot="drop-hint">drop</span>
  >
    <span data-slot="body">B</span>
  </ComposerShell>,
);

process.stdout.write("---RENDERCHECK---" + JSON.stringify({ markup }));
`;

let rendered = null;
function render() {
  if (rendered) return rendered;
  const entry = path.join(webDir, ".test-chat-kit-composer-shell.tsx");
  const dir = mkdtempSync(path.join(tmpdir(), "chat-kit-composer-shell-"));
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

test("both conversation hosts render through the one ComposerShell", () => {
  for (const [name, file] of Object.entries(HOSTS)) {
    const body = readFileSync(file, "utf8");
    assert.match(body, /import \{ ComposerShell \} from ["'][^"']*ComposerShell["']/, `${name}: imports ComposerShell`);
    assert.match(body, /<ComposerShell\b/, `${name}: renders <ComposerShell>`);
    // The frame is the shell's job now: a host that still wires drag/drop or
    // the bordered card itself is a second frame.
    assert.doesNotMatch(body, /onDrop=/, `${name}: no host-local drop handler`);
    assert.doesNotMatch(body, /onDragOver=/, `${name}: no host-local drag handler`);
  }
});

test("exactly one ComposerShell definition exists under web/src", () => {
  const defs = [];
  const walk = (dir) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (entry.name === "node_modules" || entry.name === "dist") continue;
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (/\.tsx?$/.test(entry.name)) {
        const body = readFileSync(full, "utf8");
        if (/\b(?:export\s+)?function\s+ComposerShell\b/.test(body)) defs.push(path.relative(srcDir, full));
      }
    }
  };
  walk(srcDir);
  assert.deepEqual(defs, ["components/chat-kit/ComposerShell.tsx"]);
});

test("the shell renders every injected slot in order", { skip }, () => {
  const { markup } = render();
  for (const slot of ["above", "leading", "attachments", "status", "body", "controls"]) {
    assert.match(markup, new RegExp(`data-slot="${slot}"`), `renders ${slot}`);
  }
  const order = ["above", "leading", "attachments", "status", "body", "controls"].map((s) =>
    markup.indexOf(`data-slot="${s}"`),
  );
  assert.deepEqual(order, [...order].sort((a, b) => a - b), "slots render in contract order");
  assert.match(markup, /host-outer/);
  assert.match(markup, /host-card/);
  // No drag hint until a drag is in progress.
  assert.doesNotMatch(markup, /data-slot="drop-hint"/);
});
