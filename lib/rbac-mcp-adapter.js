// ── MCP 执行面的 RBAC adapter（统一权限内核 v1）──────────────────────────────
//
// MCP 在本系统里只是「能力投递协议」：tools/list 投影工具面，tools/call 在转发
// 给卫星前把调用映射成统一资源 `tool:<server>.<leaf>`，交给同一个
// evaluateToolCall()/evaluate() 裁决。权限模型不写进 MCP server 各自实现，
// 也不把 tools/list 隐藏当安全边界——真正拦截发生在 tools/call。
//
// 本文件只做两件事：
//   1. 从调用方 header 解析可信主体坐标（由入口鉴权后注入，不信任模型参数）；
//   2. 把一次工具调用打包成统一裁决上下文，调用统一裁决点并产出决策记录。
//
// 策略来源（resolvePolicies）由部署面注入：平台用舰队成员的编译 RBAC，Facet 用
// rbac_policies；没取到策略 / 读策略失败 / 没识别主体一律 fail-closed。

import { decisionRecord } from "./rbac-decision.js";
import { evaluateToolCall, patternMatchesTool } from "./rbac-toolface.js";
import { identityConfigFromEnv, verifyIdentityHeaders } from "./rbac-identity.js";

/**
 * 从调用头解析主体：
 *   1. 有 `x-rbac-identity` / `Authorization: Bearer rbac1.…` 时先验签（失败返回 null，fail-closed）；
 *   2. 未带凭证时回退到服务端写入的 `x-fleet-fleet-id` / `x-fleet-member-id`；
 *   3. `RBAC_IDENTITY_REQUIRE=1` 时不再接受裸 fleet 头。
 * 共享 satellite host 已先校验 host token，fleet 头来自成员私有 patch；签名凭证
 * 是公网/多租户入口前的升级路径。
 */
export function principalFromFleetHeaders(headers = {}, { secret = null, require = null, expectedAudience = null, now } = {}) {
  if (!headers || typeof headers !== "object") return null;
  const envCfg = identityConfigFromEnv();
  const verified = verifyIdentityHeaders(headers, {
    secret: secret ?? envCfg.secret,
    require: require ?? envCfg.require,
    expectedAudience: expectedAudience ?? envCfg.expectedAudience,
    ...(now != null ? { now } : {}),
  });
  if (!verified.ok) return null;
  if (verified.principal) return verified.principal;
  const get = (name) => {
    const lower = name.toLowerCase();
    for (const [k, v] of Object.entries(headers)) {
      if (k.toLowerCase() === lower) {
        if (Array.isArray(v)) return v[0] != null ? String(v[0]) : "";
        return v != null ? String(v) : "";
      }
    }
    return "";
  };
  const fleetId = get("x-fleet-fleet-id").trim();
  const memberId = get("x-fleet-member-id").trim();
  if (!fleetId || !memberId) return null;
  const persona = get("x-fleet-persona").trim();
  return {
    kind: "agent",
    id: memberId,
    teamId: fleetId,
    ...(persona ? { persona } : {}),
  };
}

/**
 * 平台 MCP 注入（satellite RBAC adapter 的 resolvePrincipal）专用主体推导，与
 * Facet HTTP / MCP adapter 共用 rbac-identity 的同一套凭证校验：
 *   1. 带凭证时先验签：合法 → 按凭证主体（优先于 fleet 头与人类账号，不回落）；
 *      非法/过期/受众不符/缺密钥 → null（fail-closed，不降级成 fleet 头或人类账号）；
 *   2. 未带凭证：默认档先回退裸 fleet 头，再回退登录人类账号（兼容旧客户端）；
 *      `RBAC_IDENTITY_REQUIRE=1` 时一律 null（严格模式一键收口）。
 */
