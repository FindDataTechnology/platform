// ── 运维写面的收口判定（establish-tide-ops-capability 4.4）─────────────────
//
// 为什么要单独一个纯函数：这条判定是"谁能给一台机器发身份 / 给机器下发动作"的
// 唯一裁决点，必须能被 node --test 直接盯住，而不是埋在 facet/index.js 的接线里
// 靠"当时那条 curl 回 403"当证据（实测踩过：未认证的 POST /api/ops/join 回了
// 201 + 明文 token，因为本机 owner 免登录 + 8787 绑所有接口）。
//
// 三档语义（与 server/routes/ops.js 的 gate 对齐）：
//   ops.view  —— 读面。Agent 也要能看：AI 看不见机器就等于人看不见机器。
//   ops.join  —— 签发一次性 join token（机器凭据的根）。只允许回环 + 人类账号。
//   ops.act   —— 给机器下发受控动作。同上。
//
// "回环 + 人类"是当下的收口，不是终态：远程签发需要一个真正确认流（运维岗会话里
// 点一次、留下 action.request 事件），那是 tasks 5.x；在那之前宁可签发不了，也不
// 让 tailnet 上任何一个进程拿到机器身份。

/** 127.0.0.0/8、::1、IPv4-mapped 回环。 */
export function isLoopbackAddress(address) {
  const ip = String(address ?? "").trim();
  if (!ip) return false;
  if (ip === "::1") return true;
  if (ip.startsWith("::ffff:")) return isLoopbackAddress(ip.slice("::ffff:".length));
  return /^127\./.test(ip);
}

/**
 * @param {{ action?: string, remoteAddress?: string, principal?: {kind?: string, id?: string}|null }} input
 * @returns {boolean} true = 放行（RBAC 仍须单独通过）
 */
export function opsActionAllowed({ action, remoteAddress = "", principal = null } = {}) {
  if (action === "ops.view") return true;
  if (!isLoopbackAddress(remoteAddress)) return false;
  return principal?.kind === "user" && Boolean(principal?.id);
}
