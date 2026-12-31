// expose-ability-projection — 把 expose 目录里带 `ability` 标记的服务投影成
// 执行节点消费的 `ability-endpoints/1` 注册表（能力端点的单一来源是目录，不是每台
// 节点手写一份）。
//
// 链路：
//   1. 在 hub 上给某台机器上跑的能力服务登记 ability 逻辑名（如 fd-memory / library）：
//        facet expose service add --machine <id> --name 永忆 --slug fd-memory \
//          --upstream 127.0.0.1:7392 --mode private --ability fd-memory --path /mcp/fd-memory
//   2. 节点（Windows / 云端 ACP work 节点）凭自己的节点凭据向 hub 拉投影：
//        GET <hub>/api/expose/ability-endpoints  （x-expose-machine + Bearer <nodeToken>）
//      → `{schema:"ability-endpoints/1", endpoints:{"fd-memory": {url}}}`（**不含令牌**）。
//   3. 节点侧把 url 与自己的调用头（同一个节点凭据）合并后写进
//      `~/.facet/ability-endpoints.json`（0600）；ACP 会话启动时
//      `loadAbilityEndpoints()` 读它，`platformMcpObligationRows` 把逻辑名解析成 MCP 行。
//   4. 调用经过 expose 边缘：`decideExposeAccess` 认出「同账号机器的节点凭据 + 服务带 ability」
//      → 放行并记审计；移除机器 / 取消 ability / 停用服务 / 过期 → 下一请求即拒。
//
// 本模块是纯函数（不读盘、不发请求）：机器凭据校验只依赖注入的 store。

/** 从请求头里认出机器凭据（与 /agent WebSocket upgrade 同一套：x-expose-machine + Bearer exn_…）。 */
export function machineFromRequest(store, headers = {}) {
  const machineId = String(headers?.["x-expose-machine"] ?? "").trim();
  const authz = String(headers?.authorization ?? "");
  const token = authz.toLowerCase().startsWith("bearer ") ? authz.slice(7).trim() : "";
  const attempted = Boolean(machineId || token);
  if (!machineId || !token) return { ok: false, attempted, reason: "machine-credentials-required" };
  if (!store.verifyNodeCredential(machineId, token)) return { ok: false, attempted, reason: "machine-credential-invalid" };
  const machine = store.getMachine(machineId);
  if (!machine) return { ok: false, attempted, reason: "machine-credential-invalid" };
  return { ok: true, attempted: true, machine };
}

/** 能力服务在边缘上的挂载路径：取第一个非根 pathPrefix（没有则挂根）。 */
export function abilityMountPath(service) {
  const list = Array.isArray(service?.pathPrefixes) ? service.pathPrefixes : [];
  return list.find((p) => typeof p === "string" && p && p !== "/" && p !== "/*") || "";
}

export function abilityEndpointUrl(service, { publicScheme = "https", publicDomain = "apps.localhost" } = {}) {
  return `${publicScheme}://${service.slug}.${publicDomain}${abilityMountPath(service)}`;
}

/**
 * 投影一台机器可用的能力端点（同账号、带 ability、启用、未过期的服务）。
 * 端点只含 url——调用凭据由节点在本地合并，hub 的响应里没有任何令牌。
 */
export function projectAbilityEndpoints({ store, machine, publicScheme = "https", publicDomain = "apps.localhost", now = Date.now() } = {}) {
  if (!store || !machine) return { ok: false, error: "machine-required", endpoints: {} };
  const acct = String(machine.account ?? "").toLowerCase();
  if (!acct) return { ok: false, error: "machine-account-missing", endpoints: {} };
  const services = store.listServices(acct).filter((s) => {
    if (!s || typeof s.ability !== "string" || !s.ability) return false;
    if (s.enabled === false) return false;
    if (s.expiresAt && now >= s.expiresAt) return false;
    // 能力端点不允许匿名开放：机器凭据是唯一调用面。
    if (s.mode === "public-anonymous") return false;
    return true;
  });
  const endpoints = {};
  for (const s of services) {
    endpoints[s.ability] = { url: abilityEndpointUrl(s, { publicScheme, publicDomain }) };
  }
  return {
    ok: true,
    schema: "ability-endpoints/1",
    generatedAt: new Date(now).toISOString(),
    machine: { id: machine.id, name: machine.name },
    endpoints,
  };
}

/** 节点侧把投影 url 合成 ability-endpoints/1 文件（调用头 = 节点自己的凭据）。 */
export function buildNodeAbilityEndpointsFile(projection, { machineId, nodeToken, hub, syncedAt = new Date().toISOString() } = {}) {
  const endpoints = {};
  for (const [name, ep] of Object.entries(projection?.endpoints || {})) {
    if (!ep || typeof ep.url !== "string" || !ep.url) continue;
    endpoints[name] = {
      url: ep.url,
      headers: { "x-expose-machine": String(machineId), Authorization: `Bearer ${String(nodeToken)}` },
    };
  }
  return {
    schema: "ability-endpoints/1",
    projection: { source: "facet-expose", hub: hub || null, machineId: String(machineId), syncedAt },
    endpoints,
  };
}
