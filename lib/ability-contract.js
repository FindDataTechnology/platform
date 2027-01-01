// ── Ability contract compilation & evaluation (pure, no IO) ─────────────────
//
// An ability manifest declares skills, MCP dependencies and permissions. The
// runtime compiles those declarations from the resolved mount snapshot and
// checks them against what the host can actually wire (the MCP plan) and what
// the caller grants (permissions). Required MCP missing or granted-but-missing
// permissions are blocking violations; optional MCP gaps stay transparent.

function normalizeAllowTools(value) {
  if (!Array.isArray(value)) return [];
  return [...new Set(value.map((item) => String(item || "").trim()).filter(Boolean))].sort();
}

/** Extract deduplicated MCP + permission declarations from a mount snapshot. */
export function abilityContractDeclarations(snapshot) {
  const mcpByRegistry = new Map();
  const permissions = new Set();
  for (const ability of Array.isArray(snapshot?.abilities) ? snapshot.abilities : []) {
    if (!ability || typeof ability !== "object") continue;
    const source = { abilityId: ability.id, abilityVersion: ability.version };
    for (const server of Array.isArray(ability.mcpServers) ? ability.mcpServers : []) {
      const registryName = typeof server?.registryName === "string" ? server.registryName.trim() : "";
      if (!registryName) continue;
      const existing = mcpByRegistry.get(registryName);
      const allowTools = new Set([...(existing?.allowTools ?? []), ...normalizeAllowTools(server.allowTools)]);
      mcpByRegistry.set(registryName, {
        registryName,
        allowTools: [...allowTools].sort(),
        required: Boolean(existing?.required || server.required === true),
        sources: [...(existing?.sources ?? []), source],
      });
    }
    for (const permission of Array.isArray(ability.permissions) ? ability.permissions : []) {
      const clean = typeof permission === "string" ? permission.trim() : "";
      if (clean) permissions.add(clean);
    }
  }
  return {
    mcpServers: [...mcpByRegistry.values()].sort((a, b) => a.registryName.localeCompare(b.registryName)),
    permissions: [...permissions].sort(),
  };
}

function resolvePlanNames(mcpPlan) {
  const names = new Set();
  const add = (value) => {
    const clean = typeof value === "string" ? value.trim() : "";
    if (clean) names.add(clean);
  };
  if (!mcpPlan || typeof mcpPlan !== "object") return names;
  for (const key of ["resolved", "rows"]) {
    for (const row of Array.isArray(mcpPlan[key]) ? mcpPlan[key] : []) {
      if (!row || typeof row !== "object") continue;
      add(row.name);
      add(row.ref);
      add(row.registryName);
      add(row.server);
    }
  }
  return names;
}

function compactDeclaration(decl, extra = {}) {
  return {
    registryName: decl.registryName,
    required: Boolean(decl.required),
    allowTools: [...decl.allowTools],
    sources: decl.sources.map((source) => ({ ...source })),
    ...extra,
  };
}

/** Evaluate manifest declarations against resolved MCP wiring and granted permissions. */
export function evaluateAbilityContract(snapshot, { mcpPlan = null, grantedPermissions = null } = {}) {
  const declarations = abilityContractDeclarations(snapshot);
  const wiredNames = resolvePlanNames(mcpPlan);
  const requiredMcp = [];
  const optionalMcp = [];
  const resolvedMcp = [];
  const unresolvedMcp = [];
  const violations = [];

  for (const decl of declarations.mcpServers) {
    const wired = wiredNames.has(decl.registryName);
    if (decl.required) requiredMcp.push(compactDeclaration(decl));
    else optionalMcp.push(compactDeclaration(decl));
    if (wired) {
      resolvedMcp.push(compactDeclaration(decl, { resolved: true }));
      continue;
    }
    if (decl.required) {
      const first = decl.sources[0] ?? {};
      unresolvedMcp.push(compactDeclaration(decl, { resolved: false, required: true, reason: "not_in_mcp_plan" }));
      violations.push({
        code: "mcp_unresolved",
        registryName: decl.registryName,
        abilityId: first.abilityId ?? null,
        abilityVersion: first.abilityVersion ?? null,
        required: true,
        message: `required MCP '${decl.registryName}' declared by ${first.abilityId ?? "ability"}@${first.abilityVersion ?? "?"} is not wired in the current MCP plan`,
      });
    } else {
      unresolvedMcp.push(compactDeclaration(decl, { resolved: false, required: false, reason: "optional_not_wired" }));
    }
  }

  const permissionsEvaluated = Array.isArray(grantedPermissions);
  const granted = permissionsEvaluated
    ? [...new Set(grantedPermissions.map((item) => String(item || "").trim()).filter(Boolean))].sort()
    : null;
  const missingPermissions = permissionsEvaluated
    ? declarations.permissions.filter((permission) => !granted.includes(permission))
    : [];
  if (permissionsEvaluated) {
    for (const permission of missingPermissions) {
      violations.push({
        code: "permission_missing",
        permission,
        message: `declared permission '${permission}' is not included in grantedPermissions`,
      });
    }
  }

  return {
    ok: violations.length === 0,
    requiredMcp,
    optionalMcp,
    resolvedMcp,
    unresolvedMcp,
    permissions: declarations.permissions,
    grantedPermissions: granted,
    missingPermissions,
    permissionsEvaluated,
    violations,
  };
}

