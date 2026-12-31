// close-acp-memory-loop: the loop is real only if (a) the tools are mounted
// independently of capture, (b) the recall digest reaches the FIRST turn, and
// (c) a failed delivery survives the process. Network is faked here; the live
// path is proven by scripts/probe-acp-memory-loop.mjs against 127.0.0.1:49375.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { buildMemoryPreface, renderPrefaceMarkdown } from "../agent-runner/memory-preface.js";
import { ACP_MEMORY_OVERLAY } from "../agent-runner/memory-discipline-acp.js";
import { MemoryCapture } from "../agent-runner/memory-capture.js";
import { loadConfig } from "../agent-runner/config.js";

const quiet = { warn() {}, log() {}, error() {} };

const mcpOk = (text) => async () => ({
  ok: true,
  headers: { get: () => "application/json" },
  json: async () => ({ jsonrpc: "2.0", id: 1, result: { content: [{ type: "text", text }] } }),
});

test("preface renders the recall block from memory_recent", async () => {
  const out = await buildMemoryPreface({
    url: "http://memory.local",
    token: "tok",
    fetchImpl: mcpOk("- note: 部署证据 2026-12-29\n- note: Q3 结论\n- handoff: 交给 A"),
    log: quiet,
  });
  assert.equal(out.source, "mcp-recent");
  assert.match(out.text, /## 岗位记忆/);
  assert.match(out.text, /部署证据/);
  assert.ok(out.chars > 0 && out.chars <= 1400, `chars=${out.chars} must stay within budget`);
});

test("preface honors the character budget", async () => {
  const long = Array.from({ length: 200 }, (_, i) => `- note: 很长的记忆条目 ${i} ${"x".repeat(40)}`).join("\n");
  const out = await buildMemoryPreface({ url: "http://m", token: "t", budget: 400, fetchImpl: mcpOk(long), log: quiet });
  assert.equal(out.source, "mcp-recent");
  assert.ok(out.chars <= 700, `chars=${out.chars} should be trimmed near the 400 budget`);
});

test("preface degrades to absent and never throws", async () => {
  const out = await buildMemoryPreface({
    url: "http://m",
    token: "t",
    fetchImpl: async () => { throw new Error("ECONNREFUSED"); },
    log: quiet,
  });
  assert.equal(out.source, "absent");
  assert.equal(out.text, "");
  // No url/token is a configuration state, not an error.
  const off = await buildMemoryPreface({ url: "", token: "", log: quiet });
  assert.equal(off.source, "absent");
});

test("recall JSON is rendered as bullets, not raw braces", async () => {
  const payload = JSON.stringify({
    pages: [{ path: "default/notes/a.md", title: "pkt-1 完成", updated_at: "2026-12-30T05:05:26Z", type: "note", tier: "draft" }],
  });
  const out = await buildMemoryPreface({ url: "http://m", token: "t", fetchImpl: mcpOk(payload), log: quiet });
  assert.match(out.text, /- \[note\] pkt-1 完成（2026-12-30） · draft · default\/notes\/a\.md/);
  assert.ok(!out.text.includes('"pages"'), "the raw JSON envelope must not reach the prompt");
});

test("empty recall envelope is absence, never a JSON-shaped preface", async () => {
  // 2026-12-31 生产实测的缺陷：pages=[] 时旧代码 fallback 到 raw 文本，把
  // `{ "pages": [], "total": 0 }` 当成 6 条「岗位记忆」注入首轮 prompt。
  const payload = JSON.stringify({ pages: [], observations: [], total: 0, truncated: false });
  const out = await buildMemoryPreface({ url: "http://m", token: "t", fetchImpl: mcpOk(payload), log: quiet });
  assert.equal(out.text, "");
  assert.equal(out.entries, 0);
  assert.notEqual(out.source, "mcp-recent");
  assert.ok(!out.text.includes('"pages"'), "an empty envelope must not reach the prompt");
});

test("renderPrefaceMarkdown returns empty for empty body", () => {
  assert.equal(renderPrefaceMarkdown("   ", { source: "mcp-recent", entries: 0 }), "");
  assert.match(renderPrefaceMarkdown("- a", { source: "http-digest", entries: 1 }), /^## 岗位记忆/);
});

test("capture spools failures and replays them before new events", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "mem-spool-"));
  const spool = path.join(dir, "spool.jsonl");
  let down = true;
  const delivered = [];
  const fetchImpl = async (_url, opts) => {
    if (down) throw new Error("memory down");
    delivered.push(JSON.parse(opts.body));
    return { ok: true };
  };
  const cap = new MemoryCapture({ url: "http://memory.local", token: "t", fetchImpl, spoolPath: spool, log: quiet });

  cap.observe({ namespace: "ns-a", sessionId: "s1", event: "stop", summary: "first" });
  await cap.drain();
  assert.ok(fs.existsSync(spool), "a failed delivery must land on disk, not only in memory");
  const spooled = fs.readFileSync(spool, "utf8").trim().split("\n").filter(Boolean);
  assert.equal(spooled.length, 1);
  assert.equal(JSON.parse(spooled[0]).event.session_id, "s1");

  down = false;
  await cap.drain();
  assert.equal(delivered.length, 1, "the spooled batch must be replayed");
  assert.equal(delivered[0].namespace, "ns-a");
  assert.equal(delivered[0].events[0].summary, "first");
  assert.ok(!fs.existsSync(spool), "a clean drain must empty the spool");
  assert.equal(cap.droppedBatches, 1);
});

