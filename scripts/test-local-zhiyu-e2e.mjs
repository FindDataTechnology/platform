// Local single-process Zhiyu loop, end to end (add-zhiyu-local-install):
//   boot real server.js (no gateway process) → create topic → capture → chunk
//   (mock ASR) → finish → AI minutes (mock LLM) → send to topic → read messages
//
// This is the path a user gets when they install the product on their own
// computer and configure ZHIYU_DATABASE_URL + a voice/minutes lane. It proves
// `/api/voice/*` and `/api/zhiyu/*` are wired in ONE process — no gateway port,
// no machine credential hop.
//
//   ZHIYU_TEST_PG_URL=postgresql://zhiyu@127.0.0.1:5432/zhiyu_test \
//     node scripts/test-local-zhiyu-e2e.mjs
//
// Without ZHIYU_TEST_PG_URL it skips (exit 0) so a PG-less CI never goes red on
// an environment fact.

import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import express from "express";
import pg from "pg";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const PG_URL = process.env.ZHIYU_TEST_PG_URL || process.env.ZHIYU_DATABASE_URL || "";
if (!PG_URL) {
  console.log("[local-zhiyu-e2e] SKIP — set ZHIYU_TEST_PG_URL to a writable PostgreSQL database");
  process.exit(0);
}

const SCHEMA = `zy_local_e2e_${process.pid}`;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function freePort() {
  return new Promise((resolve, reject) => {
    const s = net.createServer();
    s.on("error", reject);
    s.listen(0, "127.0.0.1", () => {
      const { port } = s.address();
      s.close(() => resolve(port));
    });
  });
}

async function dropSchema() {
  const client = new pg.Client({ connectionString: PG_URL });
  await client.connect();
  try {
    await client.query(`DROP SCHEMA IF EXISTS "${SCHEMA}" CASCADE`);
  } finally {
    await client.end();
  }
}

async function waitFor(url, tries = 90) {
  for (let i = 0; i < tries; i += 1) {
    try {
      const r = await fetch(url);
      if (r.ok) return true;
    } catch {
      /* not up yet */
    }
    await sleep(500);
  }
  return false;
}

