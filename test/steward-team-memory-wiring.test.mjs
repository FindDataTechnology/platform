// ── steward-team-memory-wiring tests ─────────────────────────────────────────
//
// Change: openspec/changes/steward-team-memory-wiring
// Task 1.1 — the pack-level declaration (pack 维度):
//   the 主理人团队 pack and its official seed declare a legal team `memory`
//   block and the MCP servers its five posts run on, and every post's reference
//   resolves to a declared registryName.
//
// What is pinned here, and why each one is not decoration:
//   - LEGALITY: the declaration must clear the shared validators with zero
//     errors. `store.home` may only name a store (an address would let a
//     distributable pack write into someone else's partition); `read.scope`,
//     `read.budget`, `write.authority` and `process.*` come from closed
//     vocabularies.
//   - RESOLUTION: a post may only reference a server the pack itself declares —
//     an unresolved reference is a dangling promise that fails at install time,
//     far from here.
//   - SAME SOURCE: manifest and official seed are two files carrying ONE
//     declaration; drift between them means the seed installs a different team
//     than the published pack.
//   - RED DIRECTION: a deliberately broken declaration must actually be refused.
//     A gate that has never been seen to fail is not a gate.
//
// Task 1.2 extends this file with the runtime bridge (recall/record); the
// declaration section below stays as the pack-level half of the contract.
//
// Run: node --test test/steward-team-memory-wiring.test.mjs

import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, "..");

const MANIFEST_PATH = path.join(root, "packs/facet-steward-team/manifest.json");
const SEED_PATH = path.join(root, "docs/fleet-templates/facet-steward-team.seed.json");
// 能力端点注册表的隔离根：platformMcpObligationRows 会读
// $HOME/.facet/ability-endpoints.json（本机存在，注册着 fd-memory/library）。
// 不注入 home 的话「无令牌 → 一条义务行都不出」在装了注册表的机器上永远为假，
// 而 CI 上没有该文件又会为真——同一条断言两种结论。测试要的是「没有注册表」这一支。
const EMPTY_HOME = fs.mkdtempSync(path.join(os.tmpdir(), "facet-obligations-empty-home-"));

const manifest = JSON.parse(fs.readFileSync(MANIFEST_PATH, "utf8"));
// The seed ships `{{PACK_ID}}` for the casting step to substitute; filling it is
// what the seed-library test does before validating, so do the same here.
const seed = JSON.parse(
  fs.readFileSync(SEED_PATH, "utf8").replace(/\{\{([A-Z_]+)\}\}/g, (_, key) => (key === "PACK_ID" ? "facet-steward-team" : `${key.toLowerCase()}-ref`)),
);

const {
  validateMemoryBlock,
  MEMORY_BUDGET_MIN,
  MEMORY_BUDGET_MAX,
  STORE_HOMES,
  READ_SCOPES,
  WRITE_AUTHORITIES,
  DISTILL_VALUES,
} = await import("../lib/pack-memory.js");
const { validatePackManifest } = await import("../lib/pack-manifest.js");
const { MEMORY_OBLIGATION_NAME } = await import("../facet/cli/acp-obligations.mjs");
// 运行时那一半（1.2）的读写面全在 bridge 里，其余经注入。
const {
  DEFAULT_MEMORY_MCP_URL,
  ROLE_TOKENS_PATH_ENV,
  SHARED_TOKEN_OPT_IN_ENV,
  createMemoryClient,
  formatMemoryContext,
  loadStewardRoleTokens,
  parseJsonRpcBody,
  recallDutyContext,
  recordDutyReport,
  resolveStewardRoleToken,
  roleTokenEnvName,
  stewardMemoryEnvPatch,
  stewardRoleProject,
  stewardRoleTokensPath,
} = await import("../lib/steward-memory-bridge.js");

