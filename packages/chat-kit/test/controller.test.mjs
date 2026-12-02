// §1.1 injection proof: kit presentation renders from an INJECTED
// ConversationController, with no module singleton store in sight.
//
// Two controllers with different snapshots are rendered in the same process.
// If the component read a store, both renders would agree; they must not.
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const pkgDir = path.resolve(here, "..");
const esbuildBin = [
  path.join(pkgDir, "node_modules", ".bin", "esbuild"),
  path.join(pkgDir, "../../web/node_modules/.bin/esbuild"),
].find(existsSync);
const skip = esbuildBin ? false : "esbuild missing — run `npm --prefix web ci` (chat-kit has no own install)";
// react/react-dom live only in web/node_modules; they are not ancestors of this
// package, so ask esbuild and the render process to look there explicitly.
const webNodeModules = path.join(pkgDir, "../../web/node_modules");

const ENTRY = `
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { Composer } from "../src/index";

function make(streaming, status) {
  const calls = [];
  const snapshot = { turns: [], streaming, status };
  return {
    calls,
    controller: {
      getSnapshot: () => snapshot,
      subscribe: () => () => {},
      send: (text) => calls.push("send:" + text),
      stop: () => calls.push("stop"),
      retry: () => calls.push("retry"),
    },
  };
}

const idle = make(false, "connected");
const busy = make(true, "connected");
const html = (c, value) =>
  renderToStaticMarkup(createElement(Composer, { controller: c, value, onChange: () => {} }));

console.log(JSON.stringify({ idle: html(idle.controller, "hello"), busy: html(busy.controller, "hello") }));
`;

test("Composer renders each injected controller's snapshot (no store)", { skip }, () => {
  const dir = mkdtempSync(path.join(tmpdir(), "chat-kit-render-"));
  try {
    const entry = path.join(pkgDir, "test", `.render-entry-${process.pid}.tsx`);
    const out = path.join(dir, "render.cjs");
    writeFileSync(entry, ENTRY);
    try {
      execFileSync(esbuildBin, [entry, "--bundle", "--platform=node", "--format=cjs", "--jsx=automatic", "--log-level=error", `--outfile=${out}`], {
        cwd: pkgDir,
        env: { ...process.env, NODE_PATH: webNodeModules },
        stdio: "pipe",
      });
    } finally {
      rmSync(entry, { force: true });
    }
    const { idle, busy } = JSON.parse(
      execFileSync(process.execPath, [out], { encoding: "utf8", env: { ...process.env, NODE_PATH: webNodeModules } }),
    );

    // Idle: the controller is not streaming → send affordance.
    assert.match(idle, /data-stop="false"/);
    assert.match(idle, /aria-label="send"/);
    assert.match(idle, /↑/);
    // Streaming: same component, different injected snapshot → stop affordance.
    assert.match(busy, /data-stop="true"/);
    assert.match(busy, /aria-label="stop"/);
    assert.match(busy, /■/);
    // The two renders differ only because the controller was injected.
    assert.notEqual(idle, busy);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("the driven component imports no host store", () => {
  for (const file of ["src/Composer.tsx", "src/controller.ts"]) {
    const body = readFileSync(path.join(pkgDir, file), "utf8");
    assert.doesNotMatch(body, /useChatStore|@platform\/core|zustand/, `${file} must not reach for a host store`);
  }
});
