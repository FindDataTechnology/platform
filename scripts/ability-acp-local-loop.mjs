#!/usr/bin/env node
// Local, offline ACP ability loop: real AcpChatSession + real ability store +
// real credential provider + local stub sub2api gateway + fake ACP child.
//
// Verifies (for both `claude-code` and `doubao-acp` harness names):
//   publish 1.0.0 -> session turn 1 injects V1 + contract and receives minted
//   Anthropic env -> publish 1.1.0 (canary) + advance stable -> same session
//   turn 2 refreshes V2 with same mountId -> rollback stable to 1.0.0 ->
//   turn 3 returns to V1. Never touches external network or production creds.

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import http from "node:http";
import { openFacetDatabase } from "../lib/facet-pg-store.js";
import { createAbilityStore } from "../lib/ability-store.js";
import { resolveAbilityRuntime, refreshAbilityRuntime } from "../lib/ability-runtime.js";
import { AcpChatSession } from "../facet/acp-chat.js";
import { createAcpCredentialProvider } from "../facet/acp-credential-provider.js";
import { createGatewayAdmin } from "../fd-payments/src/index.js";

const HARNESSES = ["claude-code", "doubao-acp"];
const ABILITY_ID = "local-loop-ability";
const SILENT_LOG = { warn() {}, log() {}, error() {}, info() {} };

const FAKE_AGENT_SOURCE = String.raw`
import { createInterface } from "node:readline";
import { writeFileSync } from "node:fs";
const capture = process.env.LOOP_ENV_CAPTURE || "";
if (capture) {
  writeFileSync(capture, JSON.stringify({
    ANTHROPIC_BASE_URL: process.env.ANTHROPIC_BASE_URL ?? null,
    ANTHROPIC_AUTH_TOKEN: process.env.ANTHROPIC_AUTH_TOKEN ?? null,
    ANTHROPIC_API_KEY: process.env.ANTHROPIC_API_KEY ?? null,
    ANTHROPIC_MODEL: process.env.ANTHROPIC_MODEL ?? null,
  }) + "\n");
}
const send = (obj) => process.stdout.write(JSON.stringify(obj) + "\n");
const rl = createInterface({ input: process.stdin });
rl.on("line", (line) => {
  let msg;
  try { msg = JSON.parse(line); } catch { return; }
  if (msg.id === undefined) return;
  if (msg.method === "initialize") {
    return send({ jsonrpc: "2.0", id: msg.id, result: { protocolVersion: 1, agentInfo: { name: "local-loop-fake", version: "1.0.0" }, agentCapabilities: {} } });
  }
  if (msg.method === "session/new") {
    return send({ jsonrpc: "2.0", id: msg.id, result: { sessionId: "local-loop-session" } });
  }
  if (msg.method === "session/prompt") {
    const text = (Array.isArray(msg.params?.prompt) ? msg.params.prompt : []).map((b) => b?.text || "").join("\n");
    send({ jsonrpc: "2.0", method: "session/update", params: { sessionId: msg.params?.sessionId, update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "ECHO:" + text } } } });
    return send({ jsonrpc: "2.0", id: msg.id, result: { stopReason: "end_turn", usage: { inputTokens: 10, outputTokens: 5 } } });
  }
  send({ jsonrpc: "2.0", id: msg.id, result: {} });
});
`;

function abilityManifest(version, content) {
  return {
    schema: "ability/1",
    id: ABILITY_ID,
    name: "本地闭环验证能力",
    description: "用于验证 ACP 本地闭环的版本化 ability",
    version,
    contract: {
      usage: "本地闭环回归",
      input: "用户问题",
      output: "包含当前版本技能指引的回复",
      verifiers: [`技能内容包含 LOOP-ABILITY-V${version === "1.0.0" ? "1" : "2"}`],
      boundary: "仅用于本地验证，不对外发布",
    },
    skills: [{ name: "loop-guidance", content }],
    permissions: [],
  };
}

