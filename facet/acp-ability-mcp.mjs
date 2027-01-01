// ── Ability-declared MCP → ACP session/new mcpServers（纯函数，零 IO）────────────
//
// 宿主代挂：一个会话挂载的 ability 在 manifest.mcpServers 里声明了它供给的工具面
// （registryName + allowTools + endpoint）。在「宿主代挂」落地之前，这些声明只被
// 渲染成提示词里的「依赖工具面声明」——方案包不自己写 mcpServers，工具就真的不
// 会出现在会话里。本模块把 ability 声明变成真正发给 ACP 的 mcpServers 行。
//
// 硬规则（与 ability-contract 的裁决口径一致）：
//   · 不猜端点：ability 声明里没有 endpoint 的，绝不拼 URL、不查目录兜底，计 skipped；
//   · 不抢 operator：operator mcp.json / 调用方显式行已有的同名 server，operator 优先；
//   · 收窄要真收窄：allowTools 非空时必须经 mcp-ability-gateway（stdio 行，tools/list
//     过滤 + 越权 tools/call 拒绝）；网关不可用时宁可不挂（skipped），不放过整面；
//   · 一行不静默丢：进不了 rows 的都进 skipped 带 reason；
//   · 传输形态只交给 acp-mcp-rows.mjs 的 mcpRowsForHarness（http / stdio 桥），本模块
//     不写第二份 harness 传输表。

import { abilityGatewayRow } from "./cli/mcp-abilities.mjs";
import { mcpRowsForHarness } from "./cli/acp-mcp-rows.mjs";

const trimmed = (value) => (typeof value === "string" ? value.trim() : "");

/** ability manifest.mcpServers → 去重声明：同名 server 的 allowTools 取并集，端点必须一致。 */
export function abilityMcpDeclarations(snapshot) {
  const byName = new Map();
  for (const ability of Array.isArray(snapshot?.abilities) ? snapshot.abilities : []) {
    if (!ability || typeof ability !== "object") continue;
    for (const server of Array.isArray(ability.mcpServers) ? ability.mcpServers : []) {
      const name = trimmed(server?.registryName);
      if (!name) continue;
      const entry = byName.get(name) ?? {
        name,
        allowTools: new Set(),
        endpoints: new Set(),
        sources: [],
      };
      for (const tool of Array.isArray(server?.allowTools) ? server.allowTools : []) {
        const clean = trimmed(tool);
        if (clean) entry.allowTools.add(clean);
      }
      const endpoint = trimmed(server?.endpoint);
      if (endpoint) entry.endpoints.add(endpoint);
      entry.sources.push({ abilityId: ability.id ?? null, abilityVersion: ability.version ?? null });
      byName.set(name, entry);
    }
  }
  return [...byName.values()]
    .map((entry) => ({
      name: entry.name,
      allowTools: [...entry.allowTools].sort(),
      endpoints: [...entry.endpoints].sort(),
      sources: entry.sources,
    }))
    .sort((a, b) => a.name.localeCompare(b.name));
}

/**
 * 把挂载快照里的 ability 声明变成可发给 ACP 的 mcpServers 行。
 *
 * @param {object} input
 * @param {object} input.snapshot           ability-mount/1 快照
 * @param {Iterable<string>} [input.existingNames] operator/调用方已提供的 server 名（同名 operator 优先）
 * @param {object|null} [input.gateway]     probeAbilityGateway(env) 的结果 {available, command, script}
 * @param {object|null} [input.bridge]      probeMcpBridge(env) 的结果（整面 http 行在 stdio harness 上要桥）
 * @param {Array<{name:string,value:string}>} [input.stdioEnv]
 * @param {string} [input.harness]
 * @param {Record<string, object>|null} [input.catalog] `loadMarketMcpCatalog().servers`：声明没写端点的
 *        旧 ability 走与 spawn 相同的市场目录兜底（只取 configTemplate.url，不复制占位 Authorization）
 * @param {string|null} [input.key] 调用键（resolveMcpInvocationKey）：有则挂 `Authorization: Bearer …`，与 spawn 一致
 * @returns {{rows:object[], skipped:{name:string,reason:string}[], declared:number, mode:string}}
 */
export function abilityMcpRows({
  snapshot,
  existingNames = [],
  gateway = null,
  bridge = null,
  stdioEnv = [],
  harness = "",
  catalog = null,
  key = null,
} = {}) {
  const taken = new Set([...existingNames].map((name) => trimmed(name)).filter(Boolean));
  const declarations = abilityMcpDeclarations(snapshot);
  const skipped = [];
  const httpRows = [];
  const stdioRows = [];

  for (const decl of declarations) {
    if (taken.has(decl.name)) {
      skipped.push({ name: decl.name, reason: "operator-provided" });
      continue;
    }
    if (decl.endpoints.length > 1) {
      skipped.push({ name: decl.name, reason: "ambiguous-endpoint" });
      continue;
    }
    let url = decl.endpoints.length === 1 ? decl.endpoints[0] : "";
    if (!url) {
      // 旧 ability 只写了 registryName + allowTools：与 spawn 同一条兜底——市场目录的 configTemplate.url。
      const entry = catalog && typeof catalog === "object" ? catalog[decl.name] : null;
      const catalogUrl = trimmed(entry?.configTemplate?.url ?? entry?.url);
      if (/^https?:\/\//i.test(catalogUrl)) url = catalogUrl;
    }
    if (!url) {
      skipped.push({ name: decl.name, reason: "no-endpoint" });
      continue;
    }
    const headers = key ? [{ name: "Authorization", value: `Bearer ${key}` }] : [];
    if (decl.allowTools.length > 0) {
      // 收窄必须经网关：没有网关就不挂（整面放行等于没收窄）。
      const wrapped = abilityGatewayRow({
        name: decl.name,
        target: { type: "http", url, headers },
        allowTools: decl.allowTools,
        gateway,
      });
      if (!wrapped) {
        skipped.push({ name: decl.name, reason: "ability-gateway-unavailable" });
        continue;
      }
      stdioRows.push(wrapped);
      continue;
    }
    httpRows.push({ name: decl.name, type: "http", url, headers });
  }

  const mapped = mcpRowsForHarness({
    harness,
    rows: httpRows,
    stdioRows,
    bridge,
    stdioEnv,
    declared: declarations.length - skipped.length,
  });

  if (mapped.mode === "unavailable") {
    // 传输层给不出可信的行：全部记 skipped，一行都不发（宁可明说未挂载，不发会被丢的行）。
    for (const row of [...httpRows, ...stdioRows]) {
      skipped.push({ name: row.name, reason: `transport-${mapped.reason || "unavailable"}` });
    }
    return { rows: [], skipped, declared: declarations.length, mode: mapped.mode };
  }

  return { rows: mapped.rows, skipped, declared: declarations.length, mode: mapped.mode };
}