async function callJson(base, method, p, body) {
  const r = await fetch(`${base}${p}`, {
    method,
    headers: body === undefined ? undefined : { "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const data = await r.json().catch(() => null);
  return { status: r.status, body: data };
}

async function main() {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "local-zhiyu-e2e-"));
  fs.mkdirSync(path.join(tmp, "data"), { recursive: true });
  const mockPort = await freePort();
  const port = await freePort();
  const base = `http://127.0.0.1:${port}`;

  // One OpenAI-compatible stub serves both audio/transcriptions and chat.
  const upstreamCalls = { asr: 0, llm: 0 };
  const mock = express();
  mock.use(express.json({ limit: "2mb" }));
  mock.post("/v1/audio/transcriptions", (_req, res) => {
    upstreamCalls.asr += 1;
    res.json({ text: "我们今天确认付款周期改为三十天，下周五前法务复核合同第三条。" });
  });
  mock.post("/v1/chat/completions", (_req, res) => {
    upstreamCalls.llm += 1;
    res.json({
      choices: [
        {
          message: {
            content: JSON.stringify({
              title: "合同付款周期评审",
              overview: "团队确认付款周期改为三十天，法务周五前复核合同第三条。",
              keyPoints: ["付款周期由六十天改为三十天", "法务周五前复核合同第三条"],
              decisions: ["付款周期按三十天执行"],
              actionItems: [{ task: "复核合同第三条", owner: "法务", due: "周五" }],
              followUps: ["违约金比例是否需要同步调整"],
            }),
          },
        },
      ],
    });
  });
  const mockServer = await new Promise((resolve) => {
    const s = mock.listen(mockPort, "127.0.0.1", () => resolve(s));
  });

  await dropSchema();

  const childEnv = { ...process.env };
  for (const k of Object.keys(childEnv)) {
    if (/^(ZHIYU_PG_|ZHIYU_TEST_PG|VOICE_|GATEWAY_|CELL_|CLOUD_MODE|NODE_TEST_CONTEXT)/.test(k)) delete childEnv[k];
  }
  // This spec exercises the zhiyu PG schema only; the platform store stays on
  // the temporary SQLite fixture so a PG-only zhiyu run does not require a
  // second platform database.
  for (const k of [
    "PLATFORM_PG_URI", "PLATFORM_PG_URL", "PG_URL", "DAAS_DATABASE_URL",
    "PG_DATABASE_URL", "FD_OPEN_DATA_MCP_DATABASE_URL",
  ]) delete childEnv[k];
  Object.assign(childEnv, {
    PORT: String(port),
    HOST: "127.0.0.1",
    AUTH_MODE: "none",
    PLATFORM_ALLOW_SQLITE_TESTS: "1",
    PLATFORM_DATA_DIR: path.join(tmp, "data"),
    DSH_HOME: path.join(tmp, "dsh"),
    MCP_CONFIG_PATH: path.join(tmp, "data", "mcp.json"),
    LLM_API_KEY: "",
    VOICE_API_KEY: "test-voice-key",
    VOICE_API_BASE: `http://127.0.0.1:${mockPort}`,
    VOICE_MINUTES_BASE_URL: `http://127.0.0.1:${mockPort}/v1`,
    VOICE_MINUTES_MODEL: "mock-minutes-model",
    VOICE_MINUTES_API_KEY: "sk-mock-minutes",
    ZHIYU_DATABASE_URL: PG_URL,
    ZHIYU_PG_SCHEMA: SCHEMA,
    ZHIYU_LOCAL_ROUTES: "1",
  });

  let log = "";
  const child = spawn(process.execPath, ["server.js"], {
    cwd: ROOT,
    env: childEnv,
    stdio: ["ignore", "pipe", "pipe"],
  });
  child.stdout.on("data", (c) => {
    log += String(c);
  });
  child.stderr.on("data", (c) => {
    log += String(c);
  });

  let failed = null;
  try {
    assert.ok(await waitFor(`${base}/api/health`), `server did not become healthy:\n${log.slice(-2000)}`);
    assert.match(log, /\[zhiyu-local\] in-process zhiyu kernel enabled/, "server log must show the local kernel mount");

    const empty = await callJson(base, "GET", "/api/zhiyu/topics");
    assert.equal(empty.status, 200, JSON.stringify(empty.body));
    assert.deepEqual(empty.body.topics, []);

    const created = await callJson(base, "POST", "/api/zhiyu/topics", { title: "本地录音纪要闭环" });
    assert.equal(created.status, 200, JSON.stringify(created.body));
    const topicId = created.body.topic?.id;
    assert.match(topicId, /^zy_[0-9a-f]+$/);
    assert.equal(created.body.topic.ownerEmail, "owner@local");

    const capRes = await callJson(base, "POST", "/api/voice/captures", {
      title: "本地合同评审",
      speakerMode: "session",
    });
    assert.equal(capRes.status, 201, JSON.stringify(capRes.body));
    const captureId = capRes.body.capture.id;

    const chunk = new FormData();
    chunk.append("seq", "0");
    chunk.append("start_ms", "0");
    chunk.append("duration_ms", "3000");
    // RIFF is accepted by the container gate (same shape the capture e2e uses).
    chunk.append("file", new Blob([Buffer.concat([Buffer.from("RIFF"), Buffer.alloc(2048, 3)])], { type: "audio/mp4" }), "slice-0.m4a");
    const upRes = await fetch(`${base}/api/voice/captures/${captureId}/chunks`, { method: "POST", body: chunk });
    const up = await upRes.json();
    assert.equal(upRes.status, 200, JSON.stringify(up));
    assert.equal(up.chunk?.status, "done", JSON.stringify(up));
    assert.match(up.chunk?.text || "", /付款周期改为三十天/);
    assert.equal(upstreamCalls.asr, 1, "the chunk hit the mock ASR upstream");

    const fin = await callJson(base, "POST", `/api/voice/captures/${captureId}/finish`, {});
    assert.equal(fin.status, 200, JSON.stringify(fin.body));

    const minutes = await callJson(base, "POST", `/api/voice/captures/${captureId}/minutes`, { language: "zh-CN" });
    assert.equal(minutes.status, 200, JSON.stringify(minutes.body));
    assert.equal(minutes.body.minutes.title, "合同付款周期评审");
    assert.equal(minutes.body.minutes.model, "mock-minutes-model");
    assert.match(minutes.body.minutes.markdown, /## 待办/);
    assert.match(minutes.body.minutes.markdown, /复核合同第三条/);
    assert.equal(upstreamCalls.llm, 1, "minutes hit the mock LLM upstream");

    const editedMarkdown = `${minutes.body.minutes.markdown}\n\n（人工补充：下周二再复核一次）`;
    const sent = await callJson(base, "POST", `/api/voice/captures/${captureId}/zhiyu-room`, {
      confirm: true,
      roomId: topicId,
      minutesMarkdown: editedMarkdown,
    });
    assert.equal(sent.status, 200, JSON.stringify(sent.body));
    assert.equal(sent.body.ok, true);
    assert.equal(sent.body.minutesSent, true);
    assert.ok(sent.body.messages >= 1, "transcript messages delivered");
    assert.ok(sent.body.delivered.length >= 1, "delivered rows returned");

    const body = await callJson(base, "GET", `/api/zhiyu/rooms/${topicId}/messages?limit=100`);
    assert.equal(body.status, 200, JSON.stringify(body));
    const rows = body.body?.messages ?? [];
    const allText = rows.map((m) => String(m.content ?? "")).join("\n");
    assert.match(allText, /付款周期改为三十天/, "transcript landed in the topic");
    assert.match(allText, /人工补充：下周二再复核一次/, "edited AI minutes landed in the topic");
    assert.ok(
      rows.some((m) => m.meta?.source === "capture_minutes" || m.meta?.event === "recording_minutes"),
      "minutes row is tagged recording_minutes",
    );

    const again = await callJson(base, "POST", `/api/voice/captures/${captureId}/zhiyu-room`, {
      confirm: true,
      roomId: topicId,
      minutesMarkdown: editedMarkdown,
    });
    assert.equal(again.status, 200, JSON.stringify(again.body));
    assert.equal(again.body.alreadyInRoom, true, "second delivery is idempotent");

    console.log(
      `LOCAL_ZHIYU_E2E_OK topic=${topicId} capture=${captureId} rows=${rows.length} asr=${upstreamCalls.asr} llm=${upstreamCalls.llm}`,
    );
  } catch (err) {
    failed = err;
    console.error("[local-zhiyu-e2e] FAILED:", err?.stack || err);
    console.error("---- server log tail ----\n" + log.slice(-4000));
  } finally {
    child.kill("SIGTERM");
    await new Promise((r) => {
      child.once("exit", r);
      setTimeout(r, 3000);
    });
    await new Promise((r) => mockServer.close(r));
    await dropSchema().catch((e) => console.warn("[local-zhiyu-e2e] schema cleanup skipped:", e?.message));
    fs.rmSync(tmp, { recursive: true, force: true });
  }
  process.exit(failed ? 1 : 0);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});