// Regression tests for session-view state: a foreign session_changed must not
// adopt another viewer's session, and a rejected switch must roll back even
// when the displaced transcript has a live streaming tail.
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, "..");
const installRoot = path.dirname(realpathSync(path.join(root, "node_modules")));
const esbuildBin = [
  path.join(installRoot, "web/node_modules/.bin/esbuild"),
  path.join(installRoot, "node_modules/.bin/esbuild"),
].find(existsSync);
const dir = mkdtempSync(path.join(tmpdir(), "session-state-"));
const entry = path.join(dir, "entry.ts");
const out = path.join(dir, "store.mjs");

writeFileSync(
  entry,
  `export { useChatStore, setChatErrorSink } from ${JSON.stringify(path.join(root, "packages/core/src/store/chat-store.ts"))};\n`,
);
execFileSync(esbuildBin, [entry, "--bundle", "--platform=node", "--format=esm", "--log-level=error", `--outfile=${out}`], {
  cwd: root,
  stdio: "pipe",
});

const { useChatStore, setChatErrorSink } = await import(pathToFileURL(out).href);

test("foreign session_changed leaves another viewer's currentSessionId alone", () => {
  const store = useChatStore;
  // Viewer A watches session "a"; B's switch broadcasts session_changed for "b".
  store.setState({ currentSessionId: "a", pendingSession: null, pendingNewSession: false });
  store.getState().apply({ type: "session_changed", id: "b", sessionId: "b" });
  assert.equal(store.getState().currentSessionId, "a");

  // Viewer B is the initiator: its own broadcast still resolves the switch.
  store.setState({ currentSessionId: "b", pendingSession: "b", pendingNewSession: false });
  store.getState().apply({ type: "session_changed", id: "b", sessionId: "b" });
  assert.equal(store.getState().currentSessionId, "b");
});

test("rejected switch restores the displaced session even with a streaming tail", () => {
  const errors = [];
  setChatErrorSink((message) => errors.push(message));
  const store = useChatStore;
  const backupTurns = [{ role: "assistant", streaming: false, blocks: [] }];
  store.setState({
    currentSessionId: "unknown-session",
    pendingSession: "unknown-session",
    pendingNewSession: false,
    sessionSwitchBackup: { id: "original", turns: backupTurns },
    turns: [{ role: "assistant", streaming: true, blocks: [] }],
  });
  store.getState().apply({ type: "error", message: "no such session" });
  assert.equal(store.getState().currentSessionId, "original");
  assert.equal(store.getState().pendingSession, null);
  assert.equal(store.getState().sessionSwitchBackup, null);
  assert.deepEqual(store.getState().turns, backupTurns);
  assert.deepEqual(errors, ["no such session"]);
});

test.after(() => rmSync(dir, { recursive: true, force: true }));
