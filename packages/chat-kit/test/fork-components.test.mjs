// ForkableTurn / VersionToggle markup — openspec: conversation-editor-replay
// 3.1 / 3.2 (the render half; the decisions live in fork-replay.test.mjs).
//
//   node --test packages/chat-kit/test/fork-components.test.mjs
//
// Same mechanism as turn.test.mjs: the components are compiled with the repo's
// esbuild and rendered through react-dom/server, with react resolved from
// web/node_modules (chat-kit has no own install). Where that tree is absent —
// this 8GB checkout — the file skips with a named reason instead of pretending
// a render happened.
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const pkgDir = path.resolve(here, "..");
// esbuild lives in the repo's own installs. A bare checkout (no node_modules
// anywhere) may point at one it already has: CHAT_KIT_ESBUILD=<bin>.
const esbuildBin = [
  process.env.CHAT_KIT_ESBUILD,
  path.join(pkgDir, "node_modules", ".bin", "esbuild"),
  path.join(pkgDir, "../../web/node_modules/.bin/esbuild"),
].filter(Boolean).find(existsSync);
const skip = esbuildBin ? false : "esbuild missing — run `npm --prefix web ci` (chat-kit has no own install)";
const webNodeModules = path.join(pkgDir, "../../web/node_modules");
// A checkout that has React somewhere else can name that single tree
// (CHAT_KIT_REACT_ROOT=/path/to/node_modules); both react and react-dom are
// then aliased to it so the bundle never carries two React copies (the classic
// "Invalid hook call").
const reactRoot = process.env.CHAT_KIT_REACT_ROOT || "";
const reactAlias = reactRoot
  ? [`--alias:react=${path.join(reactRoot, "react")}`, `--alias:react-dom=${path.join(reactRoot, "react-dom")}`]
  : [];
const resolvePath = [webNodeModules, process.env.CHAT_KIT_NODE_PATH].filter(Boolean).join(path.delimiter);

const ENTRY = `
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { ForkableTurn, VersionToggle } from "../src/index";

const turnBody = createElement("p", { className: "body" }, "the user's message");
const forkable = (props) => renderToStaticMarkup(createElement(ForkableTurn, { turnId: "t3", ...props }, turnBody));

const html = {
  // No host capability: the wrapper renders, but never a dead control.
  noHandler: forkable({}),
  // Hover-revealed (the SSR first paint is the un-hovered state).
  idle: forkable({ onFork: () => {} }),
  // Touch host: always visible.
  always: forkable({ onFork: () => {}, alwaysReveal: true }),
  // Mid-turn: revealed but disabled.
  disabled: forkable({ onFork: () => {}, alwaysReveal: true, disabled: true }),
  // Custom label, injected by the host (no i18n library inside the kit).
  labelled: forkable({ onFork: () => {}, alwaysReveal: true, labels: { forkFromHere: "从此处重来" } }),
  // No Router anywhere in this entry: rendering must not need one.
  toggleBoth: renderToStaticMarkup(createElement(VersionToggle, {
    originalTurnId: "a1", replacementTurnId: "a2", active: "original", onChange: () => {},
  })),
  toggleNew: renderToStaticMarkup(createElement(VersionToggle, {
    originalTurnId: "a1", replacementTurnId: "a2", active: "replacement", onChange: () => {},
  })),
  togglePending: renderToStaticMarkup(createElement(VersionToggle, {
    originalTurnId: "a1", replacementTurnId: null, active: "replacement", onChange: () => {},
  })),
};

console.log(JSON.stringify(html));
`;

test("3.1/3.2 both components render without a Router and reveal only when allowed", { skip }, () => {
  const dir = mkdtempSync(path.join(tmpdir(), "chat-kit-fork-"));
  try {
    const entry = path.join(pkgDir, "test", `.fork-entry-${process.pid}.tsx`);
    const out = path.join(dir, "fork.cjs");
    writeFileSync(entry, ENTRY);
    try {
      execFileSync(esbuildBin, [entry, "--bundle", "--platform=node", "--format=cjs", "--jsx=automatic", "--log-level=error", ...reactAlias, `--outfile=${out}`], {
        cwd: pkgDir,
        stdio: "pipe",
        env: { ...process.env, NODE_PATH: resolvePath },
      });
    } finally {
      rmSync(entry, { force: true });
    }
    const html = JSON.parse(execFileSync(process.execPath, [out], { encoding: "utf8" }));

    // The turn body always renders through the wrapper.
    for (const key of ["noHandler", "idle", "always", "disabled"]) {
      assert.match(html[key], /the user&#x27;s message|the user's message/, `${key} must render its children`);
      assert.match(html[key], /data-testid="turn-forkable"/);
      assert.match(html[key], /data-turn-id="t3"/);
    }

    // No handler → no control at all (never a dead button).
    assert.doesNotMatch(html.noHandler, /data-testid="turn-fork"/);
    assert.match(html.noHandler, /data-fork-revealed="false"/);
    assert.match(html.noHandler, /data-fork-enabled="false"/);

    // Un-hovered first paint: still hidden.
    assert.doesNotMatch(html.idle, /data-testid="turn-fork"/);
    assert.match(html.idle, /data-fork-revealed="false"/);

    // Always-reveal (touch hosts): the entry is in the DOM, named, enabled.
    assert.match(html.always, /data-testid="turn-fork"/);
    assert.match(html.always, /data-fork-revealed="true"/);
    assert.match(html.always, /data-fork-enabled="true"/);
    assert.match(html.always, /aria-label="Start over from here"/);
    assert.doesNotMatch(html.always, /disabled=""/);

    // Disabled: visible, disabled, and the wrapper is not focusable.
    assert.match(html.disabled, /data-fork-enabled="false"/);
    assert.match(html.disabled, /disabled=""/);
    assert.match(html.disabled, /tabindex="-1"/);

    // Host-supplied label (i18n stays host-side).
    assert.match(html.labelled, /从此处重来/);

    // VersionToggle: hidden until a replacement exists.
    assert.equal(html.togglePending, "");
    assert.doesNotMatch(html.togglePending, /turn-version-toggle/);

    // Both replies → the switch, with the active side pressed.
    assert.match(html.toggleBoth, /data-testid="turn-version-toggle"/);
    assert.match(html.toggleBoth, /data-testid="turn-version-original"[^>]*aria-pressed="true"/);
    assert.match(html.toggleBoth, /data-testid="turn-version-replacement"[^>]*aria-pressed="false"/);
    assert.match(html.toggleBoth, /data-active="original"/);

    // Switching the controlled prop flips the pressed side (no internal state).
    assert.match(html.toggleNew, /data-testid="turn-version-replacement"[^>]*aria-pressed="true"/);
    assert.match(html.toggleNew, /data-testid="turn-version-original"[^>]*aria-pressed="false"/);
    assert.match(html.toggleNew, /data-active="replacement"/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