/** Compact, JSON-safe contract summary for meta/evidence rows. */
export function summarizeAbilityContract(result) {
  if (!result || typeof result !== "object") return null;
  const names = (rows) => (Array.isArray(rows) ? rows.map((row) => (typeof row === "string" ? row : row.registryName)).filter(Boolean) : []);
  return {
    ok: Boolean(result.ok),
    requiredMcp: names(result.requiredMcp),
    optionalMcp: names(result.optionalMcp),
    resolvedMcp: names(result.resolvedMcp),
    unresolvedMcp: names(result.unresolvedMcp),
    permissions: Array.isArray(result.permissions) ? [...result.permissions] : [],
    grantedPermissions: Array.isArray(result.grantedPermissions) ? [...result.grantedPermissions] : null,
    missingPermissions: Array.isArray(result.missingPermissions) ? [...result.missingPermissions] : [],
    permissionsEvaluated: Boolean(result.permissionsEvaluated),
    violations: (Array.isArray(result.violations) ? result.violations : []).map((violation) => ({
      code: violation.code,
      ...(violation.registryName ? { registryName: violation.registryName } : {}),
      ...(violation.permission ? { permission: violation.permission } : {}),
      ...(violation.abilityId ? { abilityId: violation.abilityId } : {}),
      ...(violation.abilityVersion ? { abilityVersion: violation.abilityVersion } : {}),
    })),
  };
}

/** Render a short, secret-free contract status section for the agent prompt. */
export function abilityContractPromptSection(result) {
  if (!result || typeof result !== "object") return "";
  const names = (rows) => (Array.isArray(rows) ? rows.map((row) => (typeof row === "string" ? row : row.registryName)).filter(Boolean) : []);
  const lines = ["## 能力契约状态"];
  const requiredNames = names(result.requiredMcp);
  const requiredResolved = names(result.resolvedMcp).filter((name) => requiredNames.includes(name));
  const missingRequired = names(result.unresolvedMcp).filter((name) => requiredNames.includes(name));
  if (requiredNames.length) {
    lines.push(`- 必需 MCP：已接线 ${requiredResolved.length ? requiredResolved.join("、") : "无"}；缺失 ${missingRequired.length ? missingRequired.join("、") : "无"}`);
  }
  const optionalUnresolved = names(result.unresolvedMcp).filter((name) => !requiredNames.includes(name));
  if (optionalUnresolved.length) {
    lines.push(`- 可选 MCP：未接线 ${optionalUnresolved.join("、")}（相关工具当前不可用，不要假装调用）`);
  }
  if (result.permissionsEvaluated) {
    const missing = Array.isArray(result.missingPermissions) ? result.missingPermissions : [];
    lines.push(`- 权限：已评估声明 ${names2Count(result.permissions)} 项${missing.length ? `，缺少 ${missing.join("、")}` : "，均已授予"}`);
  } else {
    lines.push("- 权限：未评估（宿主未提供 grantedPermissions，按宿主策略执行）");
  }
  if (!result.ok && Array.isArray(result.violations) && result.violations.length) {
    lines.push(`- 阻断原因：${result.violations.map((v) => v.message || v.code).join("；")}`);
  }
  return lines.join("\n");
}

function names2Count(value) {
  return Array.isArray(value) ? value.length : 0;
}