export function resolvePlatformMcpPrincipal(
  headers = {},
  { humanId = null, secret = null, require = null, expectedAudience = null, now } = {},
) {
  if (!headers || typeof headers !== "object") return null;
  const envCfg = identityConfigFromEnv();
  const opts = {
    secret: secret ?? envCfg.secret,
    require: require ?? envCfg.require,
    expectedAudience: expectedAudience ?? envCfg.expectedAudience,
    ...(now != null ? { now } : {}),
  };
  const verified = verifyIdentityHeaders(headers, opts);
  if (!verified.ok) return null;
  if (verified.principal) return verified.principal;
  const fleet = principalFromFleetHeaders(headers, { ...opts, require: false });
  if (fleet) return fleet;
  const id = typeof humanId === "string" ? humanId.trim().toLowerCase() : "";
  return id ? { kind: "user", id } : null;
}

function failedResult(reason, verdict = "default-deny") {
  return { allowed: false, verdict, reason, policyId: null, stage: "decision", decision: null };
}

function policyBundle(raw) {
  if (Array.isArray(raw)) return { policies: raw };
  if (raw && typeof raw === "object" && Array.isArray(raw.policies)) {
    const { policies, ...rest } = raw;
    return { policies, ...rest };
  }
  return null;
}

/**
 * 把「只写了工具叶名」的策略绑定到当前 MCP server：`tool:write_tool`（建队模板
 * 的 pack.allowTools 习惯写法）在 server=alpha 下等价于 `tool:alpha.write_tool`。
 * 已经带 server 前缀的（`tool:alpha.*` / `tool:alpha.write_tool`）保持不动；
 * `tool:*` 保持全局。
 */
export function bindToolPoliciesToServer(policies, server) {
  if (!Array.isArray(policies) || !server) return policies;
  return policies.map((p) => {
    if (!p || typeof p.resource !== "string" || !p.resource.startsWith("tool:")) return p;
    const rest = p.resource.slice("tool:".length);
    if (!rest || rest === "*" || rest.includes(".")) return p;
    return { ...p, resource: `tool:${server}.${rest}` };
  });
}

/**
 * @param {object} options
 * @param {(ctx:{principal:object, headers:object, server:string, tool:string, phase:string}) => Promise<Array|object|null>} options.resolvePolicies
 *   返回策略数组，或 `{policies, pack?, accountGroups?, persona?, extraLayers?, defaultEffect?}`。
 * @param {(headers:object) => object|null} [options.resolvePrincipal]
 * @param {"allow"|"deny"|((ctx:object)=> "allow"|"deny")} [options.defaultEffect="deny"]
 * @param {(ctx:{principal:object, server:string, tool:string, args:object, headers:object, phase:string}) => object} [options.contextBuilder]
 * @param {(payload:object) => void|Promise<void>} [options.onDecision] 审计旁路；异常不会影响裁决。
 */
