// ── 岗位继承与「只许收窄」校验（agent-rbac us-rbac-role-inheritance）─────────
//
// 规则一句话：团队授一次权，岗位缺省继承；岗位一旦写了自己的声明，它只能是
// 团队授权的一个**子集** —— 可以少，不能多，不能换。
//
// 两条路各管一半：
//   · 运行期收窄：lib/rbac-decision.js 的 evaluate() 见到岗位声明就按允许清单判
//     （声明里没有的拒），声明删光即回到团队继承。
//   · 保存期拒收：本文件 validateRoleDeclaration() 在策略落库前对拍「岗位声明 ⊆
//     团队授权」，超出的条目逐条点名（us-rbac-role-inheritance A2：不静默截断）。
//
// 纯函数，无 DB / 无 env —— 与 rbac-decision.js 同一条纪律。

/** 岗位策略的规范 id（带团队前缀，免得同名岗位跨团队串味）。 */
export function rolePrincipalId(teamId, roleId) {
  return `${teamId}:${roleId}`;
}

/** 从一条岗位策略里还原 { teamId, roleId }；不带团队前缀时 teamId 为 null。 */
export function parseRolePrincipalId(id) {
  if (typeof id !== "string" || !id) return { teamId: null, roleId: null };
  const i = id.indexOf(":");
  if (i < 0) return { teamId: null, roleId: id };
  return { teamId: id.slice(0, i), roleId: id.slice(i + 1) };
}

/** 该团队（或通配 team:*）名下的有效授权条目。 */
export function teamGrantsFor(policies, teamId) {
  return (Array.isArray(policies) ? policies : []).filter(
    (p) =>
      p &&
      !p.revokedAt &&
      p.effect === "allow" &&
      p.principal &&
      p.principal.kind === "team" &&
      (p.principal.id === teamId || p.principal.id === "*"),
  );
}

/**
 * 团队授权的一条模式是否覆盖岗位声明的另一条模式。
 *   team `*`            → 覆盖任何
 *   team `fs:/b/*`      → 覆盖 `fs:/b/*` 与 `fs:/b/x`
 *   team `fs:/b/x`      → 只覆盖 `fs:/b/x`
 */
export function resourceCovers(teamPattern, declaredPattern) {
  if (typeof teamPattern !== "string" || typeof declaredPattern !== "string") return false;
  const team = teamPattern.trim();
  const declared = declaredPattern.trim();
  if (!team || !declared) return false;
  // 团队 `*` 覆盖任何资源；反过来岗位声明 `*` 只有团队也授了 `*` 才在界内，
  // 不能被任意一条前缀授权（如 `fs:/team/d/*`）误判成「覆盖」。
  if (team === "*") return true;
  if (declared === "*") return false;
  if (team === declared) return true;
  const teamWild = team.endsWith("*");
  const declaredWild = declared.endsWith("*");
  // 团队精确模式只覆盖一模一样的模式（已由上面等值分支覆盖），不能把更宽的
  // 前缀声明（`/a/x*`）算成落在精确授权（`/a/x`）里。
  if (!teamWild) return false;
  const teamPrefix = team.slice(0, -1);
  if (declaredWild) return declared.slice(0, -1).startsWith(teamPrefix);
  return declared.startsWith(teamPrefix);
}

function grantCovers(grants, action, resource) {
  return grants.some((g) => {
    const actions = Array.isArray(g.actions) ? g.actions : [];
    const actionOk = actions.includes("*") || actions.includes(action);
    return actionOk && resourceCovers(g.resource, resource);
  });
}

/**
 * 保存期对拍：岗位声明必须完全落在团队授权之内。
 *
 * @param {object} input
 * @param {Array}  input.policies    当前生效策略集合（含团队授权）
 * @param {string} input.teamId      团队 id
 * @param {object} input.declaration 待保存的岗位策略（principal.kind === "role"）
 * @returns {{ ok: boolean, violations: Array<{action:string, resource:string, reason:string}> }}
 */
export function validateRoleDeclaration({ policies, teamId, declaration } = {}) {
  const violations = [];
  if (!declaration || declaration.effect === "deny") return { ok: true, violations };
  if (declaration.principal?.kind && declaration.principal.kind !== "role") {
    return {
      ok: false,
      violations: [
        {
          action: "*",
          resource: String(declaration.resource ?? ""),
          reason: `principal.kind=${declaration.principal.kind} 不是岗位声明（须为 role）`,
        },
      ],
    };
  }
  const parsed = parseRolePrincipalId(declaration.principal?.id);
  if (parsed.teamId && teamId && parsed.teamId !== teamId) {
    return {
      ok: false,
      violations: [
        {
          action: "*",
          resource: String(declaration.resource ?? ""),
          reason: `岗位声明 ${declaration.principal.id} 属于团队 ${parsed.teamId}，与待校验团队 ${teamId} 不一致`,
        },
      ],
    };
  }
  const grants = teamGrantsFor(policies, teamId);
  const actions = Array.isArray(declaration.actions) ? declaration.actions : [];
  const resource = declaration.resource;
  if (grants.length === 0) {
    violations.push({
      action: actions.join(",") || "*",
      resource: String(resource ?? ""),
      reason: `团队 ${teamId ?? "(未指定)"} 没有任何授权，岗位声明无从收窄`,
    });
    return { ok: false, violations };
  }
  for (const action of actions) {
    if (!grantCovers(grants, action, resource)) {
      violations.push({
        action,
        resource: String(resource ?? ""),
        reason: `超出团队 ${teamId} 的授权范围：团队没有覆盖 ${action} ${resource} 的授权`,
      });
    }
  }
  return { ok: violations.length === 0, violations };
}

/** 给读面用：某岗位的声明相对团队授权是否全部在界内（不在界内的条目列出来）。 */
export function roleScopeReport({ policies, teamId, roleId } = {}) {
  const prefix = `${teamId}:${roleId}`;
  const decls = (Array.isArray(policies) ? policies : []).filter(
    (p) =>
      p &&
      !p.revokedAt &&
      p.principal &&
      p.principal.kind === "role" &&
      (p.principal.id === roleId || p.principal.id === prefix || p.principal.id === `${roleId}`),
  );
  const grants = teamGrantsFor(policies, teamId);
  const outOfScope = [];
  for (const d of decls) {
    if (d.effect === "deny") continue;
    for (const action of Array.isArray(d.actions) ? d.actions : []) {
      if (!grantCovers(grants, action, d.resource)) {
        outOfScope.push({ id: d.id, action, resource: d.resource });
      }
    }
  }
  return { roleId, teamId, declarations: decls.map((d) => d.id), outOfScope };
}