// The declaration this change specifies, written out rather than read back from
// the file: a test that compares the file to itself proves nothing. Aligned with
// the post-multi-toolkit main: member-home memory + memory/library/zhiyu toolkits.
const EXPECTED_MEMORY = {
  store: { home: "member" },
  read: { scope: "own+shared", budget: 1200 },
  write: { authority: "private" },
  process: { distill: "on" },
};

// fd-memory is the duty round's read AND write face (recall before, record
// after); library/zhiyu are the team's declared knowledge and collaboration tools.
const EXPECTED_MCP = {
  "fd-memory": [
    "memory_query",
    "memory_recent",
    "memory_read_page",
    "memory_overview",
    "memory_handoff_list",
    "memory_write_page",
    "memory_handoff_begin",
    "memory_handoff_accept",
  ],
  "library": ["list_library", "search_library", "read_document", "fetch_document_file"],
  "zhiyu-manager": [
    "zhiyu_rooms_read",
    "zhiyu_room_read",
    "zhiyu_notices_read",
    "zhiyu_propose_create_room",
    "zhiyu_propose_invite",
    "zhiyu_propose_update_room",
    "zhiyu_propose_end_room",
  ],
  "fleet": [
    "report_status",
    "escalate",
    "dispatch_post",
    "decision_queue",
    "decision_resolve",
    "decision_escalate_to_owner",
  ],
  "steward": ["steward_profile_read", "steward_remember", "steward_market_search"],
};

const EXPECTED_TOOLKITS = {
  memory: ["fd-memory"],
  library: ["library"],
  zhiyu: ["zhiyu-manager"],
  fleet: ["fleet"],
  steward: ["steward"],
};

// The role split is in skills + toolkit membership: steward runs the fleet
// coordination surface, scout runs market search, and every post gets the
// shared memory/library/zhiyu bundles.
const EXPECTED_AGENT_TOOLKITS = {
  steward: ["memory", "library", "zhiyu", "fleet", "steward"],
  scout: ["memory", "library", "zhiyu", "steward"],
  planner: ["memory", "library", "zhiyu"],
  strategist: ["memory", "library", "zhiyu"],
  scribe: ["memory", "library", "zhiyu"],
};

const DOCS = [
  ["manifest", manifest],
  ["seed", seed],
];

const clone = (doc) => JSON.parse(JSON.stringify(doc));

// ── A1: the memory declaration is legal on both files ────────────────────────

test("A1 memory: both files declare the specified four axes + process block", () => {
  for (const [label, doc] of DOCS) {
    assert.deepEqual(doc.memory, EXPECTED_MEMORY, `${label}: memory block is the specified one`);
  }
});

test("A1 memory: the declaration clears validateMemoryBlock with zero errors", () => {
  for (const [label, doc] of DOCS) {
    assert.deepEqual(validateMemoryBlock(doc.memory, "memory"), [], `${label}: zero memory errors`);
  }
  // Spot-check that the values come from the closed vocabularies — a renamed
  // enum would otherwise fail only deep inside the validator.
  const { memory } = manifest;
  assert.ok(STORE_HOMES.includes(memory.store.home), "store.home is a real store");
  assert.ok(READ_SCOPES.includes(memory.read.scope), "read.scope is an executable scope");
  assert.ok(WRITE_AUTHORITIES.includes(memory.write.authority), "write.authority is a real authority");
  assert.ok(DISTILL_VALUES.includes(memory.process.distill), "process.distill is a real switch");
  assert.ok(
    Number.isInteger(memory.read.budget) && memory.read.budget >= MEMORY_BUDGET_MIN && memory.read.budget <= MEMORY_BUDGET_MAX,
    `read.budget ${memory.read.budget} sits inside ${MEMORY_BUDGET_MIN}..${MEMORY_BUDGET_MAX}`,
  );
});

test("A1 memory: the whole manifest and seed validate clean through the publish gate", () => {
  for (const [label, doc] of DOCS) {
    assert.deepEqual(validatePackManifest(clone(doc)), [], `${label}: validatePackManifest returns no errors`);
  }
});

// ── A2: the MCP declarations exist and every post resolves ───────────────────

