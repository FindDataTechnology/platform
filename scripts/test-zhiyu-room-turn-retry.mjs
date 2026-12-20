// fix-zhiyu-room-turn-tool-retry: the cold-start retry must only replay a
// turn whose request never reached the agent. A tool-only turn streams no
// text, so `sawOutput` cannot prove nothing ran; a timeout/5xx after dispatch
// may already have sent mail / placed an order / charged. Replaying it
// duplicates those side effects.
//
// Run: node --test scripts/test-zhiyu-room-turn-retry.mjs

import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { registerZhiyuRoutes } from "../gateway/zhiyu/index.js";

// Keep the retry loop fast; the code reads these per turn.
process.env.ZHIYU_TURN_COLD_RETRIES = "1";
process.env.ZHIYU_TURN_COLD_BACKOFF_MS = "1";

async function boot(callAgent) {
  const express = (await import("express")).default;
  const app = express();
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "zhiyu-retry-"));
  const zhiyu = registerZhiyuRoutes(app, {
    dataRoot: tmp,
    resolveUser: (req) => (req.headers["x-user"] ? { email: req.headers["x-user"], groups: [] } : null),
    rejectUnauthenticated: (_req, res) => res.status(401).json({ error: "auth" }),
    env: {},
    callAgent,
    ssePollMs: 60,
    startTimers: false,
  });
  const srv = await new Promise((resolve) => {
    const s = app.listen(0, () => resolve(s));
  });
  const base = `http://127.0.0.1:${srv.address().port}`;
  const cli = (email) => ({
    post: async (p, body) => {
      const r = await fetch(`${base}${p}`, {
        method: "POST",
        headers: { "x-user": email, "Content-Type": "application/json" },
        body: JSON.stringify(body ?? {}),
      });
      return { status: r.status, body: await r.json().catch(() => null) };
    },
  });
  const room = await cli("owner@x").post("/api/zhiyu/rooms", { title: "重试" });
  const roomId = room.body.room.id;
  zhiyu.store.memberAdd({ roomId, kind: "agent", ref: "seat", display: "Seat" });
  return { cli: cli("owner@x"), zhiyu, roomId, close: () => srv.close() };
}

async function waitFor(fn, { tries = 80, ms = 50 } = {}) {
  for (let i = 0; i < tries; i++) {
    const v = fn();
    if (v) return v;
    await new Promise((r) => setTimeout(r, ms));
  }
  throw new Error("waitFor timed out");
}

test("a dispatched turn that times out after running a write tool is not replayed", async () => {
  const calls = [];
  const { cli, zhiyu, roomId, close } = await boot(async (member) => {
    calls.push(member.ref);
    // The write tool runs, then the turn dies with no text delta.
    const err = new Error("A2A call timeout after 120000ms — no complete response from agent");
    err.code = "a2a_timeout";
    throw err;
  });
  try {
    await cli.post(`/api/zhiyu/rooms/${roomId}/messages`, { content: "@Seat 发一封邮件" });
    await waitFor(() => zhiyu.store.messagesAfter(roomId, 0, {}).some((m) => m.meta?.event === "agent_failed"));
    assert.equal(calls.length, 1, "the turn must run exactly once (no whole-turn replay)");
  } finally {
    close();
  }
});

test("negative: a pre-dispatch connection refusal is still retried and can recover", async () => {
  let calls = 0;
  const { cli, zhiyu, roomId, close } = await boot(async () => {
    calls += 1;
    if (calls === 1) {
      const err = new Error("fetch failed");
      err.cause = { code: "ECONNREFUSED" };
      throw err;
    }
    return { text: "冷启动后答上了" };
  });
  try {
    await cli.post(`/api/zhiyu/rooms/${roomId}/messages`, { content: "@Seat 在吗" });
    await waitFor(() => zhiyu.store.messagesAfter(roomId, 0, {}).some((m) => m.kind === "agent"));
    assert.equal(calls, 2, "a refused connection (request never dispatched) is retried once");
    assert.ok(
      zhiyu.store.messagesAfter(roomId, 0, {}).some((m) => m.kind === "agent" && m.content === "冷启动后答上了"),
    );
  } finally {
    close();
  }
});
