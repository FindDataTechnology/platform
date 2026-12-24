// CLI tests — zhiyu-comm-deliver (add-zhiyu-agent-comm-adapter 1.2).
// Run: node --test scripts/test-zhiyu-comm-deliver.mjs
//
// Temp sqlite ledger + local HTTP stub + the real CLI subprocess:
//   A4 a message carrying zhiyu_room:zyroom_1 is POSTed to the stub, CLI exit 0
//   A4 a message without a room ref exits 1 and never calls the stub
//   A5 unknown id / HTTP 500 → structured JSON, exit 1, no uncaught crash
//      missing message-id → exit 2

import test, { before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { execFile } from "node:child_process";
import { fileURLToPath } from "node:url";

import { createEnvelope } from "../lib/agent-message.js";
import { openAgentMessageDb, createAgentMessageStore, resetAgentMessageDbCache } from "../lib/agent-message-store.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const CLI = path.join(ROOT, "scripts", "zhiyu-comm-deliver.mjs");
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), "zy-comm-deliver-"));

const requests = [];
let respondWith = { status: 200, body: { ok: true, seq: 3, duplicate: false } };
let stub;
let stubUrl;

before(async () => {
  stub = http.createServer((req, res) => {
    let raw = "";
    req.on("data", (c) => (raw += c));
    req.on("end", () => {
      let body = null;
      try {
        body = raw ? JSON.parse(raw) : null;
      } catch {
        body = raw;
      }
      requests.push({ method: req.method, url: req.url, headers: req.headers, body });
      res.writeHead(respondWith.status, { "content-type": "application/json" });
      res.end(JSON.stringify(respondWith.body));
    });
  });
  await new Promise((resolve) => stub.listen(0, "127.0.0.1", resolve));
  stubUrl = `http://127.0.0.1:${stub.address().port}`;
});

after(() => {
  stub?.close();
  resetAgentMessageDbCache();
  fs.rmSync(TMP, { recursive: true, force: true });
});

function makeLedger(name) {
  const file = path.join(TMP, name);
  const { db } = openAgentMessageDb({ sqlitePath: file });
  const store = createAgentMessageStore(db);
  store.ensureSchema();
  return { store, file };
}

// Async execFile: the HTTP stub lives in THIS process, so a synchronous spawn
// would block the event loop and deadlock the child's request.
function runCli(args, env = {}) {
  return new Promise((resolve) => {
    execFile(
      process.execPath,
      [CLI, ...args],
      {
        cwd: ROOT,
        encoding: "utf8",
        env: {
          ...process.env,
          CELL_GATEWAY_SECRET: "cell-secret-for-cli-test",
          CELL_USER_EMAIL: "alice@example.com",
          GATEWAY_INTERNAL_URL: stubUrl,
          ...env,
        },
      },
      (err, stdout, stderr) => {
        const code = err ? (typeof err.code === "number" ? err.code : 1) : 0;
        let json = null;
        try {
          json = JSON.parse(String(stdout || "").trim());
        } catch {
          json = null;
        }
        resolve({ code, stdout, stderr, json });
      },
    );
  });
}

