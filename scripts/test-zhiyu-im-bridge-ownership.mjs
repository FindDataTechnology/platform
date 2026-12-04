// Regression: a cell credential may only touch its own tenant's zhiyu rooms
// (fix-cross-tenant-machine-credential-exposure task 2.1/2.2).
//
// Run: node --test scripts/test-zhiyu-im-bridge-ownership.mjs
//
// Before the fix `actorFor` trusted the client's `x-actor-email` and the room
// path alone, so any valid cell token read any room (verified live on prod).

import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import express from "express";

const { registerZhiyuImBridge } = await import("../gateway/zhiyu/im-bridge.js");
const { cellCredential } = await import("../gateway/cell-credential.js");

const MASTER = "test-master-secret";
const CELL_A = "aaaaaaaaaaaaaaaa";
const CELL_B = "bbbbbbbbbbbbbbbb";
const A_TOKEN = cellCredential(MASTER, CELL_A);
const B_TOKEN = cellCredential(MASTER, CELL_B);
const owners = new Map([[CELL_A, "alice@example.com"], [CELL_B, "bob@example.com"]]);

const rooms = new Map([
  ["room-a", { id: "room-a", ownerEmail: "alice@example.com", status: "active" }],
  ["room-b", { id: "room-b", ownerEmail: "bob@example.com", status: "active" }],
]);
const store = {
  roomGet: (id) => rooms.get(id) ?? null,
  membersOf: () => [],
  messagesAfter: () => [],
  memberEnsure: () => ({ id: "m1", state: "active" }),
  memberById: () => ({ id: "m1" }),
  messageAppend: () => ({ row: { seq: 1 } }),
};

let server;
let base;
before(() => {
  const app = express();
  registerZhiyuImBridge(app, {
    store,
    humanMessageHook: async () => {},
    secret: MASTER,
    cellOwnerOf: (cellId) => owners.get(cellId) ?? null,
  });
  server = app.listen(0);
  base = `http://127.0.0.1:${server.address().port}`;
});
after(() => server?.close());

const headers = (token, email) => ({
  "content-type": "application/json",
  "x-cloud-gateway-secret": token,
  "x-actor-email": email ?? "",
});

test("cell A reads its own room", async () => {
  const res = await fetch(`${base}/api/zhiyu/im-bridge/rooms/room-a/events`, {
    headers: headers(A_TOKEN, "alice@example.com"),
  });
  assert.equal(res.status, 200);
});

test("cell A cannot read cell B's room, even claiming B's actor email", async () => {
  const res = await fetch(`${base}/api/zhiyu/im-bridge/rooms/room-b/events`, {
    headers: headers(A_TOKEN, "bob@example.com"),
  });
  assert.equal(res.status, 403);
});

test("cell A cannot write into cell B's room", async () => {
  const res = await fetch(`${base}/api/zhiyu/im-bridge/rooms/room-b/messages`, {
    method: "POST",
    headers: headers(A_TOKEN, "bob@example.com"),
    body: JSON.stringify({ content: "hello", chatKey: "k" }),
  });
  assert.equal(res.status, 403);
});

test("a credential naming a cell with no owner is refused", async () => {
  const orphan = cellCredential(MASTER, "cccccccccccccccc");
  const res = await fetch(`${base}/api/zhiyu/im-bridge/rooms/room-a/events`, {
    headers: headers(orphan, "alice@example.com"),
  });
  assert.equal(res.status, 401);
});