test("A2 mcpServers: both files declare exactly the five servers with their tool leaves", () => {
  for (const [label, doc] of DOCS) {
    const byName = new Map((doc.mcpServers ?? []).map((m) => [m.registryName, m]));
    assert.deepEqual([...byName.keys()].sort(), Object.keys(EXPECTED_MCP).sort(), `${label}: exactly the five servers`);
    for (const [name, tools] of Object.entries(EXPECTED_MCP)) {
      assert.deepEqual(byName.get(name).allowTools, tools, `${label}: ${name} narrows to its leaves`);
    }
  }
});

test("A2 mcpServers: the memory reference names the server the ACP obligation gate mounts", () => {
  // If these two names drift apart the declaration resolves to a server the
  // runtime never mounts — a wired:false that looks like a config choice.
  const declared = (manifest.mcpServers ?? []).map((m) => m.registryName);
  assert.ok(declared.includes(MEMORY_OBLIGATION_NAME), `declares '${MEMORY_OBLIGATION_NAME}' (the obligation gate's name)`);
});

test("A2 mcpServers: the memory reference carries the leaves the duty round needs", () => {
  const memory = (manifest.mcpServers ?? []).find((m) => m.registryName === MEMORY_OBLIGATION_NAME);
  for (const leaf of ["memory_query", "memory_recent", "memory_write_page"]) {
    assert.ok(memory.allowTools.includes(leaf), `fd-memory allows '${leaf}' (recall + record path)`);
  }
  const library = (manifest.mcpServers ?? []).find((m) => m.registryName === "library");
  for (const leaf of ["list_library", "search_library", "read_document"]) {
    assert.ok(library.allowTools.includes(leaf), `library allows '${leaf}' (the knowledge lookup)`);
  }
});

test("A2 toolkits: every declared toolkit narrows to a declared server, every post resolves", () => {
  for (const [label, doc] of DOCS) {
    const declaredMcp = new Set((doc.mcpServers ?? []).map((m) => m.registryName));
    const toolkitByName = new Map((doc.toolkits ?? []).map((t) => [t.id, t]));
    assert.deepEqual([...toolkitByName.keys()].sort(), Object.keys(EXPECTED_TOOLKITS).sort(), `${label}: toolkit ids`);
    for (const [id, mcpIds] of Object.entries(EXPECTED_TOOLKITS)) {
      assert.deepEqual(toolkitByName.get(id).mcpServers, mcpIds, `${label}: toolkit ${id} narrows to ${mcpIds.join(",")}`);
      for (const m of mcpIds) {
        assert.ok(declaredMcp.has(m), `${label}: toolkit ${id} reference '${m}' resolves to a declared registryName`);
      }
    }
    assert.deepEqual(
      doc.agents.map((a) => a.id).sort(),
      Object.keys(EXPECTED_AGENT_TOOLKITS).sort(),
      `${label}: five posts, the same five ids`,
    );
    for (const agent of doc.agents) {
      assert.deepEqual(agent.resources?.toolkits, EXPECTED_AGENT_TOOLKITS[agent.id], `${label}: ${agent.id} carries the specified toolkit references`);
      for (const ref of agent.resources.toolkits) {
        assert.ok(toolkitByName.has(ref), `${label}: ${agent.id} toolkit reference '${ref}' resolves to a declared toolkit`);
      }
    }
  }
});

// ── A3: manifest and seed are one declaration; the five posts stay passive ────

test("A3 the manifest and the official seed carry the same declaration", () => {
  assert.deepEqual(manifest.memory, seed.memory, "memory blocks identical");
  assert.deepEqual(manifest.mcpServers, seed.mcpServers, "mcpServers identical");
  assert.deepEqual(manifest.toolkits, seed.toolkits, "toolkits identical");
  assert.deepEqual(
    manifest.agents.map((a) => [a.id, a.resources?.toolkits]),
    seed.agents.map((a) => [a.id, a.resources?.toolkits]),
    "per-post toolkit lists identical",
  );
});