export function createMcpRbacAdapter({
  resolvePolicies,
  resolvePrincipal = principalFromFleetHeaders,
  defaultEffect = "deny",
  contextBuilder = null,
  onDecision = null,
} = {}) {
  if (typeof resolvePolicies !== "function") {
    throw new TypeError("createMcpRbacAdapter requires resolvePolicies(ctx)");
  }
  if (typeof resolvePrincipal !== "function") {
    throw new TypeError("createMcpRbacAdapter requires resolvePrincipal(headers)");
  }

  function effectFor(ctx) {
    if (typeof defaultEffect === "function") return defaultEffect(ctx) === "allow" ? "allow" : "deny";
    return defaultEffect === "allow" ? "allow" : "deny";
  }

  function audit(payload, record) {
    if (typeof onDecision !== "function") return;
    try {
      Promise.resolve(onDecision({ ...payload, record })).catch(() => {});
    } catch {
      /* 审计是旁路 */
    }
  }

  return {
    resolvePrincipal(headers) {
      try {
        return resolvePrincipal(headers) ?? null;
      } catch {
        return null;
      }
    },

    async decide({ principal = null, server, tool, args = {}, headers = {}, phase = "call" } = {}) {
      const base = { principal, server, tool, args, phase };
      const resource = `tool:${server}.${tool}`;
      if (!principal) {
        const reason = "缺少可信主体身份，MCP 调用 fail-closed";
        const decision = failedResult(reason);
        audit(
          { ...base, headers, result: decision },
          decisionRecord(
            { ...decision, principal: null, action: "call", resource },
            { channel: "mcp", requestId: headers["x-request-id"] ?? null },
          ),
        );
        return decision;
      }
      let raw;
      try {
        raw = await resolvePolicies({ principal, headers, server, tool, phase });
      } catch (err) {
        const decision = failedResult(`策略读面失败（fail-closed）：${err?.message || err}`);
        audit(
          { ...base, headers, result: decision },
          decisionRecord(
            { ...decision, principal, action: "call", resource },
            { channel: "mcp", requestId: headers["x-request-id"] ?? null },
          ),
        );
        return decision;
      }
      const bundle = policyBundle(raw);
      if (!bundle) {
        const decision = failedResult("未解析到策略集（fail-closed）");
        audit(
          { ...base, headers, result: decision },
          decisionRecord(
            { ...decision, principal, action: "call", resource },
            { channel: "mcp", requestId: headers["x-request-id"] ?? null },
          ),
        );
        return decision;
      }

      const context = contextBuilder
        ? contextBuilder({ ...base, headers, resource: { server, tool } })
        : {
            args: args && typeof args === "object" ? args : {},
            resource: { server, tool, id: resource },
            principal,
            env: {},
            meta: { channel: "mcp", phase, server, tool },
          };
      const bundleDefault = bundle.defaultEffect === "allow" ? "allow" : "deny";
      const effectiveDefault =
        bundle.defaultEffect !== undefined ? bundleDefault : effectFor({ principal, server, tool, phase, args });

      let out;
      try {
        out = evaluateToolCall({
          principal,
          tool: `${server}.${tool}`,
          policies: bindToolPoliciesToServer(bundle.policies, server),
          pack: bundle.pack ?? {},
          accountGroups: bundle.accountGroups ?? principal.groups ?? [],
          persona: bundle.persona ?? {},
          extraLayers: bundle.extraLayers ?? [],
          context,
          defaultEffect: effectiveDefault,
        });
      } catch (err) {
        const decision = failedResult(`裁决异常（fail-closed）：${err?.message || err}`);
        audit(
          { ...base, headers, result: decision },
          decisionRecord(
            { ...decision, principal, action: "call", resource },
            { channel: "mcp", requestId: headers["x-request-id"] ?? null },
          ),
        );
        return decision;
      }

      const decision = out.decision ?? null;
      // tools/list 只做「工具面投影」：带条件（如 args.amount<=1000）的 allow
      // 策略在参数未知时不应把工具从清单里藏掉；调用时（phase=call）才按参数
      // 求值并拦截。无条件 deny / 岗位收窄命中（verdict=deny）不是投影，明确被拒
      // 的工具不得出现在清单里（与双视图投影「无条件 deny 仍优先」同尺）。
      const listProjected =
        phase === "list" &&
        out.allowed !== true &&
        out.stage === "decision" &&
        out.verdict === "default-deny" &&
        Array.isArray(out.face?.tools) &&
        out.face.tools.some((p) => patternMatchesTool(p, `${server}.${tool}`));
      const result = {
        allowed: out.allowed === true || listProjected,
        verdict: listProjected ? "allow" : (out.verdict ?? (out.allowed ? "allow" : "default-deny")),
        reason: listProjected ? "工具面投影（调用时按条件裁决）" : (out.reason ?? ""),
        policyId: decision?.policyId ?? null,
        stage: listProjected ? "tool-face" : (out.stage ?? null),
        decision,
      };
      const record = decisionRecord(
        decision ?? {
          principal,
          action: "call",
          resource,
          verdict: result.verdict,
          decision: result.allowed,
          enforced: !result.allowed,
          policyId: null,
          mode: null,
          reason: result.reason,
        },
        { channel: "mcp", requestId: headers["x-request-id"] ?? null },
      );
      audit({ ...base, headers, result }, record);
      return result;
    },
  };
}