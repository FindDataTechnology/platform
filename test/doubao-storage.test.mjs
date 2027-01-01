import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { collectActiveAcpSessionIds, pruneDoubaoAcpLocalStorage } from "../facet/cli/doubao-storage.mjs";

const KEEP_UUID = "11111111-1111-4111-8111-111111111111";
const KEEP_CONV = "38462375852057090";
const STALE_UUID = "22222222-2222-4222-8222-222222222222";

function makeFixture() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "doubao-storage-test-"));
  const login = path.join(root, "login");
  const account = path.join(login, "account-1");
  const store = path.join(root, "sprint-store");
  const wt = path.join(store, "sprint-1", "workbenches", "pkt-001");
  fs.mkdirSync(account, { recursive: true });
  fs.mkdirSync(wt, { recursive: true });
  fs.writeFileSync(path.join(wt, ".facet-acp-sessions.json"), JSON.stringify({ main: KEEP_UUID }));
  const doc = {
    version: 1,
    values: {
      [`acp:session:${KEEP_UUID}`]: JSON.stringify({ id: KEEP_UUID, cwd: wt, conversationId: KEEP_CONV }),
      [`acp:choices:${KEEP_UUID}`]: JSON.stringify({ mode: "bypass_permissions" }),
      [`acp:conversation:${KEEP_CONV}`]: "kept-conversation",
      [`acp:session:${STALE_UUID}`]: JSON.stringify({ id: STALE_UUID, cwd: "/tmp/old", conversationId: "999" }),
      [`acp:choices:${STALE_UUID}`]: JSON.stringify({ mode: "default" }),
      "acp:conversation:999": "stale-conversation",
      "acp:failed:33333333-3333-4333-8333-333333333333": JSON.stringify({ error: "old" }),
      "js-runtime": { keep: true },
      "cli:latest-conv:123": "keep",
    },
  };
  const file = path.join(account, "db_storage.json");
  fs.writeFileSync(file, JSON.stringify(doc));
  return { root, login, file, store, wt, env: { ...process.env, FACET_DOUBAO_CLI_LOGIN_DIR: login, FACET_SPRINT_DIR: store } };
}

test("collectActiveAcpSessionIds reads live worktree session maps", () => {
  const fx = makeFixture();
  try {
    const ids = collectActiveAcpSessionIds({ sprintRoot: fx.store, env: fx.env });
    assert.deepEqual([...ids], [KEEP_UUID]);
  } finally {
    fs.rmSync(fx.root, { recursive: true, force: true });
  }
});

test("pruneDoubaoAcpLocalStorage prunes stale acp keys and preserves active sessions", () => {
  const fx = makeFixture();
  try {
    const res = pruneDoubaoAcpLocalStorage({ env: fx.env, sprintRoot: fx.store, minBytes: 1 });
    assert.equal(res.ok, true);
    assert.equal(res.pruned, 1);
    assert.equal(res.removedKeys, 4);
    assert.ok(res.savedBytes > 0);
    const after = JSON.parse(fs.readFileSync(fx.file, "utf8"));
    assert.equal(after.version, 1);
    const v = after.values;
    assert.ok(v[`acp:session:${KEEP_UUID}`], "active session kept");
    assert.ok(v[`acp:choices:${KEEP_UUID}`], "active choices kept");
    assert.equal(v[`acp:conversation:${KEEP_CONV}`], "kept-conversation");
    assert.equal(v[`acp:session:${STALE_UUID}`], undefined);
    assert.equal(v[`acp:choices:${STALE_UUID}`], undefined);
    assert.equal(v["acp:conversation:999"], undefined);
    assert.equal(v["acp:failed:33333333-3333-4333-8333-333333333333"], undefined);
    assert.deepEqual(v["js-runtime"], { keep: true });
    assert.equal(v["cli:latest-conv:123"], "keep");
    assert.ok(fs.existsSync(`${fx.file}.prune-bak`), "backup written");
  } finally {
    fs.rmSync(fx.root, { recursive: true, force: true });
  }
});

test("pruneDoubaoAcpLocalStorage skips below threshold and when disabled", () => {
  const fx = makeFixture();
  try {
    const below = pruneDoubaoAcpLocalStorage({ env: fx.env, sprintRoot: fx.store, minBytes: 1024 * 1024 });
    assert.equal(below.pruned, 0);
    assert.equal(below.files[0].skipped, "below_threshold");
    const disabled = pruneDoubaoAcpLocalStorage({ env: { ...fx.env, FACET_DOUBAO_STORAGE_PRUNE: "0" }, minBytes: 1 });
    assert.equal(disabled.skipped, "disabled");
    const after = JSON.parse(fs.readFileSync(fx.file, "utf8"));
    assert.ok(after.values[`acp:session:${STALE_UUID}`], "file untouched");
  } finally {
    fs.rmSync(fx.root, { recursive: true, force: true });
  }
});