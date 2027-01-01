// ── pack 依赖归类（facet pack deps 的纯逻辑，可单测） ──────────────────────────
//
// 为什么单独成模块：`facet pack deps` 之前的输出只是把 manifest.skills /
// mcpServers / agents 原样铺开，客户看完仍然回答不了那个真正的问题——
// **「装这个包之前，我是不是得先把自己的基础设施起来？」**
//
// 市场目录的详情 API 已经给出了 `resolvedKind`，这就是现成的答案：
//   · 没有 mcpServers            → 纯技能包，装完即用，不需要任何基座
//   · resolvedKind = "server"    → 远端工具面（resolvedEndpoint 指向
//                                  mcp.finddatatech.cloud/<name>/mcp），客户不需要
//                                  起服务，只需要调用键（`wgk-`）或进对应组；
//                                  我们这边只放元数据与工具面
//   · resolvedKind = "builtin-local" → 平台内建服务（永忆 fd-memory、steward、
//                                  fleet-architect、pack-author…），MCP 由平台进程
//                                  提供 → 客户必须有本地平台栈（PG + 平台服务），
//                                  或者跑在壹座里
//   · resolvedKind = "unresolved" → 注册表解析不出来，如实标「待确认」，不许猜
//
// 这里只做归类与渲染，不做网络请求：调用方把 /api/packs/<id> 的 detail 传进来。

export const DEP_KIND = Object.freeze({
  none: "none",
  remote: "remote",
  local: "local",
  unknown: "unknown",
});

function kindToClass(resolvedKind) {
  if (resolvedKind === "server") return DEP_KIND.remote;
  if (resolvedKind === "builtin-local") return DEP_KIND.local;
  return DEP_KIND.unknown;
}

/** 技能依赖图里的环（技能级 dependency 声明，不是 MCP）。 */
export function detectSkillCycles(skills = []) {
  const byName = new Map(skills.map((s) => [s.name, s]));
  const visited = new Set();
  const stack = new Set();
  const cycles = [];
  const walk = (node, path) => {
    if (stack.has(node)) {
      const at = path.indexOf(node);
      cycles.push([...(at >= 0 ? path.slice(at) : path), node]);
      return;
    }
    if (visited.has(node)) return;
    visited.add(node);
    stack.add(node);
    const skill = byName.get(node);
    for (const dep of skill?.dependencies ?? []) walk(dep, [...path, node]);
    stack.delete(node);
  };
  for (const skill of skills) {
    if ((skill.dependencies ?? []).length > 0) walk(skill.name, []);
  }
  return cycles;
}

/**
 * 把一份 pack manifest 归成「依赖 + 基座需求」。
 * 纯函数：同样的 manifest 永远得到同样的结果，便于测试与幂等重放。
 */
export function buildDependencyReport(manifest = {}) {
  const skills = (manifest.skills ?? []).map((s) => ({
    name: s.name,
    description: s.description,
    dependencies: s.dependencies ?? [],
  }));
  const mcpServers = (manifest.mcpServers ?? []).map((m) => {
    const cls = kindToClass(m.resolvedKind);
    return {
      registryName: m.registryName ?? m.name ?? null,
      allowTools: m.allowTools ?? [],
      dependencies: m.dependencies ?? [],
      resolvedKind: m.resolvedKind ?? null,
      resolvedEndpoint: m.resolvedEndpoint ?? null,
      requiredGroup: m.requiredGroup ?? null,
      class: cls,
    };
  });
  const agents = (manifest.agents ?? []).map((a) => ({
    id: a.id,
    name: a.name,
    persona: a.persona,
    resources: a.resources ?? {},
  }));

  const groups = [...new Set([
    ...mcpServers.map((m) => m.requiredGroup).filter(Boolean),
    ...((manifest.requiredGroups ?? []).map((g) => (typeof g === "string" ? g : g?.name)).filter(Boolean)),
  ])].sort();

  const pick = (cls) => mcpServers.filter((m) => m.class === cls);
  const remote = pick(DEP_KIND.remote);
  const local = pick(DEP_KIND.local);
  const unknown = pick(DEP_KIND.unknown);

  return {
    skills,
    mcpServers,
    agents,
    groups,
    cycles: detectSkillCycles(skills),
    infra: {
      // 只有「平台内建服务」才真正要求客户先起本地基座：远端工具面靠键就能用。
      needsBase: local.length > 0,
      pureSkills: mcpServers.length === 0,
      remote,
      local,
      unknown,
    },
  };
}

/** 一行结论：OB 里「要不要先起基座」这个问题的直接答案。 */
export function infraVerdict(infra) {
  if (infra.pureSkills) return "pure-skills";
  if (infra.needsBase) return "needs-local-base";
  if (infra.unknown.length > 0) return "verify-unknown";
  return "remote-only";
}
