// facet/cli/work-session.mjs — pack + role context for a work/duty session
// (openspec: facet-work-duty-executor 1.1).
//
// The observable contract is the WIRE, not an internal object: these tests run
// the real `openWorkHarnessSession` → real `openAcpSession` → real ACP stdio
// adapter against a fake ACP agent that records the exact `session/new` params.
// So "the pack persona reached the session" means `_meta.systemPrompt.append`
// carried it, and "the pack MCP reached the session" means a row appeared in
// `mcpServers` — no test-only plumbing in between.
//
// Offline: the fake agent speaks ACP over stdio (no network, no model, no
// credentials — the FACET_WORK_ACP_SPEC path uses the neutral credential).

import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { openWorkHarnessSession, normalizeAllowedHarnesses } from "./work-session.mjs";
import { openFacetDatabase } from "../../lib/facet-pg-store.js";
import { createAbilityStore, EMPTY_ABILITY_SET_DIGEST, NO_ABILITY_MOUNT_ID } from "../../lib/ability-store.js";
import { createAbilityOutcomeTracker, extractObservedCostUsd, extractObservedTokens } from "./work-session.mjs";
import { createWorkStore } from "../../packages/facet-kernel/src/work-store.js";

function tmpDir(prefix = "facet-work-session-") {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

// A minimal ACP agent: initialize / session/new / session/prompt, recording the
// session/new params (and the prompt text of every session/prompt) so the test
// can assert what actually crossed the wire.
function writeFakeAgent(dir, capturePath) {
  const file = path.join(dir, "fake-agent.mjs");
  const promptCapture = `${capturePath}.prompt`;
  fs.writeFileSync(file, `#!${process.execPath}
import { createInterface } from "node:readline";
import { writeFileSync } from "node:fs";
const CAP = ${JSON.stringify(capturePath)};
const PROMPT_CAP = ${JSON.stringify(promptCapture)};
const out = (msg) => process.stdout.write(JSON.stringify(msg) + "\\n");
const rl = createInterface({ input: process.stdin });
rl.on("line", (line) => {
  let msg; try { msg = JSON.parse(line); } catch { return; }
  if (msg.id === undefined) return;
  if (msg.method === "initialize") return out({ jsonrpc: "2.0", id: msg.id, result: { protocolVersion: 1, agentCapabilities: { loadSession: false } } });
  if (msg.method === "session/new") {
    writeFileSync(CAP, JSON.stringify(msg.params || {}));
    return out({ jsonrpc: "2.0", id: msg.id, result: { sessionId: "fake-duty-session" } });
  }
  if (msg.method === "session/prompt") {
    writeFileSync(PROMPT_CAP, JSON.stringify(msg.params || {}));
    out({ jsonrpc: "2.0", method: "session/update", params: { sessionId: "fake-duty-session", update: { sessionUpdate: "tool_call", toolCallId: "call-1", title: "Read file", kind: "read", rawInput: { path: "README.md" }, status: "in_progress" } } });
    out({ jsonrpc: "2.0", method: "session/update", params: { sessionId: "fake-duty-session", update: { sessionUpdate: "tool_call_update", toolCallId: "call-1", status: "completed", content: [{ type: "content", content: { type: "text", text: "hello" } }] } } });
    out({ jsonrpc: "2.0", method: "session/update", params: { sessionId: "fake-duty-session", update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "OK" } } } });
    return out({ jsonrpc: "2.0", id: msg.id, result: { stopReason: "end_turn", usage: { inputTokens: 12, outputTokens: 3, totalTokens: 15 } } });
  }
  out({ jsonrpc: "2.0", id: msg.id, result: {} });
});
`, { mode: 0o755 });
  return file;
}

function writePack(dir, { agents, mcpServers = [] }) {
  const packDir = path.join(dir, "pack");
  fs.mkdirSync(packDir, { recursive: true });
  fs.writeFileSync(path.join(packDir, "manifest.json"), JSON.stringify({
    id: "duty-pack",
    name: "值守包",
    version: "1.0.0",
    agents,
    skills: [],
    mcpServers,
  }, null, 2));
  return packDir;
}

// A clean env: no host role token / MCP obligations / local yongyi binding,
// so the pack rows are the only rows and the assertion is about THIS change,
// not platform wiring. Point the platform state/credentials at nonexistent
// temp paths so a developer machine's real ~/.facet or ~/.yongyi never leaks in.
function cleanEnv(extra = {}) {
  const env = { ...process.env };
  for (const key of [
    "FACET_ACP_BIN",
    "FACET_WORK_ACP_SPEC",
    "FACET_MCP_OBLIGATIONS",
    "FACET_MEMORY_TOKEN",
    "FACET_MEMORY_MCP_URL",
    "FACET_LIBRARY_MCP_SCRIPT",
    "FACET_PLATFORM_CONNECTIONS_PATH",
    "FACET_YONGYI_CREDENTIALS_PATH",
    "YONGYI_TOKEN",
    "YONGYI_URL",
  ]) delete env[key];
  for (const key of Object.keys(env)) if (key.startsWith("YONGYI_TOKEN_")) delete env[key];
  env.FACET_PLATFORM_CONNECTIONS_PATH = path.join(os.tmpdir(), `facet-work-session-no-state-${process.pid}.json`);
  env.FACET_YONGYI_CREDENTIALS_PATH = path.join(os.tmpdir(), `facet-work-session-no-creds-${process.pid}.json`);
  // The developer machine's ~/.facet/ability-endpoints.json (a live endpoint
  // projection) would otherwise add platform MCP rows to every "no pack" card.
  env.FACET_ABILITY_ENDPOINTS_FILE = path.join(os.tmpdir(), `facet-work-session-no-endpoints-${process.pid}.json`);
  // Ordinary sessions now record spawn executions; keep test writes in an
  // isolated temp data root instead of the developer checkout's ./data.
  const testDataRoot = path.join(os.tmpdir(), `facet-work-session-data-${process.pid}`);
  fs.mkdirSync(testDataRoot, { recursive: true });
  return { FACET_DATA_ROOT: testDataRoot, ...env, ...extra };
}

async function openWithPack({ dir, capture, packRef, agentId, mcpKey = null, extraEnv = {}, harness = "acp" }) {
  const fake = writeFakeAgent(dir, capture);
  const env = cleanEnv({
    FACET_WORK_ACP_SPEC: JSON.stringify({ command: process.execPath, args: [fake], harness }),
    ...extraEnv,
  });
  const task = { id: "duty-card-1", card: { input: { cwd: dir, harness }, allowed_harnesses: [] } };
  const opened = await openWorkHarnessSession(task, {
    env,
    cwd: dir,
    pack: packRef,
    agent: agentId,
    mcpKey,
  });
  return { opened, env };
}

// Text blocks of one `session/prompt` params as the agent saw them.
function promptTextOf(params) {
  return (Array.isArray(params?.prompt) ? params.prompt : [])
    .map((block) => (typeof block?.text === "string" ? block.text : ""))
    .join("");
}

// The ACP adapter is lazy: the handshake (initialize + session/new) happens on
// the first turn, so a test that wants to assert the wire must take one turn.
async function openAndTurn(args) {
  const { opened, env } = await openWithPack(args);
  const turn = await opened.session.turn("值守回合", { taskId: "duty-card-1" });
  return { opened, env, turn };
}

test("work-session: no pack → session/new carries no persona and no extra MCP rows (unchanged behaviour)", async () => {
  const dir = tmpDir();
  const capture = path.join(dir, "session-new.json");
  try {
    const open = await openAndTurn({ dir, capture, packRef: null, agentId: null });
    try {
      assert.equal(open.opened.harness, "acp");
      assert.equal(open.opened.pack, undefined, "no pack context returned for a plain harness card");
      assert.equal(open.opened.mcp, undefined);
    } finally {
      await open.opened.session.stop();
    }
    const params = JSON.parse(fs.readFileSync(capture, "utf8"));
    assert.equal(params.cwd, dir);
    assert.deepEqual(params.mcpServers, [], "no pack = no MCP rows");
    assert.equal(params._meta?.systemPrompt?.append, undefined, "no pack = no injected persona");
    // byte-for-byte the pre-change session/new: only cwd + an empty mcpServers
    assert.deepEqual(Object.keys(params).sort(), ["cwd", "mcpServers"]);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("work-session: plain card (no pack) mounts platform obligations from the ability endpoint registry — doubao-acp gets bridged stdio rows on the wire", async () => {
  const dir = tmpDir();
  const capture = path.join(dir, "session-new.json");
  const registry = JSON.stringify({
    schema: "ability-endpoints/1",
    endpoints: {
      "fd-memory": { url: "http://203.0.113.10:7392/mcp/fd-memory", headers: { Authorization: "Bearer gw-tok" } },
      library: { url: "http://203.0.113.10:7392/mcp/library", headers: { Authorization: "Bearer gw-tok" } },
    },
  });
  try {
    const open = await openAndTurn({ dir, capture, packRef: null, agentId: null, harness: "doubao-acp", extraEnv: { FACET_ABILITY_ENDPOINTS: registry } });
    try {
      assert.equal(open.opened.harness, "doubao-acp");
      assert.equal(open.opened.platformMcp.mode, "stdio");
      assert.deepEqual(open.opened.platformMcp.rows, ["fd-memory", "library"]);
      assert.deepEqual(open.opened.platformMcp.endpointRegistry.names, ["fd-memory", "library"]);
    } finally {
      await open.opened.session.stop();
    }
    const params = JSON.parse(fs.readFileSync(capture, "utf8"));
    const names = params.mcpServers.map((r) => r.name).sort();
    assert.deepEqual(names, ["fd-memory", "library"], "both registry obligations reached session/new without any local yongyi token");
    for (const row of params.mcpServers) {
      assert.equal(row.type, "stdio");
      assert.equal(row.command, process.execPath);
      assert.ok(row.args.includes("--url"));
      assert.ok(row.args.includes("Authorization: Bearer gw-tok"), "registry header rides argv");
      assert.deepEqual(row.env, []);
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("work-session: plain card (no pack) mounts platform obligations from the registry — claude-acp gets the http rows as-is", async () => {
  const dir = tmpDir();
  const capture = path.join(dir, "session-new.json");
  const registry = JSON.stringify({
    schema: "ability-endpoints/1",
    endpoints: {
      "fd-memory": { url: "http://203.0.113.10:7392/mcp/fd-memory", headers: { Authorization: "Bearer gw-tok" } },
      library: { url: "http://203.0.113.10:7392/mcp/library", headers: { Authorization: "Bearer gw-tok" } },
    },
  });
  try {
    const open = await openAndTurn({ dir, capture, packRef: null, agentId: null, harness: "claude-acp", extraEnv: { FACET_ABILITY_ENDPOINTS: registry } });
    try {
      assert.equal(open.opened.platformMcp.mode, "http");
      assert.deepEqual(open.opened.platformMcp.rows, ["fd-memory", "library"]);
    } finally {
      await open.opened.session.stop();
    }
    const params = JSON.parse(fs.readFileSync(capture, "utf8"));
    assert.deepEqual(params.mcpServers, [
      { type: "http", name: "fd-memory", url: "http://203.0.113.10:7392/mcp/fd-memory", headers: [{ name: "Authorization", value: "Bearer gw-tok" }] },
      { type: "http", name: "library", url: "http://203.0.113.10:7392/mcp/library", headers: [{ name: "Authorization", value: "Bearer gw-tok" }] },
    ]);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("work-session: pack + role → session/new carries the role persona (_meta.systemPrompt.append) and the pack MCP rows", async () => {
  const dir = tmpDir();
  const capture = path.join(dir, "session-new.json");
  const packDir = writePack(dir, {
    agents: [
      { id: "planner", name: "值守规划岗", persona: "你是值守规划岗：只读巡检，只输出 JSON 判词。" },
      { id: "strategist", name: "值守策略岗", persona: "你是值守策略岗。" },
    ],
    mcpServers: [{ registryName: "legal", resolvedEndpoint: "https://mcp.example/legal" }],
  });
  try {
    const open = await openAndTurn({ dir, capture, packRef: packDir, agentId: "planner" });
    try {
      assert.equal(open.opened.pack.agent.id, "planner");
      assert.equal(open.opened.pack.id, "duty-pack");
      assert.equal(open.opened.mcp.mode, "http");
      assert.deepEqual(open.opened.mcp.rows, ["legal", "facet-core"]);
    } finally {
      await open.opened.session.stop();
    }
    const params = JSON.parse(fs.readFileSync(capture, "utf8"));
    assert.match(params._meta?.systemPrompt?.append ?? "", /值守规划岗/, "persona rode _meta.systemPrompt.append");
    assert.match(params._meta?.systemPrompt?.append ?? "", /只输出 JSON 判词/);
    const legal = params.mcpServers.filter((r) => r.name === "legal");
    assert.equal(legal.length, 1, "the pack's MCP row reached session/new");
    assert.deepEqual(legal[0], { type: "http", name: "legal", url: "https://mcp.example/legal", headers: [] },
      "mcpKey=null → no bearer header (the key is never invented here)");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// `session/new._meta.systemPrompt.append` is honored by claude/acp ONLY: doubao's
// ACP ignores it (measured 2026-12-10, facet.js's `promptForHarness`). A duty
// session on the design's default `doubao` harness must therefore carry the role
// persona on the same fallback channel `facet chat` uses — the prompt TEXT — or
// the persona silently vanishes even though session/new looked right.
test("work-session: on a harness that ignores _meta.systemPrompt.append (doubao) the persona rides the prompt text", async () => {
  const dir = tmpDir();
  const capture = path.join(dir, "session-new.json");
  const persona = "你是值守规划岗：只读巡检，只输出 JSON 判词。";
  const packDir = writePack(dir, {
    agents: [{ id: "planner", name: "值守规划岗", persona }],
    mcpServers: [],
  });
  try {
    const open = await openAndTurn({ dir, capture, packRef: packDir, agentId: "planner", harness: "doubao" });
    try {
      assert.equal(open.opened.harness, "doubao");
      assert.equal(open.turn.stopReason, "end_turn");
    } finally {
      await open.opened.session.stop();
    }
    const sent = promptTextOf(JSON.parse(fs.readFileSync(`${capture}.prompt`, "utf8")));
    assert.ok(sent.startsWith(`${persona}\n\n`), "the role persona leads the prompt text");
    assert.ok(sent.includes("# 岗位包：值守包（duty-pack）· 角色 值守规划岗（planner）"), "the pack banner rides the same system prompt");
    assert.ok(sent.endsWith("\n\n---\n\n值守回合"), "the duty prompt itself stays intact at the end");
    const params = JSON.parse(fs.readFileSync(capture, "utf8"));
    assert.match(params._meta?.systemPrompt?.append ?? "", /只读巡检/, "session/new still carries the persona for harnesses that read it");
    const core = params.mcpServers.find((r) => r.name === "facet-core");
    assert.ok(core, "doubao ACP session/new carries the local facet-core stdio row");
    assert.equal(core.type, "stdio");
    assert.equal(core.command, process.execPath);
    assert.deepEqual(core.args.slice(-2), ["core", "mcp"]);
    assert.equal(path.isAbsolute(core.args[0]), true, "CLI entry is absolute for Doubao's cleared-env helper");
    assert.deepEqual(core.env.map((e) => e.name), ["FACET_CORE_ENV_FILE"], "session/new row carries only the env-file pointer");
    assert.equal(JSON.stringify(core).includes("postgres://"), false, "no credential in the ACP row");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("work-session: on an honoring harness (acp) the prompt text is untouched — persona only via _meta", async () => {
  const dir = tmpDir();
  const capture = path.join(dir, "session-new.json");
  const packDir = writePack(dir, {
    agents: [{ id: "planner", name: "值守规划岗", persona: "你是值守规划岗：只读巡检，只输出 JSON 判词。" }],
    mcpServers: [],
  });
  try {
    const open = await openAndTurn({ dir, capture, packRef: packDir, agentId: "planner" });
    try {
      assert.equal(open.opened.harness, "acp");
      assert.equal(open.turn.stopReason, "end_turn");
    } finally {
      await open.opened.session.stop();
    }
    const sent = promptTextOf(JSON.parse(fs.readFileSync(`${capture}.prompt`, "utf8")));
    assert.equal(sent, "值守回合", "acp honors _meta.systemPrompt.append → the prompt is not doubled");
    assert.match(JSON.parse(fs.readFileSync(capture, "utf8"))._meta?.systemPrompt?.append ?? "", /只读巡检/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("work-session: no pack → prompt text untouched, no persona prepended", async () => {
  const dir = tmpDir();
  const capture = path.join(dir, "session-new.json");
  try {
    const open = await openAndTurn({ dir, capture, packRef: null, agentId: null, harness: "doubao" });
    try {
      assert.equal(open.turn.stopReason, "end_turn");
    } finally {
      await open.opened.session.stop();
    }
    const sent = promptTextOf(JSON.parse(fs.readFileSync(`${capture}.prompt`, "utf8")));
    assert.equal(sent, "值守回合", "no pack = no persona injected anywhere");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("promptWithPackPersona: same rule as facet chat's promptForHarness", async () => {
  const { promptWithPackPersona } = await import("./work-session.mjs");
  const persona = "你是值守规划岗。";
  assert.equal(promptWithPackPersona("巡检", persona, "doubao"), `${persona}\n\n---\n\n巡检`);
  assert.equal(promptWithPackPersona("巡检", persona, undefined), `${persona}\n\n---\n\n巡检`);
  assert.equal(promptWithPackPersona("巡检", persona, "claude"), "巡检", "claude reads _meta → no prefix");
  assert.equal(promptWithPackPersona("巡检", persona, "acp"), "巡检", "acp reads _meta → no prefix");
  assert.equal(promptWithPackPersona("巡检", "", "doubao"), "巡检", "no persona system prompt → untouched");
  assert.equal(promptWithPackPersona("巡检", null, "doubao"), "巡检");
  assert.equal(promptWithPackPersona(null, persona, "doubao"), `${persona}\n\n---\n\n`);
});

test("work-session: the MCP bearer key rides only in the Authorization header when one is supplied", async () => {
  const dir = tmpDir();
  const capture = path.join(dir, "session-new.json");
  const packDir = writePack(dir, {
    agents: [{ id: "planner", persona: "你是值守规划岗。" }],
    mcpServers: [{ registryName: "legal", resolvedEndpoint: "https://mcp.example/legal" }],
  });
  try {
    const open = await openAndTurn({ dir, capture, packRef: packDir, agentId: "planner", mcpKey: "wgk-duty-key" });
    await open.opened.session.stop();
    const params = JSON.parse(fs.readFileSync(capture, "utf8"));
    const legal = params.mcpServers.find((r) => r.name === "legal");
    assert.deepEqual(legal.headers, [{ name: "Authorization", value: "Bearer wgk-duty-key" }]);
    assert.equal(JSON.stringify(params._meta).includes("wgk-duty-key"), false, "the key never leaks into the prompt");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("work-session: platform obligation MCP rows ride alongside the pack rows when a role token is present", async () => {
  const dir = tmpDir();
  const capture = path.join(dir, "session-new.json");
  const packDir = writePack(dir, {
    agents: [{ id: "planner", persona: "你是值守规划岗。" }],
    mcpServers: [{ registryName: "legal", resolvedEndpoint: "https://mcp.example/legal" }],
  });
  try {
    const open = await openAndTurn({
      dir,
      capture,
      packRef: packDir,
      agentId: "planner",
      extraEnv: { FACET_MEMORY_TOKEN: "role-token-123", FACET_MEMORY_MCP_URL: "http://127.0.0.1:49375/mcp" },
    });
    try {
      assert.deepEqual(open.opened.mcp.rows.includes("legal"), true, "pack row is in the plan");
      assert.deepEqual(open.opened.mcp.obligations.wired.includes("fd-memory"), true,
        "obligation fd-memory wired into the same plan");
    } finally {
      await open.opened.session.stop();
    }
    const params = JSON.parse(fs.readFileSync(capture, "utf8"));
    const names = params.mcpServers.map((r) => r.name);
    assert.ok(names.includes("legal"), "pack row reached session/new");
    const memory = params.mcpServers.find((r) => r.name === "fd-memory");
    assert.ok(memory, "obligation fd-memory row reached session/new");
    assert.deepEqual(memory, {
      type: "http",
      name: "fd-memory",
      url: "http://127.0.0.1:49375/mcp",
      headers: [{ name: "Authorization", value: "Bearer role-token-123" }],
    });
    // The role token is the platform obligation's, never the pack's own key.
    const legal = params.mcpServers.find((r) => r.name === "legal");
    assert.deepEqual(legal.headers, [], "pack row stays keyless when no mcpKey was supplied");
    const library = params.mcpServers.find((r) => r.name === "library");
    assert.ok(library, "obligation library stdio row reached session/new");
    assert.equal("type" in library, false, "ACP v1 native stdio row omits type");
    const core = params.mcpServers.find((r) => r.name === "facet-core");
    assert.ok(core, "auto facet-core row reached session/new for acp harness");
    assert.equal("type" in core, false, "ACP v1 core stdio row omits type");
    assert.deepEqual(core.env.map((e) => e.name), ["FACET_CORE_ENV_FILE"]);
    assert.equal(library.command, process.execPath);
    assert.ok(library.args[0].endsWith(path.join("server", "library-mcp.js")), "library row points at the repo's library-mcp.js");
    assert.equal(JSON.stringify(params._meta).includes("role-token-123"), false, "role token never leaks into the prompt");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("work-session: an unknown role refuses before any session is opened (no spawn, no packet)", async () => {
  const dir = tmpDir();
  const capture = path.join(dir, "session-new.json");
  const packDir = writePack(dir, { agents: [{ id: "planner", persona: "你是值守规划岗。" }] });
  try {
    await assert.rejects(
      () => openWithPack({ dir, capture, packRef: packDir, agentId: "ghost" }),
      /ghost|no such|没有/,
    );
    assert.equal(fs.existsSync(capture), false, "a bad role must not reach session/new");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// The documented duty card names its pack RELATIVE to the card's own cwd
// (design: `pack` 默认 `packs/facet-steward-team/manifest.json`，相对 cwd 或绝对
// 路径). facet.js resolves a local ref with `path.resolve(ref)` — the PROCESS
// cwd — so a session opened from any other directory must resolve the ref
// against the SESSION cwd instead, or the card loses its own pack.
test("work-session: a card's relative pack resolves against the card's cwd, not the process cwd", async () => {
  const dir = tmpDir();
  const capture = path.join(dir, "session-new.json");
  const relPack = path.join("packs", "duty", "manifest.json");
  const absPack = path.join(dir, relPack);
  try {
    fs.mkdirSync(path.dirname(absPack), { recursive: true });
    fs.writeFileSync(absPack, JSON.stringify({
      id: "cwd-pack",
      name: "值守包",
      version: "1.0.0",
      agents: [{ id: "planner", name: "值守规划", persona: "你是值守规划岗：只读巡检。" }],
      skills: [],
      mcpServers: [{ registryName: "legal", resolvedEndpoint: "https://mcp.example.test/legal" }],
    }, null, 2));

    // Record exactly the ref that reaches facet.js's resolver, and FAIL CLOSED on
    // a non-absolute ref: the real resolver would go to the market over the
    // network (and could hand back a pack, turning a broken ref into a green
    // run). A regression must be a local, deterministic red — never a fetch.
    const seen = [];
    const facet = await import("./facet.js");
    const packTools = {
      resolvePack: (ref, opts) => {
        seen.push(ref);
        if (!path.isAbsolute(String(ref))) {
          throw new Error(`non-absolute pack ref reached the resolver: ${JSON.stringify(ref)} (would hit the market)`);
        }
        return facet.resolvePack(ref, opts);
      },
      preparePackTurn: facet.preparePackTurn,
      packMcpPlan: facet.packMcpPlan,
    };

    const fake = writeFakeAgent(dir, capture);
    const env = cleanEnv({ FACET_WORK_ACP_SPEC: JSON.stringify({ command: process.execPath, args: [fake], harness: "acp" }) });
    // pack only in the CARD (not opts.pack): the card shape is what the executor reads.
    const task = { id: "duty-card-rel", card: { input: { cwd: dir, pack: relPack, harness: "acp" }, allowed_harnesses: [] } };
    const opened = await openWorkHarnessSession(task, { env, cwd: dir, agent: "planner", mcpKey: null, packTools });
    try {
      assert.deepEqual(seen, [absPack], "the ref handed to resolvePack is absolute and under the card cwd");
      assert.equal(opened.pack.id, "cwd-pack");
      assert.equal(opened.pack.agent.id, "planner");
      const turn = await opened.session.turn("值守回合", { taskId: "duty-card-rel" });
      assert.equal(turn.stopReason, "end_turn");
    } finally {
      await opened.session.stop();
    }
    const params = JSON.parse(fs.readFileSync(capture, "utf8"));
    assert.match(params._meta?.systemPrompt?.append ?? "", /只读巡检/, "the role persona reached session/new");
    assert.ok(params.mcpServers.some((r) => r.name === "legal"), "the pack MCP row reached session/new");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("resolveSessionPackRef: paths resolve against the session cwd; market ids stay untouched", async () => {
  const { resolveSessionPackRef } = await import("./work-session.mjs");
  const cwd = path.join(os.tmpdir(), "some-card-cwd");
  assert.equal(resolveSessionPackRef("packs/duty/manifest.json", cwd), path.join(cwd, "packs", "duty", "manifest.json"));
  assert.equal(resolveSessionPackRef("duty.json", cwd), path.join(cwd, "duty.json"));
  assert.equal(resolveSessionPackRef("/abs/pack/manifest.json", cwd), "/abs/pack/manifest.json");
  assert.equal(resolveSessionPackRef("O30LA92kq1D5uuNIBGKsZQ", cwd), "O30LA92kq1D5uuNIBGKsZQ",
    "a bare market/installed id is not a path — it keeps going to the registry");
  assert.equal(resolveSessionPackRef(null, cwd), null);
  assert.equal(resolveSessionPackRef("  ", cwd), null);
});

test("normalizeAllowedHarnesses maps ACP lane aliases to local catalog names without widening CDP lanes", () => {
  assert.deepEqual(normalizeAllowedHarnesses(["doubao-acp", "claude-acp", "codex-acp", "doubao-cdp"]), [
    "doubao-acp", "doubao", "claude-acp", "claude", "codex-acp", "codex", "doubao-cdp",
  ]);
});


test("work-session (spawn) resolves pack abilityRefs and picks up a new ability version with no pack republish", async () => {
  const dir = tmpDir();
  const dataRoot = path.join(dir, "data");
  fs.mkdirSync(dataRoot, { recursive: true });
  const { db } = openFacetDatabase({ file: path.join(dataRoot, "packs.db"), label: "packs" });
  const store = createAbilityStore({ db });
  const workStore = createWorkStore({ backend: "memory" });
  const manifest = (version, content) => ({
    schema: "ability/1",
    id: "legal-research",
    name: "法律检索",
    description: "检索法律法规并核验效力",
    version,
    contract: {
      usage: "用于法律法规检索与效力核验",
      input: "法规名称或条文",
      output: "现行有效条文清单",
      verifiers: ["逐条核验时效性"],
      boundary: "不提供正式法律意见",
    },
    skills: [{ name: "research", content }],
  });
  store.publish({ manifest: manifest("1.0.0", "SPAWN-ABILITY-V1 先核验效力") });
  const packDir = path.join(dir, "pack");
  fs.mkdirSync(packDir, { recursive: true });
  fs.writeFileSync(path.join(packDir, "manifest.json"), JSON.stringify({
    id: "duty-pack",
    name: "值守包",
    version: "1.0.0",
    abilityRefs: [{ id: "legal-research", range: "^1.0.0" }],
    agents: [{ id: "planner", name: "值守规划", persona: "你是值守规划岗：只读巡检。" }],
    skills: [],
    mcpServers: [],
  }, null, 2));
  const capture1 = path.join(dir, "session-new-1.json");
  const fake1 = writeFakeAgent(dir, capture1);
  const env1 = cleanEnv({
    FACET_DATA_ROOT: dataRoot,
    FACET_BUILD_SHA: "testsha1234",
    FACET_BUILD_AT: "2026-12-29T00:00:00Z",
    FACET_WORK_ACP_SPEC: JSON.stringify({ command: process.execPath, args: [fake1], harness: "acp" }),
  });
  const task = { id: "duty-ability-1", card: { input: { cwd: dir, harness: "acp" }, allowed_harnesses: [] } };
  let opened1;
  try {
    opened1 = await openWorkHarnessSession(task, { env: env1, cwd: dir, pack: packDir, agent: "planner", role: "planner", mcpKey: null, workStore, workSpace: "ability-dogfood", workNode: "test-node", workSurface: "facet.work" });
    assert.equal(opened1.abilityContext.abilities[0].id, "legal-research");
    assert.equal(opened1.abilityContext.abilities[0].version, "1.0.0");
    assert.ok(opened1.abilityContext.mountId);
    assert.ok(opened1.abilityContext.executionId);
    const execution1 = store.getSpawnExecution(opened1.abilityContext.executionId);
    assert.equal(execution1.taskId, "duty-ability-1");
    assert.equal(execution1.sessionId, opened1.sessionId);
    assert.equal(execution1.abilityCount, 1);
    assert.equal(execution1.abilitySetDigest, opened1.abilityContext.digest);
    assert.equal(execution1.harness, "acp");
    assert.equal(execution1.mode, "spawn");
    assert.equal(execution1.runtime.schema, "spawn-runtime/1");
    assert.equal(execution1.runtime.promptDelivery, "meta_system_prompt");
    assert.equal(execution1.runtime.abilityPromptRenderer, "ability-context/2");
    assert.match(execution1.runtime.promptDigest, /^[0-9a-f]{64}$/);
    assert.equal(execution1.runtime.promptChars, execution1.runtime.promptText.length);
    await opened1.session.turn("值守回合 1", { taskId: "duty-ability-1" });
    const outcome1 = store.getSpawnExecution(opened1.abilityContext.executionId);
    assert.equal(outcome1.outcome, "success");
    assert.equal(outcome1.turnCount, 1);
    assert.equal(outcome1.tokens, 15);
    assert.equal(outcome1.costUsd, null);
    assert.ok(Number.isFinite(outcome1.durationMs) && outcome1.durationMs >= 0);
    assert.equal(typeof outcome1.finishedAt, "string");
  } finally {
    await opened1?.session?.stop();
  }
  const params1 = JSON.parse(fs.readFileSync(capture1, "utf8"));
  const transcripts1 = workStore.listRecords("transcript", { taskId: "duty-ability-1" });
  assert.equal(transcripts1.length, 1);
  const transcript1 = transcripts1[0];
  assert.equal(transcript1.schema, "work-transcript/1");
  assert.equal(transcript1.executionId, opened1.abilityContext.executionId);
  assert.equal(transcript1.mountId, opened1.abilityContext.mountId);
  assert.equal(transcript1.abilityDigest, opened1.abilityContext.digest);
  assert.equal(transcript1.space, "ability-dogfood");
  assert.equal(transcript1.node, "test-node");
  assert.equal(transcript1.surface, "facet.work");
  assert.equal(transcript1.role, "planner");
  assert.equal(transcript1.buildSha, "testsha1234");
  assert.equal(transcript1.builtAt, "2026-12-29T00:00:00Z");
  assert.equal(transcript1.promptRenderer, "ability-context/2");
  assert.equal(transcript1.sessionId, opened1.sessionId);
  assert.equal(transcript1.harness, "acp");
  assert.equal(transcript1.turnIndex, 1);
  assert.equal(transcript1.prompt, "值守回合 1");
  assert.equal(transcript1.promptChars, "值守回合 1".length);
  assert.equal(transcript1.response, "OK");
  assert.equal(transcript1.responseChars, 2);
  assert.equal(transcript1.stopReason, "end_turn");
  assert.equal(transcript1.usage.inputTokens, 12);
  assert.equal(transcript1.usage.outputTokens, 3);
  assert.equal(transcript1.usage.totalTokens, 15);
  assert.equal(transcript1.toolEventCount, 2);
  assert.equal(transcript1.toolEvents[0].type, "tool_call");
  assert.equal(transcript1.toolEvents[0].callId, "call-1");
  assert.equal(transcript1.toolEvents[0].toolName, "Read file");
  assert.deepEqual(transcript1.toolEvents[0].args, { path: "README.md" });
  assert.equal(transcript1.toolEvents[1].type, "tool_result");
  assert.equal(transcript1.toolEvents[1].resultText, "hello");
  assert.equal(transcript1.toolEvents[1].isError, false);
  assert.equal(transcript1.error, null);
  assert.equal(typeof transcript1.startedAt, "number");
  assert.ok(transcript1.endedAt >= transcript1.startedAt);
  assert.ok(transcript1.durationMs >= 0);
  const system1 = params1._meta?.systemPrompt?.append ?? "";
  const execution1Again = store.getSpawnExecution(opened1.abilityContext.executionId);
  assert.equal(transcript1.systemPromptDigest, execution1Again.runtime.promptDigest);
  assert.equal(transcript1.systemPromptChars, execution1Again.runtime.promptChars);
  assert.equal(execution1Again.runtime.promptText, system1);
  assert.match(execution1Again.runtime.promptText, /SPAWN-ABILITY-V1 先核验效力/);
  assert.match(system1, /SPAWN-ABILITY-V1 先核验效力/);
  assert.match(system1, /legal-research@1\.0\.0/);
  assert.match(system1, /- 验收：逐条核验时效性/);
  assert.match(system1, /- 边界：不提供正式法律意见/);

  // Publish 1.1.0 AFTER the pack was already resolved; a fresh spawn picks it up
  // without any pack manifest/version change.
  store.publish({ manifest: manifest("1.1.0", "SPAWN-ABILITY-V2 新增类案检索") });
  const capture2 = path.join(dir, "session-new-2.json");
  const fake2 = writeFakeAgent(dir, capture2);
  const env2 = cleanEnv({
    FACET_DATA_ROOT: dataRoot,
    FACET_WORK_ACP_SPEC: JSON.stringify({ command: process.execPath, args: [fake2], harness: "acp" }),
  });
  let opened2;
  try {
    opened2 = await openWorkHarnessSession(task, { env: env2, cwd: dir, pack: packDir, agent: "planner", mcpKey: null });
    assert.equal(opened2.abilityContext.abilities[0].version, "1.1.0");
    assert.notEqual(opened2.abilityContext.digest, opened1.abilityContext.digest);
    assert.ok(opened2.abilityContext.executionId);
    assert.notEqual(opened2.abilityContext.executionId, opened1.abilityContext.executionId);
    const execution2 = store.getSpawnExecution(opened2.abilityContext.executionId);
    assert.equal(execution2.abilities[0].version, "1.1.0");
    assert.equal(execution2.abilitySetDigest, opened2.abilityContext.digest);
    await opened2.session.turn("值守回合 2", { taskId: "duty-ability-1" });
  } finally {
    await opened2?.session?.stop();
  }
  const params2 = JSON.parse(fs.readFileSync(capture2, "utf8"));
  assert.match(params2._meta?.systemPrompt?.append ?? "", /SPAWN-ABILITY-V2 新增类案检索/);
  assert.doesNotMatch(params2._meta?.systemPrompt?.append ?? "", /SPAWN-ABILITY-V1/);
  fs.rmSync(dir, { recursive: true, force: true });
});

test("ordinary work session without an ability mount records a zero-ability spawn execution and its outcome", async () => {
  const dir = tmpDir();
  const dataRoot = path.join(dir, "data");
  fs.mkdirSync(dataRoot, { recursive: true });
  const { db } = openFacetDatabase({ file: path.join(dataRoot, "packs.db"), label: "packs" });
  const store = createAbilityStore({ db });
  const workStore = createWorkStore({ backend: "memory" });
  const packDir = writePack(dir, { agents: [{ id: "planner", name: "值守规划", persona: "你是值守规划岗。" }] });
  const capture = path.join(dir, "session-new-ordinary.json");
  const fake = writeFakeAgent(dir, capture);
  const env = cleanEnv({
    FACET_DATA_ROOT: dataRoot,
    FACET_WORK_ACP_SPEC: JSON.stringify({ command: process.execPath, args: [fake], harness: "acp" }),
  });
  const task = { id: "ordinary-work-1", card: { input: { cwd: dir, harness: "acp" }, allowed_harnesses: [] } };
  let opened;
  try {
    opened = await openWorkHarnessSession(task, {
      env, cwd: dir, pack: packDir, agent: "planner", mcpKey: null,
      workStore, workSpace: "facet-work", workNode: "test-node", workSurface: "facet.work",
    });
    assert.ok(opened.abilityContext?.executionId, "ordinary session gets an execution id");
    assert.equal(opened.abilityContext.mountId, undefined);
    const execution = store.getSpawnExecution(opened.abilityContext.executionId);
    assert.equal(execution.mountId, NO_ABILITY_MOUNT_ID);
    assert.equal(execution.abilityCount, 0);
    assert.deepEqual(execution.abilities, []);
    assert.equal(execution.abilitySetDigest, EMPTY_ABILITY_SET_DIGEST);
    assert.equal(execution.runtime.abilityMount, "none");
    assert.equal(execution.outcome, null);
    await opened.session.turn("普通工作任务一回合", { taskId: "ordinary-work-1" });
    const finished = store.getSpawnExecution(opened.abilityContext.executionId);
    assert.equal(finished.outcome, "success");
    assert.equal(finished.turnCount, 1);
    assert.equal(finished.tokens, 15);
    const transcripts = workStore.listRecords("transcript", { taskId: "ordinary-work-1" });
    assert.equal(transcripts.length, 1);
    assert.equal(transcripts[0].executionId, opened.abilityContext.executionId);
    assert.equal(transcripts[0].mountId, null);
  } finally {
    await opened?.session?.stop();
  }
  fs.rmSync(dir, { recursive: true, force: true });
});

test("work-session (spawn) enforces ability contract: required MCP blocked, wired passes, optional marked, permissions checked", async () => {
  const dir = tmpDir();
  const dataRoot = path.join(dir, "data");
  fs.mkdirSync(dataRoot, { recursive: true });
  const { db } = openFacetDatabase({ file: path.join(dataRoot, "packs.db"), label: "packs" });
  const store = createAbilityStore({ db });
  const workStore = createWorkStore({ backend: "memory" });
  store.publish({
    manifest: {
      schema: "ability/1",
      id: "legal-research",
      name: "法律检索",
      description: "检索法律法规并核验效力",
      version: "1.0.0",
      skills: [{ name: "research", content: "SPAWN-CONTRACT-REQUIRED 先核验效力" }],
      mcpServers: [{ registryName: "legal-search", required: true, allowTools: ["search"] }],
      permissions: ["legal:read"],
    },
  });
  store.publish({
    manifest: {
      schema: "ability/1",
      id: "optional-legal",
      name: "可选检索",
      description: "带可选工具依赖的能力",
      version: "1.0.0",
      skills: [{ name: "research", content: "SPAWN-CONTRACT-OPTIONAL" }],
      mcpServers: [{ registryName: "optional-tool" }],
    },
  });
  const packDir = path.join(dir, "pack");
  fs.mkdirSync(packDir, { recursive: true });
  fs.writeFileSync(path.join(packDir, "manifest.json"), JSON.stringify({
    id: "duty-pack",
    name: "值守包",
    version: "1.0.0",
    abilityRefs: [{ id: "legal-research", range: "^1.0.0" }],
    agents: [{ id: "planner", name: "值守规划", persona: "你是值守规划岗：只读巡检。" }],
    skills: [],
    mcpServers: [],
  }, null, 2));
  const optionalPackDir = path.join(dir, "pack-optional");
  fs.mkdirSync(optionalPackDir, { recursive: true });
  fs.writeFileSync(path.join(optionalPackDir, "manifest.json"), JSON.stringify({
    id: "duty-pack-optional",
    name: "值守包可选",
    version: "1.0.0",
    abilityRefs: [{ id: "optional-legal", range: "^1.0.0" }],
    agents: [{ id: "planner", name: "值守规划", persona: "你是值守规划岗。" }],
    skills: [],
    mcpServers: [],
  }, null, 2));
  const missingConfig = path.join(dir, "missing-mcp.json");
  const missingCatalog = path.join(dir, "missing-catalog.json");
  const wiredConfig = path.join(dir, "wired-mcp.json");
  fs.writeFileSync(wiredConfig, JSON.stringify({ mcpServers: { "legal-search": { url: "http://127.0.0.1:9999/mcp" } } }));
  const fakeWiredDir = path.join(dir, "fake-wired");
  const fakeOptionalDir = path.join(dir, "fake-optional");
  const fakeBlockedDir = path.join(dir, "fake-blocked");
  for (const d of [fakeWiredDir, fakeOptionalDir, fakeBlockedDir]) fs.mkdirSync(d, { recursive: true });
  const captureBlocked = path.join(dir, "session-new-blocked.json");
  const fakeBlocked = writeFakeAgent(fakeBlockedDir, captureBlocked);
  const captureWired = path.join(dir, "session-new-wired.json");
  const fakeWired = writeFakeAgent(fakeWiredDir, captureWired);
  const captureOptional = path.join(dir, "session-new-optional.json");
  const fakeOptional = writeFakeAgent(fakeOptionalDir, captureOptional);
  const baseEnv = { FACET_DATA_ROOT: dataRoot, FACET_BUILD_SHA: "testsha1234", FACET_BUILD_AT: "2026-12-29T00:00:00Z" };
  let wiredOpened;
  let optionalOpened;
  try {
    const blockedEnv = cleanEnv({
      ...baseEnv,
      FACET_WORK_ACP_SPEC: JSON.stringify({ command: process.execPath, args: [fakeBlocked], harness: "acp" }),
      MCP_CONFIG_PATH: missingConfig,
      FACET_MCP_CATALOG_FILE: missingCatalog,
      FACET_ABILITY_GRANTED_PERMISSIONS: "legal:read",
    });
    const blockedTask = { id: "duty-contract-blocked", card: { input: { cwd: dir, harness: "acp" }, allowed_harnesses: [] } };
    await assert.rejects(
      () => openWorkHarnessSession(blockedTask, { env: blockedEnv, cwd: dir, pack: packDir, agent: "planner", role: "planner", mcpKey: null, workStore }),
      (e) => e.code === "ABILITY_CONTRACT_VIOLATION" && /legal-search/.test(e.message) && /legal-research/.test(e.message),
    );
    assert.equal(fs.existsSync(captureBlocked), false, "no ACP session/new when required MCP is missing");

    const wiredEnv = cleanEnv({
      ...baseEnv,
      FACET_WORK_ACP_SPEC: JSON.stringify({ command: process.execPath, args: [fakeWired], harness: "acp" }),
      MCP_CONFIG_PATH: wiredConfig,
      FACET_MCP_CATALOG_FILE: missingCatalog,
      FACET_ABILITY_GRANTED_PERMISSIONS: "legal:read",
    });
    const wiredTask = { id: "duty-contract-wired", card: { input: { cwd: dir, harness: "acp" }, allowed_harnesses: [] } };
    wiredOpened = await openWorkHarnessSession(wiredTask, { env: wiredEnv, cwd: dir, pack: packDir, agent: "planner", role: "planner", mcpKey: null, workStore });
    assert.equal(wiredOpened.abilityContext.contract.ok, true);
    assert.deepEqual(wiredOpened.abilityContext.contract.resolvedMcp, ["legal-search"]);
    assert.equal(wiredOpened.abilityContext.contract.permissionsEvaluated, true);
    assert.deepEqual(wiredOpened.abilityContext.contract.missingPermissions, []);
    await wiredOpened.session.turn("值守回合 wired", { taskId: "duty-contract-wired" });
    const sessionParams = JSON.parse(fs.readFileSync(captureWired, "utf8"));
    assert.ok(sessionParams.mcpServers.some((row) => row.name === "legal-search"), "ability MCP row reached session/new");
    assert.match(sessionParams._meta?.systemPrompt?.append ?? "", /能力契约状态/);
    assert.match(sessionParams._meta?.systemPrompt?.append ?? "", /必需 MCP：已接线 legal-search/);

    const deniedPermEnv = cleanEnv({
      ...baseEnv,
      FACET_WORK_ACP_SPEC: JSON.stringify({ command: process.execPath, args: [fakeWired], harness: "acp" }),
      MCP_CONFIG_PATH: wiredConfig,
      FACET_MCP_CATALOG_FILE: missingCatalog,
      FACET_ABILITY_GRANTED_PERMISSIONS: "other:perm",
    });
    const deniedTask = { id: "duty-contract-denied-perm", card: { input: { cwd: dir, harness: "acp" }, allowed_harnesses: [], grantedPermissions: ["other:perm"] } };
    await assert.rejects(
      () => openWorkHarnessSession(deniedTask, { env: deniedPermEnv, cwd: dir, pack: packDir, agent: "planner", role: "planner", mcpKey: null, workStore }),
      (e) => e.code === "ABILITY_CONTRACT_VIOLATION" && /legal:read/.test(e.message),
    );

    const optionalEnv = cleanEnv({
      ...baseEnv,
      FACET_WORK_ACP_SPEC: JSON.stringify({ command: process.execPath, args: [fakeOptional], harness: "acp" }),
      MCP_CONFIG_PATH: missingConfig,
      FACET_MCP_CATALOG_FILE: missingCatalog,
    });
    const optionalTask = { id: "duty-contract-optional", card: { input: { cwd: dir, harness: "acp" }, allowed_harnesses: [] } };
    optionalOpened = await openWorkHarnessSession(optionalTask, { env: optionalEnv, cwd: dir, pack: optionalPackDir, agent: "planner", role: "planner", mcpKey: null, workStore });
    assert.equal(optionalOpened.abilityContext.contract.ok, true);
    assert.deepEqual(optionalOpened.abilityContext.contract.unresolvedMcp, ["optional-tool"]);
    await optionalOpened.session.turn("值守回合 optional", { taskId: "duty-contract-optional" });
    const optionalParams = JSON.parse(fs.readFileSync(captureOptional, "utf8"));
    assert.match(optionalParams._meta?.systemPrompt?.append ?? "", /可选 MCP：未接线 optional-tool/);
  } finally {
    await wiredOpened?.session.stop();
    await optionalOpened?.session.stop();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("work-session (spawn) ability grants precedence and contract events persist", async () => {
  const dir = tmpDir();
  const dataRoot = path.join(dir, "data");
  fs.mkdirSync(dataRoot, { recursive: true });
  const { db } = openFacetDatabase({ file: path.join(dataRoot, "packs.db"), label: "packs" });
  const store = createAbilityStore({ db });
  const workStore = createWorkStore({ backend: "memory" });
  store.publish({
    manifest: {
      schema: "ability/1",
      id: "legal-research",
      name: "法律检索",
      description: "检索法律法规并核验效力",
      version: "1.0.0",
      skills: [{ name: "research", content: "SPAWN-GRANT 先核验效力" }],
      permissions: ["legal:read"],
    },
  });
  const packDir = path.join(dir, "pack");
  fs.mkdirSync(packDir, { recursive: true });
  fs.writeFileSync(path.join(packDir, "manifest.json"), JSON.stringify({
    id: "duty-pack",
    name: "值守包",
    version: "1.0.0",
    abilityRefs: [{ id: "legal-research", range: "^1.0.0" }],
    agents: [{ id: "planner", name: "值守规划", persona: "你是值守规划岗。" }],
    skills: [],
    mcpServers: [],
  }, null, 2));
  const fakeDir = path.join(dir, "fake");
  fs.mkdirSync(fakeDir, { recursive: true });
  const capture = path.join(dir, "session-new.json");
  const fakeAgent = writeFakeAgent(fakeDir, capture);
  const spawnEnv = cleanEnv({
    FACET_DATA_ROOT: dataRoot,
    FACET_BUILD_SHA: "testsha1234",
    FACET_BUILD_AT: "2026-12-29T00:00:00Z",
    FACET_WORK_ACP_SPEC: JSON.stringify({ command: process.execPath, args: [fakeAgent], harness: "acp" }),
    MCP_CONFIG_PATH: path.join(dir, "missing-mcp.json"),
    FACET_MCP_CATALOG_FILE: path.join(dir, "missing-catalog.json"),
  });
  let opened;
  try {
    const noGrantTask = { id: "duty-grant-none", card: { input: { cwd: dir, harness: "acp" }, allowed_harnesses: [] } };
    opened = await openWorkHarnessSession(noGrantTask, { env: spawnEnv, cwd: dir, pack: packDir, agent: "planner", role: "planner", mcpKey: null, workStore });
    assert.equal(opened.abilityContext.contract.ok, true);
    assert.equal(opened.abilityContext.contract.permissionsEvaluated, false);
    assert.equal(opened.abilityContext.contract.grantedPermissionsSource, "none");
    assert.ok(opened.abilityContext.contractEventId);
    await opened.session.stop();
    opened = null;
    let events = store.listContractEvents({ abilityId: "legal-research", ok: true });
    assert.equal(events.length, 1);
    assert.equal(events[0].contract.grantedPermissionsSource, "none");
    assert.deepEqual(events[0].abilityEntries, [{ id: "legal-research", version: "1.0.0", digest: null }]);

    store.setGrant({ agentId: "duty-grant-ok", permissions: ["legal:read"], updatedBy: "ops" });
    const grantTask = { id: "duty-grant-ok", card: { input: { cwd: dir, harness: "acp" }, allowed_harnesses: [] } };
    opened = await openWorkHarnessSession(grantTask, { env: spawnEnv, cwd: dir, pack: packDir, agent: "planner", role: "planner", mcpKey: null, workStore });
    assert.equal(opened.abilityContext.contract.ok, true);
    assert.equal(opened.abilityContext.contract.permissionsEvaluated, true);
    assert.equal(opened.abilityContext.contract.grantedPermissionsSource, "grant");
    assert.deepEqual(opened.abilityContext.contract.missingPermissions, []);
    const grantEventId = opened.abilityContext.contractEventId;
    assert.ok(grantEventId);
    await opened.session.stop();
    opened = null;
    events = store.listContractEvents({ abilityId: "legal-research", ok: true });
    assert.equal(events.length, 2);
    assert.ok(events.some((event) => event.id === grantEventId && event.contract.grantedPermissionsSource === "grant"));

    const recordTask = {
      id: "duty-grant-ok",
      card: { input: { cwd: dir, harness: "acp" }, allowed_harnesses: [], grantedPermissions: ["other:perm"] },
    };
    await assert.rejects(
      () => openWorkHarnessSession(recordTask, { env: spawnEnv, cwd: dir, pack: packDir, agent: "planner", role: "planner", mcpKey: null, workStore }),
      (e) => e.code === "ABILITY_CONTRACT_VIOLATION" && /legal:read/.test(e.message),
    );
    const blocked = store.listContractEvents({ abilityId: "legal-research", ok: false });
    assert.equal(blocked.length, 1);
    assert.equal(blocked[0].contract.grantedPermissionsSource, "record");
    assert.equal(blocked[0].mode, "spawn");
    assert.equal(blocked[0].agentId, "duty-grant-ok");

    const emptyTask = { id: "duty-grant-empty", card: { input: { cwd: dir, harness: "acp" }, allowed_harnesses: [] } };
    store.setGrant({ agentId: "duty-grant-empty", permissions: [] });
    const envWithGrant = { ...spawnEnv, FACET_ABILITY_GRANTED_PERMISSIONS: "legal:read" };
    await assert.rejects(
      () => openWorkHarnessSession(emptyTask, { env: envWithGrant, cwd: dir, pack: packDir, agent: "planner", role: "planner", mcpKey: null, workStore }),
      (e) => e.code === "ABILITY_CONTRACT_VIOLATION" && /legal:read/.test(e.message),
    );
    const envBlocked = store.listContractEvents({ abilityId: "legal-research", ok: false });
    assert.equal(envBlocked.length, 2);
    assert.equal(envBlocked[0].contract.grantedPermissionsSource, "grant");
  } finally {
    await opened?.session.stop();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("ability outcome tracker accumulates observed per-turn metrics and never invents missing ones", () => {
  const calls = [];
  const record = (payload) => calls.push(payload);
  assert.equal(createAbilityOutcomeTracker({ executionId: null, record }), null);
  const track = createAbilityOutcomeTracker({ executionId: "exec-track-1", env: {}, record });
  track({ durationMs: 100, usage: { inputTokens: 10, outputTokens: 5 }, cost: { currency: "USD", amount: 0.01 } });
  assert.deepEqual(
    { turnCount: calls[0].turnCount, durationMs: calls[0].durationMs, tokens: calls[0].tokens, costUsd: calls[0].costUsd, outcome: calls[0].outcome, executionId: calls[0].executionId },
    { turnCount: 1, durationMs: 100, tokens: 15, costUsd: 0.01, outcome: "success", executionId: "exec-track-1" },
  );
  track({ durationMs: 50, usage: { totalTokens: 20 }, cost: { currency: "CNY", amount: 1 }, error: "model timeout", endedAt: 1767000000000 });
  assert.equal(calls[1].turnCount, 2);
  assert.equal(calls[1].tokens, 35);
  assert.equal(calls[1].costUsd, 0.01);
  assert.equal(calls[1].outcome, "failed");
  assert.equal(calls[1].error, "model timeout");
  assert.equal(calls[1].finishedAt, "2025-12-29T09:20:00.000Z");
  track({});
  assert.equal(calls[2].outcome, "success");
  assert.equal(calls[2].tokens, 35);
  assert.equal(calls[2].costUsd, 0.01);

  const bare = [];
  const bareTrack = createAbilityOutcomeTracker({ executionId: "exec-track-2", env: {}, record: (payload) => bare.push(payload) });
  bareTrack({ durationMs: 5 });
  assert.equal(bare[0].tokens, null);
  assert.equal(bare[0].costUsd, null);
  assert.equal(extractObservedTokens({ inputTokens: "4", outputTokens: 6 }), 10);
  assert.equal(extractObservedTokens({ foo: 1 }), null);
  assert.equal(extractObservedCostUsd({ currency: "usd", amount: "0.25" }), 0.25);
  assert.equal(extractObservedCostUsd({ currency: "EUR", amount: 1 }), null);
  assert.equal(extractObservedCostUsd(0.5), 0.5);
});