test("A3 five posts, still passive, capability matrix unchanged", () => {
  assert.equal(manifest.agents.length, 5, "five posts");
  for (const agent of manifest.agents) {
    assert.equal(agent.cadence, undefined, `${agent.id} has no cadence — the team wakes when called`);
    // Wiring memory must not turn a post into something else: the serving
    // protocol and the capability ids stay what they were.
    assert.equal(agent.serving?.protocol, "a2a", `${agent.id} still serves a2a`);
    const ids = (agent.serving?.card?.skills ?? []).map((s) => s.id);
    for (const id of ids) assert.match(id, /^watch\./, `${agent.id} only declares watch.* capabilities (got ${id})`);
  }
});

// ── A4: the gate has teeth (red direction on the real file shape) ────────────

test("A4 a broken memory declaration is refused, code by code", () => {
  const cases = [
    ["store.home names an address (a pack may only name a store)", (m) => { m.memory.store.home = "/var/lib/fd-memory"; }, "store_home_addressed"],
    ["read.scope names a scope no reader executes", (m) => { m.memory.read.scope = "own"; }, "read_scope_unexecutable"],
    ["read.budget is above the service's clamp", (m) => { m.memory.read.budget = 5000; }, "read_budget_invalid"],
    ["schema.key_by is outside the closed vocabulary", (m) => { m.memory.schema = { key_by: "task" }; }, "schema_key_by_invalid"],
    ["process.distill is not a known switch", (m) => { m.memory.process.distill = "sometimes"; }, "process_distill_invalid"],
  ];
  for (const [what, mutate, code] of cases) {
    const broken = clone(manifest);
    mutate(broken);
    const codes = validatePackManifest(broken).map((e) => e.code);
    assert.ok(codes.includes(code), `${what} → expected '${code}', got ${JSON.stringify(codes)}`);
  }
});

test("A4 a dangling toolkit/MCP reference is refused", () => {
  const broken = clone(manifest);
  broken.agents[0].resources.toolkits = ["fd-unknown"];
  const errors = validatePackManifest(broken);
  assert.ok(
    errors.some((e) => /declares toolkit 'fd-unknown' in resources\.toolkits/.test(e.error)),
    `expected a dangling-toolkit refusal, got ${JSON.stringify(errors.map((e) => e.error))}`,
  );

  // Dropping the server declaration while a toolkit still references it is the
  // same failure seen from the other side.
  const orphaned = clone(manifest);
  orphaned.mcpServers = orphaned.mcpServers.filter((m) => m.registryName !== MEMORY_OBLIGATION_NAME);
  const orphanErrors = validatePackManifest(orphaned);
  assert.ok(orphanErrors.length > 0, "removing a server still selected by a toolkit must be refused");
  assert.ok(
    orphanErrors.some((e) => /fd-memory|memory/.test(`${e.code ?? ""} ${e.error ?? ""}`)),
    `expected orphaned-reference refusal naming fd-memory, got ${JSON.stringify(orphanErrors.map((e) => e.error))}`,
  );
});

// ── 1.2 adds the runtime bridge (recall / record / token injection) below ─────
// ══════════════════════════════════════════════════════════════════════════════
// 运行时那一半（plan task 1.2）：解令牌 → 轮前 recall → 轮后 record
//
// 全部离线：fetch 是注入的假 MCP server，令牌文件写在临时目录里。这里判的是
// 「请求长什么样、降级长什么样」，不是「服务端语义对不对」——后者要真服务，
// 不在单测里做。
// ══════════════════════════════════════════════════════════════════════════════

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "steward-mem-"));
process.on("exit", () => { try { fs.rmSync(tmp, { recursive: true, force: true }); } catch { /* best effort */ } });

function writeTokenFile(doc, name = "role-tokens.json") {
  const file = path.join(tmp, name);
  fs.writeFileSync(file, `${JSON.stringify(doc, null, 2)}\n`, { mode: 0o600 });
  return file;
}