test("spool is bounded and reports what it dropped", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "mem-spool-"));
  const spool = path.join(dir, "spool.jsonl");
  const cap = new MemoryCapture({
    url: "http://memory.local",
    token: "t",
    spoolPath: spool,
    spoolMaxLines: 3,
    fetchImpl: async () => { throw new Error("down"); },
    log: quiet,
  });
  for (let i = 0; i < 5; i += 1) {
    cap.observe({ namespace: "ns-a", sessionId: `s${i}`, event: "stop", summary: `t${i}` });
    await cap.drain();
  }
  const lines = fs.readFileSync(spool, "utf8").trim().split("\n").filter(Boolean);
  assert.equal(lines.length, 3, "spool must stay bounded");
  assert.ok(cap.spoolDropped > 0, "dropped events must be counted, not silent");
});

test("mount does not require capture and capture does not require a spool", () => {
  const mountedOnly = loadConfig({
    AGENT_RUNNER_MEMORY_URL: "http://memory.local/",
    AGENT_RUNNER_MEMORY_TOKEN: "tok",
  });
  assert.equal(mountedOnly.memoryUrl, "http://memory.local");
  assert.equal(mountedOnly.memoryEnabled, false, "capture stays off unless ENABLED=1");
  assert.equal(Boolean(mountedOnly.memoryUrl && mountedOnly.memoryToken), true, "mount is on with url+token alone");

  const captured = loadConfig({
    AGENT_RUNNER_MEMORY_URL: "http://memory.local",
    AGENT_RUNNER_MEMORY_TOKEN: "tok",
    AGENT_RUNNER_MEMORY_ENABLED: "1",
    AGENT_RUNNER_MEMORY_SPOOL: "/tmp/spool.jsonl",
    AGENT_RUNNER_MEMORY_PREFACE: "0",
  });
  assert.equal(captured.memoryEnabled, true);
  assert.equal(captured.memorySpoolPath, "/tmp/spool.jsonl");
  assert.equal(captured.memoryPrefaceEnabled, false);
});

test("discipline overlay instructs recall instead of promising it", () => {
  assert.match(ACP_MEMORY_OVERLAY, /memory_recent/);
  assert.match(ACP_MEMORY_OVERLAY, /不要假设/);
  assert.match(ACP_MEMORY_OVERLAY, /memory_write_page/);
  assert.ok(ACP_MEMORY_OVERLAY.length < 1600, "overlay must stay small enough to ride in a persona file");
});

