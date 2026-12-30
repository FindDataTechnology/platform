// ── Runner fleet bridge 的 RBAC 远端裁决（统一权限内核 v1.1）────────────────
//
// Runner pod 里一个共享卫星 host 服务很多 home，身份不在 patch 的 env/headers
// 里，而是平台每回合写进提示词的 `turn_token`（或 ACP 行上的可信岗位头）。
// 权限策略在平台（fleet_members.rbac），所以 Runner 侧 MCP host 的 RBAC adapter
// 不自己存策略：把一次 tools/call 的坐标（server/tool/args/turn_token/identity）
// 通过 runner bearer 送回来，由平台统一裁决并落 `fleet_rbac_decisions`。
//
// 纪律：
//   · turn_token 必须在服务端「当前在飞回合」表里能解析，且 fleet/member 对得上；
//   · 没身份：phase=call 一律 fail-closed；phase=list 只做工具面投影（没有身份
//     可查，调用时必须再裁决——list 从来不是安全边界）；
//   · 策略来自 member.rbac 编译，默认 deny；条件策略沿用同一颗 evaluate。

import { decisionRecord } from "./rbac-decision.js";
import { evaluateToolCall, patternMatchesTool } from "./rbac-toolface.js";
import { policiesFromMemberRbac } from "./team-rbac.js";

function str(v) {
  return typeof v === "string" ? v.trim() : "";
}

function plainObject(v) {
  return v && typeof v === "object" && !Array.isArray(v) ? v : {};
}

/** 从 body 里的 turnToken / identity 解析可信岗位；解析不到返回 null。 */
export function resolveRunnerPrincipal({ body = {}, turnByToken, getMember } = {}) {
  if (typeof getMember !== "function") return null;
  const turnToken = str(body.turnToken);
  if (turnToken) {
    if (typeof turnByToken !== "function") return null;
    const turn = turnByToken(turnToken);
    if (!turn || !str(turn.memberId) || !str(turn.fleetId)) return null;
    const member = getMember(turn.memberId);
    if (!member || member.fleetId !== turn.fleetId) return null;
    return { member, source: "turn_token", turn };
  }
  const identity = plainObject(body.identity);
  const fleetId = str(identity.fleetId);
  const memberId = str(identity.memberId);
  if (!fleetId || !memberId) return null;
  const member = getMember(memberId);
  if (!member || member.fleetId !== fleetId) return null;
  return { member, source: "identity", identity: { fleetId, memberId, persona: str(identity.persona) || undefined } };
}

/**
 * 平台侧裁决一次 Runner MCP 工具调用。返回 `{status, ...}`（status 400 表示
 * 请求体非法；业务拒绝仍是 200 + allowed:false，由 runner 侧转成 RBAC_DENIED）。
 */
export function authorizeRunnerToolCall({ body = {}, turnByToken, getMember, getFleet } = {}) {
  const server = str(body.server);
  const tool = str(body.tool);
  const phase = body.phase === "list" ? "list" : "call";
  if (!server || !tool) return { status: 400, error: "server and tool are required" };
  const args = plainObject(body.args);

  const resolved = resolveRunnerPrincipal({ body, turnByToken, getMember });
  if (!resolved) {
    if (phase === "list") {
      return {
        status: 200,
        allowed: true,
        verdict: "allow",
        reason: "Runner tools/list 无逐回合身份，仅做工具面投影；tools/call 时强制裁决",
        policyId: null,
        projectionOnly: true,
      };
    }
    const reason = "缺少可验证的回合/岗位身份，Runner MCP 调用 fail-closed";
    const record = decisionRecord(
      {
        principal: null,
        action: "call",
        resource: `tool:${server}.${tool}`,
        verdict: "default-deny",
        decision: false,
        enforced: true,
        policyId: null,
        mode: null,
        reason,
      },
      { channel: "mcp-runner" },
    );
    return { status: 200, allowed: false, verdict: "default-deny", reason, policyId: null, record };
  }

  const { member } = resolved;
  const fleet = typeof getFleet === "function" ? getFleet(member.fleetId) : null;
  const principal = {
    kind: "agent",
    id: member.id,
    teamId: member.fleetId,
    roleId: member.ref ?? member.id,
    ...(fleet?.ownerEmail ? { ownerId: fleet.ownerEmail } : {}),
  };
  const policies = policiesFromMemberRbac({ principal, memberRbac: member.rbac ?? null });
  const resource = `tool:${server}.${tool}`;
  const context = {
    args,
    resource: { id: resource, server, tool },
    principal,
    env: {},
    meta: { channel: "mcp-runner", phase, server, tool, identitySource: resolved.source },
  };
  const out = evaluateToolCall({
    principal,
    tool: `${server}.${tool}`,
    policies,
    defaultEffect: "deny",
    context,
  });
  // list 也是投影，不是安全边界：条件 allow 在参数未知时仍应列出，调用时强制；
  // 无条件 deny / 岗位收窄命中（verdict=deny）不是投影，明确被拒的工具不列出。
  const listProjected =
    phase === "list" &&
    out.allowed !== true &&
    out.stage === "decision" &&
    out.verdict === "default-deny" &&
    Array.isArray(out.face?.tools) &&
    out.face.tools.some((p) => patternMatchesTool(p, `${server}.${tool}`));
  const allowed = out.allowed === true || listProjected;
  const verdict = allowed ? (out.decision?.verdict ?? "allow") : (out.decision?.verdict ?? out.verdict ?? "default-deny");
  const reason = listProjected ? "工具面投影（调用时按条件裁决）" : out.reason || out.decision?.reason || "";
  const decision = out.decision ?? {
    principal,
    action: "call",
    resource,
    verdict,
    decision: allowed,
    enforced: !allowed,
    policyId: null,
    mode: null,
    reason,
  };
  const record = decisionRecord(decision, { channel: "mcp-runner" });
  return {
    status: 200,
    allowed,
    verdict,
    reason,
    policyId: out.decision?.policyId ?? null,
    projectionOnly: listProjected || undefined,
    record,
    member,
  };
}
