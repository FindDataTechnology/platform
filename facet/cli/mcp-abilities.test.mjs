// Ability/mode mount policy tests. Run: node --test facet/cli/mcp-abilities.test.mjs
import test from "node:test";
import assert from "node:assert/strict";
import {
  ABILITY_PLAN_SCHEMA,
  CONTROL_CORE_TOOLS,
  abilityGatewayRow,
  buildChatAbilityPlan,
  formatAbilityMount,
  parseAbilityId,
  resolveChatMode,
} from "./mcp-abilities.mjs";
import { parseCoreAllowTools, runCoreMcpTool } from "./core-mcp.mjs";
import { effectiveMcpSurface, effectiveMcpTools } from "../../lib/pack-manifest.js";
import { packMcpPlan } from "./facet.js";

test("mode resolution: auto = pack ? solo : coordinator; explicit wins", () => {
  assert.deepEqual(resolveChatMode({ mode: "auto", hasPack: false }), { requested: "auto", effective: "coordinator" });
  assert.deepEqual(resolveChatMode({ mode: "auto", hasPack: true }), { requested: "auto", effective: "solo" });
  assert.deepEqual(resolveChatMode({ mode: "solo", hasPack: false }), { requested: "solo", effective: "solo" });
  assert.deepEqual(resolveChatMode({ mode: "coordinator", hasPack: true }), { requested: "coordinator", effective: "coordinator" });
  assert.throws(() => resolveChatMode({ mode: "everything", hasPack: true }), /unknown --mode/);
});

test("coordinator ability plan mounts only the 4 control Core tools", () => {
  const plan = buildChatAbilityPlan({ mode: "coordinator", hasPack: false });
  assert.equal(plan.schema, ABILITY_PLAN_SCHEMA);
  assert.equal(plan.mode, "coordinator");
  assert.deepEqual(plan.grants.core.allowTools, [...CONTROL_CORE_TOOLS]);
  assert.deepEqual(plan.grants.servers, {});
  assert.equal(plan.grants.core.allowTools.includes("facet_core_work_update"), false);
  assert.ok(plan.excluded.includes("platform-obligations"));
});

test("solo ability plan: role-scoped pack grants + platform obligations full unless narrowed", () => {
  const manifest = {
    mcpServers: [
      { registryName: "legal", resolvedEndpoint: "https://mcp.example/legal", allowTools: ["a", "b"] },
      { registryName: "fd-memory", resolvedEndpoint: "https://mcp.example/memory", allowTools: ["memory_query", "memory_write_page"] },
    ],
  };
  const agent = {
    id: "writer",
    resources: {
      mcpServers: ["legal", "fd-memory"],
      mcpTools: { legal: ["a"], "fd-memory": ["memory_query", "memory_handoff_begin"] },
    },
  };
  const plan = buildChatAbilityPlan({ mode: "auto", hasPack: true, manifest, agent });
  assert.equal(plan.mode, "solo");
  assert.deepEqual(plan.grants.servers.legal.allowTools, ["a"]);
  assert.deepEqual(plan.grants.servers["fd-memory"].allowTools, ["memory_query"], "role narrowing intersects with pack allowlist");
  assert.deepEqual(plan.grants.servers.library, { allowTools: null, source: "obligation" });
  assert.equal(plan.grants.core.allowTools, null);
});

test("effectiveMcpSurface keeps full-surface servers (effectiveMcpTools omits them)", () => {
  const manifest = {
    mcpServers: [
      { registryName: "full" },
      { registryName: "narrow", allowTools: ["x", "y"] },
    ],
  };
  const agent = { id: "r", resources: { mcpServers: ["full", "narrow"], mcpTools: { narrow: ["x"] } } };
  assert.deepEqual(effectiveMcpSurface(manifest, agent), [
    { registryName: "full", allowTools: null },
    { registryName: "narrow", allowTools: ["x"] },
  ]);
  assert.deepEqual(effectiveMcpTools(manifest, agent), { narrow: ["x"] });
});

test("abilityGatewayRow builds stdio gateway rows for HTTP and stdio targets", () => {
  const gateway = { available: true, command: "/usr/bin/node", script: "/pkg/mcp-ability-gateway.mjs" };
  const http = abilityGatewayRow({
    name: "legal",
    target: { type: "http", url: "https://mcp.example/legal", headers: [{ name: "Authorization", value: "Bearer tok" }] },
    allowTools: ["a", "b"],
    gateway,
  });
  assert.equal(http.type, "stdio");
  assert.deepEqual(http.env, []);
  assert.deepEqual(http.args.slice(0, 4), ["/pkg/mcp-ability-gateway.mjs", "--allow", "a,b", "--http-url"]);
  assert.ok(http.args.includes("Authorization: Bearer tok"));
  const stdio = abilityGatewayRow({
    name: "library",
    target: { type: "stdio", command: "/usr/bin/node", args: ["/repo/server/library-mcp.js"], env: [{ name: "PLATFORM_PG_URI", value: "postgres://x" }] },
    allowTools: ["search_library"],
    gateway,
  });
  assert.deepEqual(stdio.args.slice(0, 4), ["/pkg/mcp-ability-gateway.mjs", "--allow", "search_library", "--stdio-command"]);
  assert.ok(stdio.args.includes("--stdio-arg"));
  assert.ok(stdio.args.includes("--stdio-env"));
  assert.equal(stdio.args.at(-1), "PLATFORM_PG_URI=postgres://x");
  assert.equal(abilityGatewayRow({ name: "x", target: { type: "http", url: "u" }, allowTools: null, gateway }), null, "no allowlist = no wrapper");
  assert.equal(abilityGatewayRow({ name: "x", target: { type: "http", url: "u" }, allowTools: ["a"], gateway: { available: false } }), null);
});