test("deployment alias FACET_MEMORY_* arms the mount the way AGENT_RUNNER_MEMORY_* does", () => {
  // A runtime whose plist carries the deployment-level names (FACET_MEMORY_URL /
  // FACET_MEMORY_TOKEN) must still get the MCP mount and the recall preface;
  // otherwise "use memory_query" instructions become an unkeepable promise.
  const viaAlias = loadConfig({
    FACET_MEMORY_URL: "http://127.0.0.1:49375/",
    FACET_MEMORY_TOKEN: "alias-tok",
  });
  assert.equal(viaAlias.memoryUrl, "http://127.0.0.1:49375", "trailing slash trimmed");
  assert.equal(viaAlias.memoryToken, "alias-tok");
  assert.equal(Boolean(viaAlias.memoryUrl && viaAlias.memoryToken), true, "mount armed by the alias alone");
  assert.equal(viaAlias.memoryEnabled, false, "capture still needs the explicit ENABLED switch");

  const explicitWins = loadConfig({
    AGENT_RUNNER_MEMORY_URL: "http://runner.local",
    AGENT_RUNNER_MEMORY_TOKEN: "runner-tok",
    FACET_MEMORY_URL: "http://facet.local",
    FACET_MEMORY_TOKEN: "facet-tok",
  });
  assert.equal(explicitWins.memoryUrl, "http://runner.local", "runner-level name wins over the alias");
  assert.equal(explicitWins.memoryToken, "runner-tok");

  const emptyAlias = loadConfig({ FACET_MEMORY_URL: "", FACET_MEMORY_TOKEN: "" });
  assert.equal(Boolean(emptyAlias.memoryUrl && emptyAlias.memoryToken), false, "empty alias never arms the mount");
});

test("FACET_MEMORY_CREDENTIAL_FILE arms the mount without putting the token in config", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "fdmem-cred-"));
  const file = path.join(dir, "env");
  fs.writeFileSync(file, [
    'export YONGYI_URL="http://127.0.0.1:49375"',
    'export YONGYI_TOKEN_CLAUDE_CODE="tok-from-file"',
    'export YONGYI_TOKEN_WORKBUDDY="other"',
    "",
  ].join("\n"));

  const viaFile = loadConfig({ FACET_MEMORY_CREDENTIAL_FILE: file });
  assert.equal(viaFile.memoryUrl, "http://127.0.0.1:49375");
  assert.equal(viaFile.memoryToken, "tok-from-file", "default identity is claude-code");
  assert.equal(Boolean(viaFile.memoryUrl && viaFile.memoryToken), true, "mount armed from the credential file");

  const viaIdentity = loadConfig({ FACET_MEMORY_CREDENTIAL_FILE: file, FACET_MEMORY_IDENTITY: "workbuddy" });
  assert.equal(viaIdentity.memoryToken, "other", "identity selects its own token");

  const missing = loadConfig({ FACET_MEMORY_CREDENTIAL_FILE: path.join(dir, "nope") });
  assert.equal(Boolean(missing.memoryUrl && missing.memoryToken), false, "unreadable file degrades to no mount");
});

test("registry forwards memoryPrefacePrefix into the ACP adapter's spawnSpec", async () => {
  // 线上 2026-12-31 实证：manager 打了 `memory preface mcp-recent entries=8 chars=1055`
  // 之后，registry.create 用白名单重建 spawnSpec 时丢了这个字段，ACP 首轮 prompt
  // 里根本没有记忆。这里锁住转发契约：manager 给的 prefix 必须原样到适配器。
  const { createHarnessRegistry } = await import("../agent-runner/harness/registry.js");
  const quiet = { info() {}, log() {}, warn() {}, error() {} };
  const registry = createHarnessRegistry({ acpCommands: { "acp-claude-code": ["true"] }, log: quiet });
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "fdmem-reg-"));
  const prefix = "## 岗位记忆（开场召回 · fd-memory · 最近条目）\n\n- x";
  const adapter = registry.create("acp-claude-code", {
    key: "packs-test-agent",
    log: quiet,
    spawnSpec: {
      command: "true", args: [], cwd: dir, env: {}, provider: "p", model: "m",
      acpMcpServers: [], memoryPrefacePrefix: prefix,
    },
  });
  assert.equal(adapter.spawnSpec.memoryPrefacePrefix, prefix, "prefix must ride into the adapter");

  const bare = registry.create("acp-claude-code", {
    key: "packs-test-agent",
    log: quiet,
    spawnSpec: { command: "true", args: [], cwd: dir, env: {}, provider: "p", model: "m" },
  });
  assert.equal(bare.spawnSpec.memoryPrefacePrefix, undefined, "absent prefix stays absent");
});
