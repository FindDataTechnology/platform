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
import { openWorkHarnessSession } from "./work-session.mjs";

function tmpDir(prefix = "facet-work-session-") {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

// A minimal ACP agent: initialize / session/new / session/prompt, recording the
// session/new params so the test can assert what actually crossed the wire.
function writeFakeAgent(dir, capturePath) {
  const file = path.join(dir, "fake-agent.mjs");
  fs.writeFileSync(file, `#!${process.execPath}
import { createInterface } from "node:readline";
import { writeFileSync } from "node:fs";
const CAP = ${JSON.stringify(capturePath)};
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
    out({ jsonrpc: "2.0", method: "session/update", params: { sessionId: "fake-duty-session", update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "OK" } } } });
    return out({ jsonrpc: "2.0", id: msg.id, result: { stopReason: "end_turn" } });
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

// A clean env: no host role token / MCP obligations, so the pack rows are the
// only rows and the assertion is about THIS change, not platform wiring.
function cleanEnv(extra = {}) {
  const env = { ...process.env };
  for (const key of [
    "FACET_ACP_BIN",
    "FACET_WORK_ACP_SPEC",
    "FACET_MCP_OBLIGATIONS",
    "FACET_MEMORY_TOKEN",
    "FACET_MEMORY_MCP_URL",
    "FACET_LIBRARY_MCP_SCRIPT",
    "YONGYI_TOKEN",
    "YONGYI_URL",
  ]) delete env[key];
  for (const key of Object.keys(env)) if (key.startsWith("YONGYI_TOKEN_")) delete env[key];
  return { ...env, ...extra };
}

async function openWithPack({ dir, capture, packRef, agentId, mcpKey = null, extraEnv = {} }) {
  const fake = writeFakeAgent(dir, capture);
  const env = cleanEnv({
    FACET_WORK_ACP_SPEC: JSON.stringify({ command: process.execPath, args: [fake], harness: "acp" }),
    ...extraEnv,
  });
  const task = { id: "duty-card-1", card: { input: { cwd: dir, harness: "acp" }, allowed_harnesses: [] } };
  const opened = await openWorkHarnessSession(task, {
    env,
    cwd: dir,
    pack: packRef,
    agent: agentId,
    mcpKey,
  });
  return { opened, env };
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
      assert.deepEqual(open.opened.mcp.rows, ["legal"]);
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
    assert.equal(library.type, "stdio");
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