test("packMcpPlan(coordinator): only facet-core control row; pack/obligation rows absent", () => {
  const plan = packMcpPlan({
    harness: "doubao",
    mcpServers: [{ registryName: "legal", resolvedEndpoint: "https://mcp.example/legal" }],
    bridge: { available: false, command: null },
    obligations: { httpRows: [], stdioRows: [], wired: [], skipped: [] },
    abilityPlan: {
      ...buildChatAbilityPlan({ mode: "coordinator", hasPack: false }),
      control: { pack: "/tmp/pack/manifest.json", harness: "doubao" },
    },
    env: {},
    envFile: "/tmp/facet-core-test-env.json",
    cliPath: "/opt/facet/dist/facet.js",
    nodePath: "/opt/homebrew/bin/node",
  });
  assert.equal(plan.mode, "stdio");
  assert.deepEqual(plan.rows.map((r) => r.name), ["facet-core"]);
  const core = plan.rows[0];
  assert.equal(core.type, "stdio");
  const env = Object.fromEntries(core.env.map((e) => [e.name, e.value]));
  assert.equal(env.FACET_CORE_ENV_FILE, "/tmp/facet-core-test-env.json");
  assert.deepEqual(env.FACET_CORE_ALLOW_TOOLS.split(","), [...CONTROL_CORE_TOOLS]);
  assert.equal(env.FACET_CORE_CONTROL_PACK, "/tmp/pack/manifest.json");
  assert.equal(env.FACET_CORE_CONTROL_HARNESS, "doubao");
  assert.equal(plan.abilities.mode, "coordinator");
  assert.deepEqual(plan.abilities.servers.map((s) => s.name), ["facet-core"]);
  assert.deepEqual(plan.abilities.servers[0].allowTools, [...CONTROL_CORE_TOOLS]);
  assert.ok(plan.abilities.excluded.includes("pack-mcp"));
  assert.equal(plan.unresolved, 0, "filtered pack servers are intentional, not unresolved");
  assert.match(formatAbilityMount(plan.abilities), /facet-core 4 个工具/);
});

test("packMcpPlan(solo): role allowlist wraps external row in gateway; role-excluded server is not mounted", () => {
  const gateway = { available: true, command: "/usr/bin/node", script: "/opt/facet/mcp-ability-gateway.mjs" };
  const manifest = {
    mcpServers: [{ registryName: "legal", resolvedEndpoint: "https://mcp.example/legal", allowTools: ["a", "b"] }],
  };
  const writer = { id: "writer", resources: { mcpServers: ["legal"], mcpTools: { legal: ["a"] } } };
  const plan = packMcpPlan({
    harness: "doubao",
    mcpServers: manifest.mcpServers,
    bridge: { available: false, command: null },
    obligations: { httpRows: [], stdioRows: [], wired: [], skipped: [] },
    abilityPlan: buildChatAbilityPlan({ mode: "solo", hasPack: true, manifest, agent: writer }),
    gateway,
    env: {},
    envFile: "/tmp/facet-core-test-env.json",
    cliPath: "/opt/facet/dist/facet.js",
    nodePath: "/opt/homebrew/bin/node",
  });
  assert.equal(plan.mode, "stdio");
  assert.deepEqual(plan.rows.map((r) => r.name), ["legal", "facet-core"]);
  const legal = plan.rows.find((r) => r.name === "legal");
  assert.equal(legal.command, "/usr/bin/node");
  assert.ok(legal.args.includes("/opt/facet/mcp-ability-gateway.mjs"));
  assert.deepEqual(legal.args.slice(1, 5), ["--allow", "a", "--http-url", "https://mcp.example/legal"]);
  assert.deepEqual(legal.env, []);
  const abilities = plan.abilities.servers.find((s) => s.name === "legal");
  assert.deepEqual(abilities.allowTools, ["a"]);
  assert.equal(abilities.wrapped, true);
  assert.equal(plan.unresolved, 0);

  const excludedAgent = { id: "reviewer", resources: { mcpServers: [] } };
  const excludedPlan = packMcpPlan({
    harness: "doubao",
    mcpServers: manifest.mcpServers,
    bridge: { available: false, command: null },
    obligations: { httpRows: [], stdioRows: [], wired: [], skipped: [] },
    abilityPlan: buildChatAbilityPlan({ mode: "solo", hasPack: true, manifest, agent: excludedAgent }),
    gateway,
    env: {},
    envFile: "/tmp/facet-core-test-env.json",
    cliPath: "/opt/facet/dist/facet.js",
    nodePath: "/opt/homebrew/bin/node",
  });
  assert.deepEqual(excludedPlan.rows.map((r) => r.name), ["facet-core"]);
  assert.ok(excludedPlan.abilities.excluded.includes("legal"));
});