/**
 * 假 MCP server。按 JSON-RPC method / tool 名回包，并把每次请求记下来。
 * `replies[tool]` 返回一个 value（序列化进 content[0].text）、一个 Error（抛，
 * 模拟网络失败）或 `{__isError, error}`（模拟工具级错误）。
 */
function fakeMcp(replies = {}) {
  const calls = [];
  const fetchImpl = async (url, init) => {
    const body = JSON.parse(init.body);
    calls.push({
      url,
      headers: init.headers,
      method: body.method,
      name: body.params?.name ?? null,
      args: body.params?.arguments ?? null,
      id: body.id,
    });
    const sid = { get: (k) => (String(k).toLowerCase() === "mcp-session-id" ? "sess-1" : null) };
    if (body.method === "initialize") {
      return {
        ok: true,
        status: 200,
        headers: sid,
        text: async () => JSON.stringify({ jsonrpc: "2.0", id: body.id, result: { protocolVersion: "2025-03-26", capabilities: { tools: {} } } }),
      };
    }
    const handler = replies[body.params?.name];
    if (!handler) return { ok: false, status: 404, headers: sid, text: async () => "not found" };
    const out = handler(body.params?.arguments ?? {});
    if (out instanceof Error) throw out;
    if (out && out.__isError) {
      return {
        ok: true,
        status: 200,
        headers: sid,
        text: async () => JSON.stringify({ jsonrpc: "2.0", id: body.id, result: { content: [{ type: "text", text: JSON.stringify({ error: out.error }) }], isError: true } }),
      };
    }
    const text = typeof out === "string" ? out : JSON.stringify(out);
    return {
      ok: true,
      status: 200,
      headers: sid,
      text: async () => JSON.stringify({ jsonrpc: "2.0", id: body.id, result: { content: [{ type: "text", text }] } }),
    };
  };
  fetchImpl.calls = calls;
  return fetchImpl;
}

test("1.2 token: role env → role-tokens.json → null; the shared tenant token is never taken unasked", () => {
  const file = writeTokenFile({
    pack: "facet-steward-team",
    roles: {
      planner: { project: "d/facet-steward-team/planner", token: "tok-file" },
      scribe: { token: "tok-scribe" },
    },
  });
  const base = { [ROLE_TOKENS_PATH_ENV]: file };
  assert.equal(roleTokenEnvName("planner"), "STEWARD_ROLE_TOKEN_PLANNER");
  assert.equal(stewardRoleProject("planner"), "d/facet-steward-team/planner");
  assert.equal(stewardRoleTokensPath({ env: {}, home: "/h" }), path.join("/h", ".facet", "steward-duty", "role-tokens.json"));

  const fromEnv = resolveStewardRoleToken({ role: "planner", env: { ...base, STEWARD_ROLE_TOKEN_PLANNER: "tok-env" } });
  assert.deepEqual(
    { token: fromEnv.token, source: fromEnv.source, project: fromEnv.project, shared: fromEnv.shared },
    { token: "tok-env", source: "role-env", project: "d/facet-steward-team/planner", shared: false },
    "岗位 env 令牌压过文件",
  );

  const fromFile = resolveStewardRoleToken({ role: "planner", env: base });
  assert.equal(fromFile.token, "tok-file");
  assert.equal(fromFile.source, "role-file");

  // 文件里没写 project 的岗位回落到命名约定——命名空间是设计钉死的，不是空。
  assert.equal(resolveStewardRoleToken({ role: "scribe", env: base }).project, "d/facet-steward-team/scribe");

  // 共享租户令牌不主动当岗位身份：那会让五个岗位的写入混成一个身份。
  assert.equal(resolveStewardRoleToken({ role: "strategist", env: { ...base, FACET_MEMORY_TOKEN: "tenant" } }), null);
  const shared = resolveStewardRoleToken({
    role: "strategist",
    env: { ...base, FACET_MEMORY_TOKEN: "tenant", [SHARED_TOKEN_OPT_IN_ENV]: "1" },
  });
  assert.equal(shared.source, "shared-env");
  assert.equal(shared.shared, true);
  assert.equal(shared.token, "tenant");

  assert.equal(resolveStewardRoleToken({ role: "nobody", env: base }), null);
  assert.equal(resolveStewardRoleToken({ role: "", env: base }), null);

  // 缺文件不是崩溃：load 给出可判的原因，resolve 给 null。
  const missingPath = path.join(tmp, "nope.json");
  const missing = loadStewardRoleTokens({ env: { [ROLE_TOKENS_PATH_ENV]: missingPath } });
  assert.equal(missing.doc, null);
  assert.equal(missing.error, "role-tokens-file-missing");
  assert.equal(resolveStewardRoleToken({ role: "planner", env: { [ROLE_TOKENS_PATH_ENV]: missingPath } }), null);

  // 坏 JSON 与缺文件是两件事，reason 要分得开。
  const broken = path.join(tmp, "broken.json");
  fs.writeFileSync(broken, "{not json");
  assert.match(loadStewardRoleTokens({ env: { [ROLE_TOKENS_PATH_ENV]: broken } }).error, /^role-tokens-unreadable/);
});

