// 跨机器调用团队 a2a 面的身份：owner 发的共享密钥（TEAM_A2A_TOKEN）。
//
// 红绿对照：把 sharedSecret 传空（等价改前的 session-only），第 1 例立刻红——
// 带正确 Bearer 的远程调用会被判 unauthorized，这正是「另一台机器的 facet 调不动
// 本机岗位」的原始症状。第 3 例守的是红线：没有凭据时**不得**回落到团队主人。
import assert from "node:assert/strict";
import test from "node:test";

import { createPlatformCallerIdentity, sharedSecretAdapter } from "../server/caller-identity.js";

// 明文不是密钥：只用来验证「同一个串认成主人、不同串不认领」。
const SECRET = "not-a-real-secret-just-a-test-string"; // gitleaks:allow

function identity({ secret = SECRET, session = null } = {}) {
  return createPlatformCallerIdentity({
    sharedSecret: secret,
    subject: "owner@local",
    resolveSession: () => session,
  });
}

test("带正确共享密钥的远程调用被认成 owner", async () => {
  const out = await identity().resolve({ headers: { authorization: `Bearer ${SECRET}` } });
  assert.equal(out.ok, true);
  assert.equal(out.caller.subject, "owner@local");
  assert.equal(out.adapter, "shared-secret");
});

test("密钥不对则不被认领，最终仍诚实 unauthorized", async () => {
  const out = await identity().resolve({ headers: { authorization: "Bearer wrong-secret" } });
  assert.equal(out.ok, false);
  assert.equal(out.code, "unauthorized");
});

test("没有任何凭据时不回落成团队主人（红线）", async () => {
  const out = await identity().resolve({ headers: {} });
  assert.equal(out.ok, false);
  assert.equal(out.code, "unauthorized");
});

test("未配置共享密钥时不注册该适配器（行为与改前一致）", async () => {
  const reg = identity({ secret: "" });
  assert.deepEqual(reg.ids, ["platform-session"]);
  assert.equal(sharedSecretAdapter({ secret: "  ", subject: "owner@local" }), null);
});

test("真会话 Bearer 仍走会话适配器，不被共享密钥挡掉", async () => {
  const out = await identity({ session: { email: "bruce@finddata.tech", groups: ["ops"] } }).resolve({
    headers: { authorization: "Bearer session-token-abc" },
  });
  assert.equal(out.ok, true);
  assert.equal(out.adapter, "platform-session");
  assert.equal(out.caller.subject, "bruce@finddata.tech");
});

// 会话门不得挡在 a2a 门前（生产 401 的真根因）：本机实测时 AUTH_DISABLED=1 掩盖了
// 这一层，线上 logto 会话门把远程 facet 的 Bearer 直接 401 掉，团队门根本没被调用。
test("会话门放行 a2a 面：POST/GET /api/teams/<handle>/a2a 在服务豁免表内", async () => {
  const { AUTH_EXEMPT_SERVICE } = await import("../server/auth.js");
  const exempt = (method, path) => AUTH_EXEMPT_SERVICE.some((e) => e.method === method && e.re.test(path));
  assert.equal(exempt("POST", "/api/teams/steward-team/a2a"), true);
  assert.equal(exempt("GET", "/api/teams/steward-team/a2a"), true);
  // 不放宽到团队目录的其余写面：发布/下线/调用列表仍要会话。
  assert.equal(exempt("POST", "/api/teams/steward-team/publish"), false);
  assert.equal(exempt("POST", "/api/teams/steward-team/calls"), false);
  assert.equal(exempt("DELETE", "/api/teams/steward-team/a2a"), false);
});

// 网关层的机器门（facet-steward-team 跨机器）：外部 facet 没有浏览器会话，走
// `POST /api/teams/<cellId>/<handle>/a2a` + TEAM_A2A_TOKEN，常量时间比对后放行。
test("网关 a2a 机器门：常量时间比对只认同串 Bearer，空令牌整门不开", async () => {
  const { machineTokenMatches } = await import("../gateway/team-directory.js");
  assert.equal(machineTokenMatches(`Bearer ${SECRET}`, SECRET), true);
  assert.equal(machineTokenMatches(SECRET, SECRET), true);
  assert.equal(machineTokenMatches("Bearer wrong-string-of-same-length-xx", SECRET), false);
  assert.equal(machineTokenMatches("Bearer short", SECRET), false);
  assert.equal(machineTokenMatches("", SECRET), false);
  // 没配令牌时不得放行任何调用（保持改前的会话门语义）。
  assert.equal(machineTokenMatches(`Bearer ${SECRET}`, ""), false);
});
