import test from "node:test";
import assert from "node:assert/strict";
import {
  abilityContractDeclarations,
  abilityContractPromptSection,
  evaluateAbilityContract,
} from "./ability-contract.js";

function snapshot(servers = [], permissions = []) {
  return {
    schema: "ability-mount/1",
    digest: "mount-digest",
    abilities: [
      {
        id: "legal-research",
        version: "1.0.0",
        digest: "ability-digest",
        mcpServers: servers,
        permissions,
        skills: [{ name: "research", content: "BODY" }],
      },
    ],
  };
}

test("abilityContractDeclarations dedupes MCP and permissions across abilities", () => {
  const decl = abilityContractDeclarations({
    schema: "ability-mount/1",
    abilities: [
      { id: "a", version: "1.0.0", mcpServers: [{ registryName: "legal-search", allowTools: ["search", "verify"] }, { registryName: "optional-tool" }], permissions: ["legal:read", "web:search"] },
      { id: "b", version: "2.0.0", mcpServers: [{ registryName: "legal-search", allowTools: ["search"], required: true }], permissions: ["legal:read"] },
    ],
  });
  assert.equal(decl.mcpServers.length, 2);
  const legal = decl.mcpServers.find((s) => s.registryName === "legal-search");
  assert.equal(legal.required, true);
  assert.deepEqual(legal.allowTools, ["search", "verify"]);
  assert.deepEqual(legal.sources.map((s) => `${s.abilityId}@${s.abilityVersion}`), ["a@1.0.0", "b@2.0.0"]);
  assert.deepEqual(decl.mcpServers.find((s) => s.registryName === "optional-tool").required, false);
  assert.deepEqual(decl.permissions, ["legal:read", "web:search"]);
});

test("required MCP missing is a blocking violation; resolved plan passes", () => {
  const snap = snapshot([{ registryName: "legal-search", required: true }]);
  const missing = evaluateAbilityContract(snap, { mcpPlan: { resolved: [], rows: [] } });
  assert.equal(missing.ok, false);
  assert.equal(missing.unresolvedMcp[0].registryName, "legal-search");
  assert.equal(missing.violations[0].code, "mcp_unresolved");
  assert.equal(missing.violations[0].abilityId, "legal-research");
  assert.equal(missing.permissionsEvaluated, false);
  assert.deepEqual(missing.missingPermissions, []);

  const wired = evaluateAbilityContract(snap, { mcpPlan: { resolved: [{ name: "legal-search", transport: "http" }], rows: [] } });
  assert.equal(wired.ok, true);
  assert.deepEqual(wired.resolvedMcp.map((s) => s.registryName), ["legal-search"]);
  assert.equal(wired.unresolvedMcp.length, 0);
  assert.match(abilityContractPromptSection(wired), /必需 MCP：已接线 legal-search/);
});

test("optional MCP unresolved does not block but is reported in prompt", () => {
  const snap = snapshot([{ registryName: "optional-tool" }, { registryName: "legal-search", required: true }]);
  const result = evaluateAbilityContract(snap, { mcpPlan: { resolved: [{ ref: "legal-search" }] } });
  assert.equal(result.ok, true);
  assert.deepEqual(result.unresolvedMcp.map((s) => s.registryName), ["optional-tool"]);
  assert.equal(result.unresolvedMcp[0].required, false);
  const prompt = abilityContractPromptSection(result);
  assert.match(prompt, /可选 MCP：未接线 optional-tool/);
  assert.match(prompt, /不要假装调用/);
});

test("permissions are evaluated only when grantedPermissions is provided", () => {
  const snap = snapshot([], ["legal:read", "web:search"]);
  const unevaluated = evaluateAbilityContract(snap);
  assert.equal(unevaluated.ok, true);
  assert.equal(unevaluated.permissionsEvaluated, false);
  assert.equal(unevaluated.grantedPermissions, null);
  assert.match(abilityContractPromptSection(unevaluated), /权限：未评估/);

  const denied = evaluateAbilityContract(snap, { grantedPermissions: ["legal:read"] });
  assert.equal(denied.ok, false);
  assert.equal(denied.permissionsEvaluated, true);
  assert.deepEqual(denied.missingPermissions, ["web:search"]);
  assert.equal(denied.violations[0].code, "permission_missing");
  assert.match(abilityContractPromptSection(denied), /缺少 web:search/);

  const granted = evaluateAbilityContract(snap, { grantedPermissions: ["legal:read", "web:search", "extra"] });
  assert.equal(granted.ok, true);
  assert.deepEqual(granted.missingPermissions, []);
  assert.match(abilityContractPromptSection(granted), /均已授予/);
});