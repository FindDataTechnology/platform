// facet/cli/pack-deps.test.mjs — `facet pack deps` 的基座归类是纯函数，直接测逻辑。
// Run: node --test facet/cli/pack-deps.test.mjs
import test from "node:test";
import assert from "node:assert/strict";
import { buildDependencyReport, infraVerdict, detectSkillCycles, DEP_KIND } from "./pack-deps.mjs";

test("纯技能包：不需要任何基座", () => {
  const r = buildDependencyReport({
    skills: [{ name: "a", description: "x" }, { name: "b", dependencies: ["a"] }],
  });
  assert.equal(r.mcpServers.length, 0);
  assert.equal(r.infra.pureSkills, true);
  assert.equal(r.infra.needsBase, false);
  assert.equal(infraVerdict(r.infra), "pure-skills");
});

test("远端工具面：需要调用键/进组，但不要求客户起本地服务", () => {
  const r = buildDependencyReport({
    skills: [],
    mcpServers: [
      {
        registryName: "fd-paper-trading",
        requiredGroup: "wire-customers",
        allowTools: ["place_order"],
        resolvedKind: "server",
        resolvedEndpoint: "https://mcp.finddatatech.cloud/fd-paper-trading/mcp",
      },
    ],
  });
  assert.equal(r.infra.remote.length, 1);
  assert.equal(r.infra.local.length, 0);
  assert.equal(r.infra.needsBase, false);
  assert.deepEqual(r.groups, ["wire-customers"]);
  assert.equal(infraVerdict(r.infra), "remote-only");
});

test("平台内建服务：needsBase 为真（永忆/主理人这类 MCP 由平台进程提供）", () => {
  const r = buildDependencyReport({
    mcpServers: [
      { registryName: "fd-memory", resolvedKind: "builtin-local" },
      { registryName: "steward", resolvedKind: "builtin-local" },
      { registryName: "fd-quant", resolvedKind: "server" },
    ],
  });
  assert.equal(r.infra.local.length, 2);
  assert.equal(r.infra.remote.length, 1);
  assert.equal(r.infra.needsBase, true);
  assert.equal(infraVerdict(r.infra), "needs-local-base");
  assert.equal(r.mcpServers[0].class, DEP_KIND.local);
});

test("解析不出来就标 unknown，不猜成远端", () => {
  const r = buildDependencyReport({ mcpServers: [{ registryName: "x", resolvedKind: "unresolved" }] });
  assert.equal(r.infra.unknown.length, 1);
  assert.equal(r.infra.remote.length, 0);
  assert.equal(r.infra.needsBase, false);
  assert.equal(infraVerdict(r.infra), "verify-unknown");
});

test("技能依赖环能被检出", () => {
  const cycles = detectSkillCycles([
    { name: "a", dependencies: ["b"] },
    { name: "b", dependencies: ["a"] },
  ]);
  assert.ok(cycles.length >= 1);
  assert.deepEqual(cycles[0], ["a", "b", "a"]);
});