async function startStubGateway() {
  const requests = [];
  const minted = [];
  let seq = 0;
  const server = http.createServer((req, res) => {
    const send = (status, body) => {
      res.writeHead(status, { "content-type": "application/json" });
      res.end(JSON.stringify(body));
    };
    requests.push({ method: req.method, url: req.url, apiKey: req.headers["x-api-key"] ?? null });
    if (req.method === "GET" && req.url.startsWith("/api/v1/admin/users")) {
      return send(200, { code: 0, message: "ok", data: { items: [{ id: 7, email: "owner@example.com", username: "owner" }] } });
    }
    if (req.method === "POST" && /^\/api\/v1\/admin\/users\/7\/api-keys$/.test(req.url)) {
      let raw = "";
      req.on("data", (chunk) => { raw += chunk; });
      req.on("end", () => {
        let body = {};
        try { body = JSON.parse(raw || "{}"); } catch { /* ignore */ }
        seq += 1;
        const key = `sk-local-loop-${seq}`;
        minted.push({ key, groupId: body.group_id ?? null, name: body.name ?? null, apiKey: req.headers["x-api-key"] ?? null });
        send(200, { code: 0, message: "ok", data: { key, id: 100 + seq, name: body.name || "facet-acp-chat" } });
      });
      return;
    }
    send(404, { code: 404, message: "not found" });
  });
  const port = await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => resolve(server.address().port));
  });
  return {
    url: `http://127.0.0.1:${port}`,
    requests,
    minted,
    close: () => new Promise((resolve) => server.close(resolve)),
  };
}

