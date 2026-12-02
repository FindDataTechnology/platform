// §1.1 injection proof for the turn component: AssistantTurn renders from an
// INJECTED ConversationController (its turns + status), with no module store.
//
// Three controllers with different snapshots render in one process. If the
// component read a store, every render would agree; they must not.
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
// package, so ask esbuild to look there explicitly (same mechanism as controller.test).
const webNodeModules = path.join(pkgDir, "../../web/node_modules");

const ENTRY = `
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { AssistantTurn } from "../src/index";

function make(turn, status) {
  const snapshot = { turns: [turn], streaming: !!turn.streaming, status };
  return {
    getSnapshot: () => snapshot,
    subscribe: () => () => {},
    send() {}, stop() {}, retry() {},
  };
}

const done = make({ blocks: [{ kind: "text", text: "Finished answer" }], streaming: false }, "connected");
const stale = make({ blocks: [], streaming: true, connectionLost: true }, "disconnected");
const lagging = make({ blocks: [], streaming: true, connectionLost: true }, "connected");
const html = (c) => renderToStaticMarkup(createElement(AssistantTurn, { controller: c, assistantName: "Assistant" }));

console.log(JSON.stringify({ done: html(done), stale: html(stale), lagging: html(lagging) }));
`;

test("AssistantTurn renders each injected controller's turns + status (no store)", { skip }, () => {
  const dir = mkdtempSync(path.join(tmpdir(), "chat-kit-turn-"));
  try {
    const entry = path.join(pkgDir, "test", `.turn-entry-${process.pid}.tsx`);
    const out = path.join(dir, "turn.cjs");
    writeFileSync(entry, ENTRY);
    try {
      execFileSync(esbuildBin, [entry, "--bundle", "--platform=node", "--format=cjs", "--jsx=automatic", "--log-level=error", `--outfile=${out}`], {
        cwd: pkgDir,
        stdio: "pipe",
        env: { ...process.env, NODE_PATH: webNodeModules },
      });
    } finally {
      rmSync(entry, { force: true });
    }
    const { done, stale, lagging } = JSON.parse(execFileSync(process.execPath, [out], { encoding: "utf8" }));

    // Finished turn: text from this controller's turn, no transient markers.
    assert.match(done, /data-streaming="false"/);
    assert.match(done, /data-status="connected"/);
    assert.match(done, /Finished answer/);
    assert.doesNotMatch(done, /Thinking/);
    assert.doesNotMatch(done, /Connection lost/);

    // Streaming turn with an empty block list: placeholder + lost wording,
    // both derived from the injected snapshot (turn.streaming + status).
    assert.match(stale, /data-streaming="true"/);
    assert.match(stale, /data-status="disconnected"/);
    assert.match(stale, /fd-turn-thinking/);
    assert.match(stale, /Connection lost/);
    assert.doesNotMatch(stale, /Finished answer/);

    // Same turn state, different injected status → different wording.
    assert.match(lagging, /data-status="connected"/);
    assert.match(lagging, /may lag/);
    assert.doesNotMatch(lagging, /Connection lost/);

    // Three renders differ only because the controller was injected.
    assert.notEqual(done, stale);
    assert.notEqual(stale, lagging);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("the turn component imports no host store", () => {
  for (const file of ["src/AssistantTurn.tsx", "src/controller.ts"]) {
    const body = readFileSync(path.join(pkgDir, file), "utf8");
    assert.doesNotMatch(body, /useChatStore|@platform\/core|zustand/, `${file} must not reach for a host store`);
  }
});