test("1.2 recall: two fd-memory legs as real JSON-RPC (bearer + session), deduped by path", async () => {
  const fetchImpl = fakeMcp({
    memory_query: () => ({
      results: [
        { path: "notes/aaaa1111", title: "值守 tide-watch healthy", snippet: "泵心跳正常" },
        { path: "notes/bbbb2222", title: "值守 tide-watch issue", snippet: "磁盘 1.1GiB" },
      ],
      total: 2,
      truncated: false,
    }),
    memory_recent: () => ({
      pages: [
        { path: "notes/bbbb2222", title: "值守 tide-watch issue", snippet: "磁盘 1.1GiB" },
        { path: "notes/cccc3333", title: "值守 tide-watch healthy", snippet: "泵心跳 30s" },
      ],
      observations: [],
      total: 2,
      truncated: false,
    }),
  });

  const out = await recallDutyContext({ duty: "tide-watch", role: "planner", token: "tok-planner", fetchImpl, env: {} });
  assert.deepEqual(
    out.memories.map((m) => m.path),
    ["notes/aaaa1111", "notes/bbbb2222", "notes/cccc3333"],
    "两腿结果按 path 去重（bbbb2222 出现两次，只留一条）",
  );

  const init = fetchImpl.calls[0];
  assert.equal(init.method, "initialize", "先握手再 tools/call");
  assert.equal(init.url, DEFAULT_MEMORY_MCP_URL);
  assert.equal(init.headers.authorization, "Bearer tok-planner", "岗位令牌走 bearer，不进 body");

  const query = fetchImpl.calls.find((c) => c.name === "memory_query");
  assert.ok(query, "memory_query 发了");
  assert.match(query.args.q, /tide-watch/);
  assert.match(query.args.q, /planner/);
  assert.ok(query.args.limit > 0);
  assert.equal(query.headers["mcp-session-id"], "sess-1", "握手拿到的 session 带在后续请求上");

  const recent = fetchImpl.calls.find((c) => c.name === "memory_recent");
  assert.deepEqual(recent.args.filter, { metadata: { kind: "steward-duty" } }, "recent 腿只看值守页，不把别人的页当自述");

  // 知库没有 HTTP 检索面：如实记 skipped，不假装查过。
  assert.ok(out.skipped.some((s) => s.source === "fd-knowledge" && s.reason === "no-knowledge-client"));
});