async function runHarness(harness, options, checks) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), `ability-acp-loop-${harness}-`));
  const dataRoot = path.join(root, "data");
  const workspace = path.join(root, "workspace");
  const storeDir = path.join(root, "acp-chat");
  fs.mkdirSync(dataRoot, { recursive: true });
  fs.mkdirSync(workspace, { recursive: true });
  const { db } = openFacetDatabase({
    file: path.join(dataRoot, "packs.db"),
    label: "packs",
    env: { PLATFORM_ALLOW_SQLITE_TESTS: "1" },
  });
  const store = createAbilityStore({ db });
  store.publish({ manifest: abilityManifest("1.0.0", "LOOP-ABILITY-V1 请在本地闭环回复中包含此标记") });
  // Publish 1.1.0 on canary so stable intentionally stays at 1.0.0 until the
  // explicit promotion below (publishing straight to stable would auto-advance).
  store.publish({ manifest: abilityManifest("1.1.0", "LOOP-ABILITY-V2 升级后的本地闭环指引"), channel: "canary" });
  const initialAbility = store.getAbility(ABILITY_ID);
  if (initialAbility.stableVersion !== "1.0.0") {
    throw new Error(`${harness}: expected initial stable 1.0.0, got ${initialAbility.stableVersion}`);
  }
  if (initialAbility.channels?.canary !== "1.1.0") {
    throw new Error(`${harness}: expected canary 1.1.0, got ${initialAbility.channels?.canary}`);
  }

  const fakeDir = path.join(root, "fake");
  fs.mkdirSync(fakeDir, { recursive: true });
  const fakeAgent = path.join(fakeDir, "fake-acp-agent.mjs");
  fs.writeFileSync(fakeAgent, FAKE_AGENT_SOURCE);
  const envCapture = path.join(root, "agent-env.json");

  const stub = await startStubGateway();
  const providerEnv = {
    SUB2API_BASE_URL: stub.url,
    SUB2API_ADMIN_KEY: "local-admin-key",
    SUB2API_MINT_KEY: "local-mint-key",
    SUB2API_MINT_GROUP_ID_ACP: "20",
    LLM_MODEL: "loop-default-model",
  };
  const gateway = createGatewayAdmin({
    baseUrl: stub.url,
    adminKey: providerEnv.SUB2API_ADMIN_KEY,
    mintKey: providerEnv.SUB2API_MINT_KEY,
  });
  const provider = createAcpCredentialProvider({ env: providerEnv, gateway, log: SILENT_LOG });
  if (!provider.enabled) throw new Error(`${harness}: credential provider unexpectedly disabled`);

  // The production provider intentionally mints Anthropic-wire env only for
  // claude* harnesses; the loop maps doubao-acp onto that wire slot purely to
  // exercise the same AcpChatSession credential-merge path with a fake agent.
  const acpCredentialFor = async ({ email, harness: harnessName, model }) => provider.resolveFor({
    email,
    harness: harnessName === "doubao-acp" ? "claude-code" : harnessName,
    model,
  });

  const abilityRuntime = {
    resolve: (args) => resolveAbilityRuntime({ ...args, store }),
    refresh: (args) => refreshAbilityRuntime({ ...args, store }),
  };
  const model = "loop-model-v1";
  const now = new Date().toISOString();
  const record = {
    id: `loop-${harness}`,
    harness,
    cwd: workspace,
    model,
    title: "本地闭环",
    createdAt: now,
    updatedAt: now,
    turns: [],
    ownerEmail: "owner@example.com",
    abilityRefs: [{ id: ABILITY_ID, range: "*", channel: "stable" }],
  };
  const session = new AcpChatSession({
    record,
    storeDir,
    log: SILENT_LOG,
    spawnSpecFor: () => ({
      command: process.execPath,
      args: [fakeAgent],
      env: { PATH: process.env.PATH || "", LOOP_ENV_CAPTURE: envCapture },
    }),
    abilityRuntime,
    acpCredentialFor,
  });
  // ACP contract reads operator MCP config from session env; point it at a
  // non-existent file in the temp dir so host mcp.json never leaks into tests.
  session.env = { PATH: process.env.PATH || "", MCP_CONFIG_PATH: path.join(root, "no-mcp.json") };

  const digests = {};
  const mountIds = [];
  try {
    const first = await session.runTurn("第一轮：确认 1.0.0", () => {});
    if (first.status !== "done") throw new Error(`${harness}: turn1 status=${first.status} error=${first.error}`);
    const firstText = first.blocks.filter((b) => b.kind === "text").map((b) => b.text).join("\n");
    if (!firstText.includes("LOOP-ABILITY-V1") || firstText.includes("LOOP-ABILITY-V2")) {
      throw new Error(`${harness}: turn1 reply did not contain only V1 content`);
    }
    if (!firstText.includes("能力快照摘要") || !firstText.includes("能力契约状态")) {
      throw new Error(`${harness}: turn1 prompt missing ability mount/contract sections`);
    }
    checks.push(`${harness}:turn1-v1-injected`);
    mountIds.push(first.contextMeta.abilityMountId);
    digests.v1 = first.contextMeta.abilityDigest;
    if (!digests.v1 || !mountIds[0]) throw new Error(`${harness}: turn1 missing mountId/digest`);

    const envRecord = JSON.parse(fs.readFileSync(envCapture, "utf8").split("\n").filter(Boolean)[0]);
    const mintedKeys = stub.minted.map((m) => m.key);
    if (envRecord.ANTHROPIC_BASE_URL !== stub.url) throw new Error(`${harness}: ANTHROPIC_BASE_URL=${envRecord.ANTHROPIC_BASE_URL}`);
    if (!envRecord.ANTHROPIC_AUTH_TOKEN || !mintedKeys.includes(envRecord.ANTHROPIC_AUTH_TOKEN)) {
      throw new Error(`${harness}: ANTHROPIC_AUTH_TOKEN not from minted stub keys`);
    }
    if (envRecord.ANTHROPIC_API_KEY !== envRecord.ANTHROPIC_AUTH_TOKEN) throw new Error(`${harness}: ANTHROPIC_API_KEY mismatch`);
    if (envRecord.ANTHROPIC_MODEL !== model) throw new Error(`${harness}: ANTHROPIC_MODEL=${envRecord.ANTHROPIC_MODEL}`);
    const mintCall = stub.minted[0];
    if (!mintCall || mintCall.groupId !== 20 || mintCall.apiKey !== "local-mint-key") {
      throw new Error(`${harness}: mint request did not use group 20 + mint key`);
    }
    checks.push(`${harness}:turn1-credential-env`);

    // Promote stable -> 1.1.0 WITHOUT reopening the session.
    store.setChannel({ abilityId: ABILITY_ID, channel: "stable", version: "1.1.0", reason: "local loop promotion", actor: "local-loop" });
    const second = await session.runTurn("第二轮：确认 1.1.0", () => {});
    if (second.status !== "done") throw new Error(`${harness}: turn2 status=${second.status} error=${second.error}`);
    const secondText = second.blocks.filter((b) => b.kind === "text").map((b) => b.text).join("\n");
    if (!secondText.includes("LOOP-ABILITY-V2") || secondText.includes("LOOP-ABILITY-V1")) {
      throw new Error(`${harness}: turn2 reply did not contain only V2 content`);
    }
    mountIds.push(second.contextMeta.abilityMountId);
    digests.v2 = second.contextMeta.abilityDigest;
    if (mountIds[1] !== mountIds[0]) throw new Error(`${harness}: mountId changed on promotion (${mountIds[0]} -> ${mountIds[1]})`);
    if (!digests.v2 || digests.v2 === digests.v1) throw new Error(`${harness}: digest did not change on promotion`);
    checks.push(`${harness}:turn2-stable-refresh-same-mount`);

    // Rollback stable -> 1.0.0 WITHOUT reopening the session.
    store.setChannel({ abilityId: ABILITY_ID, channel: "stable", version: "1.0.0", reason: "local loop rollback", actor: "local-loop" });
    const third = await session.runTurn("第三轮：回滚到 1.0.0", () => {});
    if (third.status !== "done") throw new Error(`${harness}: turn3 status=${third.status} error=${third.error}`);
    const thirdText = third.blocks.filter((b) => b.kind === "text").map((b) => b.text).join("\n");
    if (!thirdText.includes("LOOP-ABILITY-V1") || thirdText.includes("LOOP-ABILITY-V2")) {
      throw new Error(`${harness}: turn3 reply did not return to V1 content`);
    }
    mountIds.push(third.contextMeta.abilityMountId);
    digests.rollback = third.contextMeta.abilityDigest;
    if (mountIds[2] !== mountIds[0]) throw new Error(`${harness}: mountId changed on rollback`);
    if (digests.rollback !== digests.v1) throw new Error(`${harness}: digest did not restore after rollback`);
    checks.push(`${harness}:turn3-rollback-restores-digest`);

    const envLines = fs.readFileSync(envCapture, "utf8").split("\n").filter(Boolean);
    if (envLines.length !== 1) throw new Error(`${harness}: expected one child spawn for the resident session, got ${envLines.length}`);
    checks.push(`${harness}:single-resident-child`);
    digests.mountId = mountIds[0];
    return digests;
  } finally {
    await session.stop().catch(() => {});
    await stub.close().catch(() => {});
    fs.rmSync(root, { recursive: true, force: true });
  }
}

async function main() {
  const json = process.argv.includes("--json");
  const checks = [];
  const digests = {};
  const harnesses = [];
  try {
    for (const harness of HARNESSES) {
      harnesses.push(harness);
      digests[harness] = await runHarness(harness, { json }, checks);
    }
    const summary = { ok: true, checks, digests, harnesses };
    if (json) process.stdout.write(`${JSON.stringify(summary, null, 2)}\n`);
    else {
      console.log(`ability-acp-local-loop: OK (${harnesses.join(", ")})`);
      for (const check of checks) console.log(`  ✓ ${check}`);
    }
  } catch (err) {
    const summary = { ok: false, error: err?.message || String(err), checks, digests, harnesses };
    if (json) process.stdout.write(`${JSON.stringify(summary, null, 2)}\n`);
    console.error(`ability-acp-local-loop: FAILED: ${summary.error}`);
    process.exitCode = 1;
  }
}

await main();