test("packMcpPlan(solo): narrowed library obligation rides library-mcp's native env filter, not a gateway process", () => {
  const gateway = { available: true, command: "/usr/bin/node", script: "/opt/facet/mcp-ability-gateway.mjs" };
  const manifest = {
    mcpServers: [
      { registryName: "library", resolvedEndpoint: "https://mcp.example/library", allowTools: ["list_library", "search_library", "read_document"] },
      { registryName: "fd-memory", resolvedEndpoint: "https://mcp.example/memory", allowTools: ["memory_query", "memory_write_page"] },
    ],
  };
  const steward = {
    id: "steward",
    resources: {
      mcpServers: ["library", "fd-memory"],
      mcpTools: { library: ["search_library", "read_document"], "fd-memory": ["memory_query"] },
    },
  };
  const libraryRow = {
    type: "stdio",
    name: "library",
    command: "/opt/homebrew/bin/node",
    args: ["/repo/server/library-mcp.js"],
    env: [{ name: "PLATFORM_PG_URI", value: "postgres://platform@127.0.0.1:5432/platform" }],
  };
  const memoryRow = { type: "http", name: "fd-memory", url: "http://127.0.0.1:49375/mcp", headers: [{ name: "Authorization", value: "Bearer tok" }] };
  const plan = packMcpPlan({
    harness: "doubao",
    mcpServers: manifest.mcpServers,
    bridge: { available: false, command: null },
    obligations: { httpRows: [memoryRow], stdioRows: [libraryRow], wired: ["library", "fd-memory"], skipped: [] },
    abilityPlan: buildChatAbilityPlan({ mode: "solo", hasPack: true, manifest, agent: steward }),
    gateway,
    env: {},
    envFile: "/tmp/facet-core-test-env.json",
    cliPath: "/opt/facet/dist/facet.js",
    nodePath: "/opt/homebrew/bin/node",
  });
  assert.equal(plan.mode, "stdio");
  const library = plan.rows.find((r) => r.name === "library");
  assert.equal(library.command, "/opt/homebrew/bin/node");
  assert.deepEqual(library.args, ["/repo/server/library-mcp.js"], "library is NOT wrapped in the ability gateway");
  const libEnv = Object.fromEntries(library.env.map((e) => [e.name, e.value]));
  assert.equal(libEnv.FACET_LIBRARY_ALLOW_TOOLS, "search_library,read_document");
  assert.equal(libEnv.PLATFORM_PG_URI, "postgres://platform@127.0.0.1:5432/platform");
  const libAbility = plan.abilities.servers.find((s) => s.name === "library");
  assert.deepEqual(libAbility.allowTools, ["search_library", "read_document"]);
  assert.equal(libAbility.wrapped, false);

  const memory = plan.rows.find((r) => r.name === "fd-memory");
  assert.ok(memory.args.includes("/opt/facet/mcp-ability-gateway.mjs"), "HTTP obligation still goes through the gateway");
  assert.deepEqual(memory.args.slice(1, 5), ["--allow", "memory_query", "--http-url", "http://127.0.0.1:49375/mcp"]);
  assert.equal(plan.abilities.servers.find((s) => s.name === "fd-memory").wrapped, true);
  assert.equal(plan.unresolved, 0);
});

test("facet-core allowlist parser + denial never reaches the CLI runner", async () => {
  assert.equal(parseCoreAllowTools(""), null);
  assert.equal(parseCoreAllowTools("*"), null);
  assert.deepEqual(parseCoreAllowTools("a,b a"), ["a", "b"]);
  let called = false;
  const denied = await runCoreMcpTool({
    name: "facet_core_work_list",
    args: {},
    ctx: { cliRunner: async () => { called = true; return { ok: true, data: {} }; } },
    allowTools: ["facet_core_status"],
  });
  assert.equal(denied.isError, true);
  assert.equal(called, false);
  const parsed = JSON.parse(denied.content[0].text);
  assert.equal(parsed.error.code, "TOOL_NOT_ALLOWED");
  assert.deepEqual(parsed.error.details.allowed, ["facet_core_status"]);
  assert.equal(parseAbilityId("facet-core/facet_core_status").tool, "facet_core_status");
});