test("1.2 recall: unreachable / tool error / no token all degrade to skipped, never throw", async () => {
  const boom = await recallDutyContext({
    duty: "tide-watch",
    role: "planner",
    token: "t",
    fetchImpl: async () => { throw new Error("ECONNREFUSED"); },
  });
  assert.deepEqual(boom.memories, []);
  assert.ok(boom.skipped.some((s) => s.reason === "memory-unreachable"));
  assert.ok(boom.skipped.some((s) => /ECONNREFUSED/.test(String(s.detail))));

  const toolErr = fakeMcp({ memory_query: () => ({ __isError: true, error: "forbidden_project" }) });
  const errOut = await recallDutyContext({ duty: "tide-watch", role: "planner", token: "t", fetchImpl: toolErr });
  assert.ok(errOut.skipped.some((s) => s.reason === "memory-tool-error" && /forbidden_project/.test(s.detail)));

  const noTokenFetch = fakeMcp({});
  const noToken = await recallDutyContext({ duty: "tide-watch", role: "planner", token: "", fetchImpl: noTokenFetch });
  assert.equal(noTokenFetch.calls.length, 0, "无令牌一个请求都不发");
  assert.deepEqual(noToken.skipped[0], { source: "fd-memory", reason: "no-role-token" });

  // SSE 也是合法 body（多数 MCP server 这么回），不能因此判成不可达。
  assert.equal(parseJsonRpcBody('event: message\ndata: {"jsonrpc":"2.0","id":7,"result":{"content":[]}}\n\n').id, 7);
});