test("A4 带房间 ref 的消息：stub 收到 POST，CLI exit 0，stdout JSON ok=true / delivery.roomId", async () => {
  const { store, file } = makeLedger("with-ref.db");
  const envelope = createEnvelope(
    {
      from: "role:tide-worker",
      to: "role:tide-steward",
      form: "request",
      title: "卡点",
      body: "请看",
      refs: ["task:t1", "zhiyu_room:zyroom_1"],
    },
    { now: 1_000_000 },
  );
  store.insert(envelope);
  requests.length = 0;
  respondWith = { status: 200, body: { ok: true, seq: 3, duplicate: false } };

  const run = await runCli([envelope.id, "--store", file]);
  assert.equal(run.code, 0, `stderr=${run.stderr}`);
  assert.ok(run.json, `stdout is not JSON: ${run.stdout}`);
  assert.equal(run.json.ok, true);
  assert.equal(run.json.delivery.roomId, "zyroom_1");
  assert.equal(run.json.delivery.seq, 3);
  assert.equal(run.json.delivery.duplicate, false);

  assert.equal(requests.length, 1);
  const hit = requests[0];
  assert.equal(hit.method, "POST");
  assert.equal(hit.url, "/api/zhiyu/comm/rooms/zyroom_1/messages");
  assert.equal(hit.headers["x-cloud-gateway-secret"], "cell-secret-for-cli-test");
  assert.equal(hit.headers["x-actor-email"], "alice@example.com");
  assert.equal(hit.body.messageId, envelope.id);
  assert.equal(hit.body.from, "role:tide-worker");
  assert.equal(hit.body.content, "卡点\n\n请看");
  assert.deepEqual(hit.body.refs, ["task:t1", "zhiyu_room:zyroom_1"]);
});

test("A4 无房间 ref 的消息：exit 1、error.code=skipped，不发起任何请求", async () => {
  const { store, file } = makeLedger("no-ref.db");
  const envelope = createEnvelope(
    { from: "role:tide-worker", to: "role:tide-steward", form: "request", title: "没房间", refs: ["task:t1"] },
    { now: 2_000_000 },
  );
  store.insert(envelope);
  requests.length = 0;
  const run = await runCli([envelope.id, "--store", file]);
  assert.equal(run.code, 1);
  assert.equal(run.json.ok, false);
  assert.equal(run.json.error.code, "skipped");
  assert.equal(run.json.delivery.skipped, "no_zhiyu_room_ref");
  assert.equal(requests.length, 0, "skipped must not call the gateway");
});

test("A5 不存在的 message id → exit 1 结构化 JSON；缺 id → exit 2；未配置身份 → skipped", async () => {
  const { file } = makeLedger("misc.db");

  const missing = await runCli(["amsg_does_not_exist", "--store", file]);
  assert.equal(missing.code, 1);
  assert.equal(missing.json.ok, false);
  assert.equal(missing.json.error.code, "not_found");

  const usage = await runCli(["--store", file]);
  assert.equal(usage.code, 2);
  assert.equal(usage.json.error.code, "usage");

  // 有 ref 但缺身份 → skipped，不发请求
  const { store, file: f2 } = makeLedger("no-identity.db");
  const envelope = createEnvelope(
    { from: "role:tide-worker", to: "role:tide-steward", form: "request", title: "身份缺", refs: ["zhiyu_room:zyroom_1"] },
    { now: 3_000_000 },
  );
  store.insert(envelope);
  requests.length = 0;
  const noId = await runCli([envelope.id, "--store", f2], { CELL_GATEWAY_SECRET: "", CELL_USER_EMAIL: "" });
  assert.equal(noId.code, 1);
  assert.equal(noId.json.error.code, "skipped");
  assert.equal(noId.json.delivery.skipped, "no_zhiyu_identity");
  assert.equal(requests.length, 0);
});

test("A5 网关 500 → exit 1 结构化 JSON，不伪造成功", async () => {
  const { store, file } = makeLedger("http-500.db");
  const envelope = createEnvelope(
    { from: "role:tide-worker", to: "role:tide-steward", form: "request", title: "500", refs: ["zhiyu_room:zyroom_1"] },
    { now: 4_000_000 },
  );
  store.insert(envelope);
  respondWith = { status: 500, body: { error: "projection failed" } };
  requests.length = 0;
  const run = await runCli([envelope.id, "--store", file]);
  assert.equal(run.code, 1);
  assert.equal(run.json.ok, false);
  assert.equal(run.json.error.code, "delivery_failed");
  assert.equal(run.json.delivery.status, 500);
  assert.equal(run.json.delivery.error, "projection failed");
  assert.equal(requests.length, 1);
  respondWith = { status: 200, body: { ok: true, seq: 3, duplicate: false } };
});