test("1.2 format: bounded block; nothing recalled yields the empty string (no fake 'empty memory' section)", () => {
  assert.equal(formatMemoryContext({ memories: [], knowledge: [] }, 1200), "");

  const memories = Array.from({ length: 40 }, (_, i) => ({
    title: `值守结论 ${i}`,
    path: `notes/p${i}`,
    snippet: "x".repeat(80),
  }));
  const block = formatMemoryContext({ memories }, 400);
  assert.match(block, /^### 值守记忆/);
  assert.ok(block.length <= 400 + 40, `block stays near the budget (${block.length})`);
  assert.match(block, /截断/, "截断要自报，读者才知道还有更多");

  const both = formatMemoryContext(
    { memories: [{ title: "t", path: "p", snippet: "s" }], knowledge: [{ title: "k doc", path: "docs/k.md", snippet: "知库摘要" }] },
    1200,
  );
  assert.match(both, /### 知库条目/);
  assert.ok(both.length < 1200);
});

test("1.2 record: only validated healthy|issue writes; unknown/invalid never reach the server", async () => {
  const fetchImpl = fakeMcp({ memory_write_page: () => ({ path: "notes/eeee5555", source: "d/facet-steward-team/planner" }) });
  const reportPath = "/tmp/reports/20261224-0033-tide-watch-issue.json";

  for (const [label, report] of [
    ["unknown is not a conclusion", { status: "unknown", validated: true, summary: "读不到台账" }],
    ["contract not validated", { status: "invalid", validated: false, summary: "契约破坏" }],
    ["healthy but unvalidated", { status: "healthy", validated: false, summary: "x" }],
  ]) {
    const res = await recordDutyReport({ duty: "tide-watch", role: "planner", token: "t", fetchImpl, report, reportPath });
    assert.equal(res.written, false, label);
    assert.ok(res.skipped.some((s) => s.reason === "not-recordable"), label);
  }
  assert.equal(fetchImpl.calls.length, 0, "不写就不发包——尤其不能把 unknown 归档成结论");

  const ok = await recordDutyReport({
    duty: "tide-watch",
    role: "planner",
    token: "tok-planner",
    fetchImpl,
    report: {
      status: "issue",
      validated: true,
      summary: "泵心跳 16 分钟未更新",
      changes: ["磁盘可用降到 1.1GiB"],
      evidence: [{ command: "read pump.heartbeat", result: "age=960000ms" }],
    },
    reportPath,
    now: Date.UTC(2026, 11, 24, 0, 33, 5),
  });
  assert.equal(ok.written, true);
  assert.equal(ok.page, "notes/eeee5555", "页码原样带回来，报告才能互相指向");

  const call = fetchImpl.calls.find((c) => c.name === "memory_write_page");
  assert.ok(call.args.title.includes("tide-watch") && call.args.title.includes("issue"), "标题含 duty + 判词");
  assert.match(call.args.title, /\d{8}-\d{6}/, "标题含 stamp");
  assert.equal(call.args.type, "note", "type 是归档车道（note|reference），不是分类");
  assert.equal(call.args.metadata.kind, "steward-duty", "recent 腿按这个键找回值守页");
  assert.equal(call.args.metadata.report_path, reportPath);
  assert.equal(call.args.metadata.role, "planner");
  assert.match(call.args.body, /泵心跳 16 分钟未更新/);
  assert.match(call.args.body, /read pump\.heartbeat/);
  assert.ok(call.args.body.includes(reportPath), "正文指向报告文件");
  assert.ok(call.args.tags.length <= 5, "tags 上限 5（类型定义的约束）");

  // 写失败：不抛、不翻判词，只留 skipped。
  const failing = await recordDutyReport({
    duty: "tide-watch",
    role: "planner",
    token: "t",
    fetchImpl: async () => { throw new Error("boom"); },
    report: { status: "healthy", validated: true, summary: "ok" },
    reportPath,
  });
  assert.equal(failing.written, false);
  assert.equal(failing.skipped[0].reason, "memory-unreachable");
});

test("1.2 env: 令牌进 env 后 acp-obligations 才挂得上 fd-memory + library", async () => {
  const { platformMcpObligationRows } = await import("../facet/cli/acp-obligations.mjs");

  const patch = stewardMemoryEnvPatch({ harness: "doubao", token: "tok-planner" });
  assert.deepEqual(patch, { FACET_MEMORY_TOKEN: "tok-planner", YONGYI_TOKEN_DOUBAO: "tok-planner" });
  assert.deepEqual(stewardMemoryEnvPatch({ harness: "doubao", token: "" }), {}, "无令牌 → env 一个字节不动");
  assert.deepEqual(stewardMemoryEnvPatch({ harness: "claude-code", token: "t" }), {
    FACET_MEMORY_TOKEN: "t",
    YONGYI_TOKEN_CLAUDE_CODE: "t",
  });

  const rows = platformMcpObligationRows({ harness: "doubao", env: { ...patch }, exists: (p) => !String(p).startsWith(EMPTY_HOME), home: EMPTY_HOME });
  assert.ok(rows.wired.includes("fd-memory"), "永忆义务行挂上");
  assert.ok(rows.wired.includes("library"), "知库义务行挂上");
  assert.ok(rows.httpRows.some((r) => r.headers.some((h) => h.value === "Bearer tok-planner")));

  // 同一份 env 里没有令牌时，义务行一条都不出（门是令牌，不是声明）。
  // home 必须显式注入一个空目录：不注入就会读到跑测试那台机器的
  // ~/.facet/ability-endpoints.json（本机有这个文件、CI 上没有），
  // 于是同一条断言在本地与 CI 给出不同结论。
  const none = platformMcpObligationRows({ harness: "doubao", env: {}, exists: (p) => !String(p).startsWith(EMPTY_HOME), home: EMPTY_HOME });
  assert.deepEqual(none.wired, []);
  assert.deepEqual(none.skipped, [{ name: "obligations", reason: "no-role-token" }]);
});

test("1.2 client: 注入的 fetch 就是全部网络面（createMemoryClient 无隐式全局依赖）", async () => {
  const fetchImpl = fakeMcp({ memory_query: () => ({ results: [], total: 0, truncated: false }) });
  const client = createMemoryClient({ url: "http://example.invalid/mcp", token: "t", fetchImpl });
  const res = await client.call("memory_query", { q: "x", limit: 3 });
  assert.equal(res.ok, true);
  assert.deepEqual(res.value, { results: [], total: 0, truncated: false });
  assert.equal(fetchImpl.calls[1].url, "http://example.invalid/mcp");
  assert.equal(fetchImpl.calls[1].method, "tools/call");
});
