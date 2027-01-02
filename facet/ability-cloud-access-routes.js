// ── Cloud ability access routes（ability-cloud-access/1）─────────────────────
//
// 本地调云端能力的门，落到 HTTP 面上：
//
//   POST /api/abilities/cloud-access/devices              配对一台设备（登记）
//   GET  /api/abilities/cloud-access/devices              列本主体已配对设备（不含凭据）
//   POST /api/abilities/cloud-access/devices/revoke       撤销（下一请求即失效）
//   PUT  /api/abilities/cloud-access/grants               授予 (能力@版本 × 工具子集 × 额度 × 有效期)
//   GET  /api/abilities/cloud-access/grants               列本主体仍有效的授权
//   DELETE /api/abilities/cloud-access/grants             收回一条授权（下一次签发/裁决即失效）
//   POST /api/abilities/cloud-access/wake                 按需唤醒：过了访问门才起，起完给租约
//   POST /api/abilities/cloud-access/wake/release          主动释放（不等 idle 到期）
//   POST /api/abilities/cloud-access/token                签发短期收窄令牌（只回引用）
//   POST /api/abilities/cloud-access/decide               裁决一次调用（软配额计数）
//
// 每个入口都过同一颗 evaluate()（rbac-decision），动作是 ability.cloud_access.*；
// 裁决本身走 lib/ability-access.js 的单一裁决点，本文件只做协议与落库，不另写规则。

import { decideAbilityAccess, accessDecisionLine } from "../lib/ability-access.js";
import { createDeviceChallenge, verifyDeviceAttestation } from "../lib/ability-device-challenge.js";
import { attributeSample, normalizeMeteringSample, recomputeUsage } from "../lib/ability-metering.js";
import { mintAbilityToken, summarizeAbilityToken } from "../lib/ability-access-token.js";
import { subjectOf } from "./ability-call-routes.js";
import { buildCloudCatalog } from "../lib/ability-cloud-catalog.js";
import { buildAbilityCloudSelf } from "../lib/ability-cloud-self.js";
import { ABILITY_ACTIONS, listAbilityActions, resolveAbilityAction } from "../lib/ability-actions.js";

const BASE = "/api/abilities/cloud-access";


function bodyOf(req) {
  return req.body && typeof req.body === "object" && !Array.isArray(req.body) ? req.body : {};
}

/**
 * 令牌来源：请求体优先 → `x-ability-token` → `Authorization: Bearer …`。
 *
 * 三条必须成立的事实：
 *   · 本机用 `facet hosting` 落的是 header，所以 header 路径不能少；
 *   · 平台身份本身也是 `Authorization: Bearer rbac1.…`（见 lib/rbac-identity.js）。这种三段
 *     的 `rbac1.` 令牌**不是** ability 令牌，所以从 Authorization 里读到它时按"没带令牌"处理，
 *     否则"带着平台身份来裁一次"会被报成 `ability_token_invalid`——客户第一次调用就失败。
 *     要同时带两种凭据，ability 令牌走 `x-ability-token`；写进 body.token 的 rbac1 令牌仍按
 *     令牌校验（fail-closed，不静默当成没带）；
 *   · 客户首登拿到的是 app 配对令牌（`POST /api/app/pair`），它是 JWT（`h.p.s`，两个点）躺在
 *     同一处 `Authorization: Bearer …`。而 ability 令牌是两段（`<claims>.<sig>`，一个点）。
 *     判据就用这个**结构差异**：一个点的按能力令牌校验（验不过就报 `ability_token_invalid`，
 *     不静默吞掉），其余按平台身份处理（真实不成立时 gate 早已 401）。
 *     要同时带两种凭据时令牌走 `x-ability-token`（或 body.token）。
 */
function tokenOf(req, body) {
  const inline = typeof body.token === "string" ? body.token.trim() : "";
  if (inline) return inline;
  const dedicated = typeof req.headers?.["x-ability-token"] === "string" ? req.headers["x-ability-token"].trim() : "";
  if (dedicated) return dedicated;
  const header = typeof req.headers?.authorization === "string" ? req.headers.authorization.trim() : "";
  const match = /^Bearer\s+(.+)$/i.exec(header);
  if (!match) return null;
  const value = match[1].trim();
  if (isPlatformIdentity(value)) return null;
  // 两段 = ability 令牌形状；三段（JWT：app 配对令牌 / mp 令牌）或不成形 = 平台身份。
  return value.split(".").length === 2 ? value : null;
}

/** 平台 RBAC 身份凭证（`rbac1.<payload>.<sig>`）不是 ability 令牌。 */
function isPlatformIdentity(token) {
  return typeof token === "string" && /^rbac1\./.test(token.trim());
}

function abilityOf(body) {
  const raw = body.ability && typeof body.ability === "object" ? body.ability : body;
  const id = String(raw.id ?? raw.abilityId ?? raw.ability_id ?? "").trim();
  const version = raw.version === undefined ? undefined : String(raw.version);
  const digest = raw.digest === undefined ? undefined : String(raw.digest);
  return { id, version, digest };
}

/**
 * 注册路由。`authorizer` 缺省为 null（无 RBAC 池的部署）：此时不做策略裁决，
 * 但身份、撤销、令牌、配额这些**能力侧**规则仍然生效——门不能因为没配 RBAC 就敞开。
 */
export function registerAbilityCloudAccessRoutes(app, { store, resolveUser, authorizer = null, secret = null, now = () => Date.now(), ttlSec = 300, requireAttestation = true, wake = null, listHosted = null, hostProfileId = null } = {}) {
  if (!store) throw new TypeError("registerAbilityCloudAccessRoutes requires a cloud access store");
  if (typeof resolveUser !== "function") throw new TypeError("registerAbilityCloudAccessRoutes requires resolveUser(req)");

  const tokenSecret = secret ?? process.env.FACET_ABILITY_TOKEN_SECRET ?? null;

  async function gate(req, res, action, resource) {
    const user = resolveUser(req);
    const subject = subjectOf(user);
    if (!subject) {
      res.status(401).json({ ok: false, error: "login_required", code: "ability_login_required", message: "云端能力需要已登录的设备身份", loginUrl: "/auth/login" });
      return null;
    }
    // 把已解析的主体挂到 req 上：下游靠它区分"Authorization 里这枚 Bearer 是平台身份"还是
    // "是 ability 令牌"。gate 是唯一解析点，不重复解析身份。
    req.user = user;
    // 动作与资源必须先自洽：动作在 ability-actions/1 表里、资源落在它的资源族内。
    // 不通过按**我方契约错误**处理（500），不是 403——否则客户会以为是自己没权限。
    const spec = resolveAbilityAction(action, resource);
    if (!spec.ok) {
      res.status(500).json({
        ok: false,
        error: "action_contract_violation",
        code: spec.code,
        action: spec.action ?? action,
        resource: spec.resource ?? resource ?? null,
        message: spec.reason ?? "动作与资源不自洽（实现契约错误，不是权限问题）",
      });
      return null;
    }
    if (!authorizer) return { subject, user };
    const verdict = await authorizer.authorize({ req, resolveUser, action, resource, audit: true });
    if (!verdict.allowed) {
      res.status(403).json({
        ok: false,
        error: "not_allowed",
        code: "ability_action_not_allowed",
        action,
        resource,
        reason: verdict.reason ?? null,
        decisionId: verdict.decisionId ?? null,
      });
      return null;
    }
    return { subject, user };
  }

  // 请求作用域的错误网：能力面任一处理器抛错只坏这一条请求，不把整个 gateway 带走。
  // 生产实证（2027-01-02）：`/token` 里漏了 await，PG 后端的 `store.getGrant` 返回 Promise，
  // `grant.tools.includes` 抛 TypeError → unhandledRejection → 进程退出、所有租户一起掉线。
  // 兜底不等于掩盖：仍然回 500 + code，日志里能看到原因，只是不再用整进程陪葬。
  const route = (method, path, handler) => app[method](path, (req, res) => {
    return Promise.resolve()
      .then(() => handler(req, res))
      .catch((err) => {
        const body = { ok: false, error: "ability_cloud_route_error", code: "ability_cloud_route_error", message: String(err?.message || err) };
        if (res.headersSent) { try { res.end(); } catch { /* 连接已经断了 */ } return; }
        res.status(500).json(body);
      });
  });

  // ── 目录：云端有哪些能力真的能承担（客户在本机先"看见"，再决定调不调）────────
  route("get", `${BASE}/catalog`, async (req, res) => {
    const ctx = await gate(req, res, ABILITY_ACTIONS.catalog, "ability-catalog:*");
    if (!ctx) return undefined;
    let hosted = [];
    if (typeof listHosted === "function") {
      hosted = (await Promise.resolve(listHosted({ subject: ctx.subject }))) ?? [];
    }
    const catalog = buildCloudCatalog({ abilities: hosted, now: now(), hostProfileId: hostProfileId ?? null });
    return res.json({ ok: true, catalog });
  });

  // ── 动作表：客户端与策略工具据此对齐，不用去读路由代码猜字符串 ──────────────
  route("get", `${BASE}/actions`, async (req, res) => {
    const ctx = await gate(req, res, ABILITY_ACTIONS.actions, "ability-actions:*");
    if (!ctx) return undefined;
    res.setHeader("cache-control", "no-cache");
    return res.json({ ok: true, ...listAbilityActions() });
  });

  // ── 设备 ──────────────────────────────────────────────────────────────────
  // 挑战一次性：发出去的 nonce 用过即作废（重放同一份签名拿不到第二台设备）。
  const challenges = new Map(); // nonce → challenge

  route("post", `${BASE}/devices/challenge`, async (req, res) => {
    const body = bodyOf(req);
    const deviceId = String(body.deviceId ?? body.device_id ?? "").trim();
    if (!deviceId) return res.status(400).json({ ok: false, error: "device_id_required" });
    const ctx = await gate(req, res, ABILITY_ACTIONS.pair, `device:${deviceId}`);
    if (!ctx) return undefined;
    const issued = createDeviceChallenge({ deviceId, now: now(), ttlSec: body.ttlSec ?? 120 });
    if (!issued.ok) return res.status(400).json({ ok: false, error: issued.code });
    challenges.set(issued.challenge.nonce, { ...issued.challenge, subject: ctx.subject });
    return res.json({ ok: true, challenge: { deviceId: issued.challenge.deviceId, nonce: issued.challenge.nonce, expiresAt: issued.challenge.expiresAt, message: issued.challenge.message } });
  });

  route("post", `${BASE}/devices`, async (req, res) => {
    const body = bodyOf(req);
    const deviceId = String(body.deviceId ?? body.device_id ?? "").trim();
    if (!deviceId) return res.status(400).json({ ok: false, error: "device_id_required" });
    const ctx = await gate(req, res, ABILITY_ACTIONS.pair, `device:${deviceId}`);
    if (!ctx) return undefined;

    const nonce = String(body.nonce ?? "").trim();
    const pending = nonce ? challenges.get(nonce) : null;
    if (requireAttestation) {
      if (!pending) return res.status(401).json({ ok: false, error: "challenge_missing", code: "ability_device_challenge_missing", message: "先取挑战再配对：没有 nonce 不做登记" });
      if (pending.subject !== ctx.subject) return res.status(403).json({ ok: false, error: "challenge_subject_mismatch", code: "ability_device_binding_mismatch" });
      const verdict = verifyDeviceAttestation({ challenge: pending, deviceId, publicKey: body.publicKey ?? body.public_key, signature: body.signature, now: now() });
      if (!verdict.ok) return res.status(403).json({ ok: false, error: "attestation_failed", code: verdict.code, message: verdict.errors?.[0] ?? null });
      challenges.delete(nonce); // 一次性
      const device = await store.pairDevice({ subject: ctx.subject, deviceId, name: body.name ?? null, publicKey: verdict.publicKeyPem, at: now() });
      return res.status(201).json({ ok: true, attested: true, device: { deviceId: device.deviceId, name: device.name, pairedAt: device.pairedAt, revokedAt: device.revokedAt } });
    }
    const device = await store.pairDevice({ subject: ctx.subject, deviceId, name: body.name ?? null, at: now() });
    return res.status(201).json({ ok: true, attested: false, device: { deviceId: device.deviceId, name: device.name, pairedAt: device.pairedAt, revokedAt: device.revokedAt } });
  });

  route("get", `${BASE}/devices`, async (req, res) => {
    const ctx = await gate(req, res, ABILITY_ACTIONS.list_devices, "device:*");
    if (!ctx) return undefined;
    const devices = store.listDevices({ subject: ctx.subject }).map((d) => ({
      deviceId: d.deviceId,
      name: d.name,
      pairedAt: d.pairedAt,
      revokedAt: d.revokedAt,
      status: d.revokedAt ? "revoked" : "active",
    }));
    return res.json({ ok: true, devices, count: devices.length });
  });

  route("post", `${BASE}/devices/revoke`, async (req, res) => {
    const body = bodyOf(req);
    const deviceId = String(body.deviceId ?? body.device_id ?? "").trim();
    if (!deviceId) return res.status(400).json({ ok: false, error: "device_id_required" });
    const ctx = await gate(req, res, ABILITY_ACTIONS.revoke, `device:${deviceId}`);
    if (!ctx) return undefined;
    const device = await store.revokeDevice({ subject: ctx.subject, deviceId, at: now() });
    if (!device) return res.status(404).json({ ok: false, error: "device_not_found" });
    return res.json({ ok: true, device: { deviceId: device.deviceId, revokedAt: device.revokedAt } });
  });

  // ── 令牌 ──────────────────────────────────────────────────────────────────
  route("post", `${BASE}/token`, async (req, res) => {
    if (!tokenSecret) {
      return res.status(503).json({ ok: false, error: "token_secret_missing", message: "FACET_ABILITY_TOKEN_SECRET 未配置：拒绝签发而不是用默认密钥兜底" });
    }
    const body = bodyOf(req);
    const deviceId = String(body.deviceId ?? body.device_id ?? "").trim();
    const ability = abilityOf(body);
    const ctx = await gate(req, res, ABILITY_ACTIONS.mint, `ability:${ability.id}`);
    if (!ctx) return undefined;

    const device = await store.getDevice({ subject: ctx.subject, deviceId });
    if (!device) return res.status(404).json({ ok: false, error: "device_not_paired", code: "ability_login_required" });
    if (device.revokedAt) return res.status(403).json({ ok: false, error: "device_revoked", code: "ability_device_revoked" });

    const grant = await store.getGrant({ subject: ctx.subject, abilityId: ability.id });
    if (!grant) return res.status(403).json({ ok: false, error: "grant_missing", code: "ability_grant_missing", abilityId: ability.id });

    // 令牌是授权与请求的交集：请求要的工具必须都在授权里，版本/摘要也必须对得上。
    const requested = Array.isArray(body.tools) ? body.tools.map(String) : grant.tools;
    const outside = requested.filter((t) => !grant.tools.includes(t));
    if (outside.length > 0) {
      return res.status(403).json({ ok: false, error: "tool_not_granted", code: "ability_tool_not_granted", tools: outside });
    }
    if (grant.version && ability.version && grant.version !== ability.version) {
      return res.status(409).json({ ok: false, error: "version_not_granted", code: "ability_token_scope_mismatch", field: "version" });
    }
    if (grant.digest && ability.digest && grant.digest !== ability.digest) {
      return res.status(409).json({ ok: false, error: "digest_not_granted", code: "ability_token_scope_mismatch", field: "digest" });
    }

    const minted = mintAbilityToken({
      scope: {
        tenant: ctx.subject,
        sub: { type: "device", id: device.deviceId },
        abilities: [{ id: ability.id, version: ability.version ?? grant.version ?? "", digest: ability.digest ?? grant.digest ?? "", tools: requested }],
        quota: grant.quota,
      },
      secret: tokenSecret,
      now: now(),
      ttlSec: body.ttlSec ?? body.ttl_sec ?? ttlSec,
    });
    if (!minted.ok) return res.status(500).json({ ok: false, error: minted.code });
    return res.json({ ok: true, token: minted.token, expiresAt: minted.claims.exp, summary: summarizeAbilityToken(minted.claims) });
  });

  // ── 授权：五元组写入 / 列表 / 收回 ────────────────────────────────────────
  // 授权是"谁能用哪个版本、哪些工具、多少额度、到什么时候"，令牌与裁决都只能更窄，
  // 不能更宽。写入口自己校验形状，不把非法授权落库（落库后再拦就晚了）。
  function grantShape(body) {
    const ability = abilityOf(body);
    const errors = [];
    if (!ability.id) errors.push("abilityId 必填");
    const tools = Array.isArray(body.tools) ? [...new Set(body.tools.map((t) => String(t).trim()).filter(Boolean))].sort() : [];
    if (tools.length === 0) errors.push("tools 必须是非空字符串数组（空授权等于没授权）");
    const quota = body.quota === undefined || body.quota === null ? null : body.quota;
    if (quota !== null && (typeof quota !== "object" || Array.isArray(quota))) errors.push("quota 必须是对象或省略");
    if (quota && quota.calls !== undefined && (!Number.isInteger(Number(quota.calls)) || Number(quota.calls) < 0)) errors.push("quota.calls 必须是非负整数");
    if (quota && quota.seconds !== undefined && (!Number.isFinite(Number(quota.seconds)) || Number(quota.seconds) < 0)) errors.push("quota.seconds 必须是非负数");
    const rawExpiry = body.expiresAt ?? body.expires_at ?? null;
    let expiresAt = null;
    if (rawExpiry !== null) {
      const ms = typeof rawExpiry === "number" ? rawExpiry : Date.parse(String(rawExpiry));
      if (!Number.isFinite(ms)) errors.push("expiresAt 必须是毫秒时间戳或可解析的时间");
      else if (ms <= now()) errors.push("expiresAt 必须晚于当前时间（零有效期授权等于没授权）");
      else expiresAt = ms;
    }
    return {
      errors,
      grant: {
        abilityId: ability.id,
        version: ability.version ?? null,
        digest: ability.digest ?? null,
        tools,
        quota: quota ? { calls: quota.calls === undefined ? undefined : Number(quota.calls), seconds: quota.seconds === undefined ? undefined : Number(quota.seconds) } : null,
        expiresAt,
      },
    };
  }

  route("put", `${BASE}/grants`, async (req, res) => {
    const body = bodyOf(req);
    const ctx = await gate(req, res, ABILITY_ACTIONS.grant, `ability:${String(body.abilityId ?? body.ability_id ?? body.id ?? "")}`);
    if (!ctx) return undefined;
    const { errors, grant } = grantShape(body);
    if (errors.length > 0) return res.status(400).json({ ok: false, error: "grant_invalid", errors });
    const stored = await store.setGrant({ subject: ctx.subject, ...grant });
    return res.status(201).json({
      ok: true,
      grant: { abilityId: stored.abilityId, version: stored.version, digest: stored.digest, tools: stored.tools, quota: stored.quota, expiresAt: stored.expiresAt },
    });
  });

  route("get", `${BASE}/grants`, async (req, res) => {
    const ctx = await gate(req, res, ABILITY_ACTIONS.list_grants, "ability-grant:*");
    if (!ctx) return undefined;
    const grants = await Promise.resolve(store.listGrants({ subject: ctx.subject }));
    // 授权里没有凭据，只有形状；原样回给客户端是为了让它自己算"这次能不能发得出令牌"。
    return res.json({ ok: true, grants });
  });

  route("delete", `${BASE}/grants`, async (req, res) => {
    const body = bodyOf(req);
    const abilityId = String(body.abilityId ?? body.ability_id ?? "").trim();
    const ctx = await gate(req, res, ABILITY_ACTIONS.revoke_grant, `ability:${abilityId}`);
    if (!ctx) return undefined;
    if (!abilityId) return res.status(400).json({ ok: false, error: "grant_invalid", errors: ["abilityId 必填"] });
    const removed = await store.revokeGrant({ subject: ctx.subject, abilityId });
    if (!removed) return res.status(404).json({ ok: false, error: "grant_not_found" });
    return res.json({ ok: true, grant: { abilityId: removed.abilityId, revoked: true } });
  });

  // ── 计量：采样写入 + 只读复算报表（只做数据，不做价目）──────────────────
  route("post", `${BASE}/metering/samples`, async (req, res) => {
    const body = bodyOf(req);
    const ctx = await gate(req, res, ABILITY_ACTIONS.decide, `ability:${String(body.abilityId ?? body.ability_id ?? "")}`);
    if (!ctx) return undefined;
    // subject 强制取自已认证身份：样本不能替别人记账。
    const normalized = normalizeMeteringSample({ ...body, subject: ctx.subject });
    if (!normalized.ok) return res.status(400).json({ ok: false, error: "sample_invalid", errors: normalized.errors });
    const { sample, attribution } = attributeSample(normalized.sample);
    const stored = await store.recordMeteringSample(sample);
    return res.status(201).json({
      ok: true,
      traceId: sample.traceId,
      duplicate: stored === null,
      attribution,
      // 归因不到就明说：unknown 是可见状态，不是静默失败。
      attributed: attribution.ok,
    });
  });

  route("get", `${BASE}/metering/report`, async (req, res) => {
    const ctx = await gate(req, res, ABILITY_ACTIONS.metering, "ability-metering:*");
    if (!ctx) return undefined;
    const samples = await Promise.resolve(store.listMeteringSamples({ subject: ctx.subject }));
    const report = recomputeUsage(samples);
    return res.json({ ok: true, report });
  });

  // ── 自助面：我有什么、用了多少、还剩多少 ─────────────────────────────────
  // 这是客户侧第一次能自己回答"我这套云端能力现在什么状态"，不必找我方运维。
  // 只读本主体的行（subject 强制取自已认证身份），不跨租户聚合。
  route("get", `${BASE}/self`, async (req, res) => {
    const ctx = await gate(req, res, ABILITY_ACTIONS.self, "ability-cloud-access:self");
    if (!ctx) return undefined;
    const devices = (await Promise.resolve(store.listDevices?.({ subject: ctx.subject }))) ?? [];
    const grants = (await Promise.resolve(store.listGrants({ subject: ctx.subject }))) ?? [];
    // 用法先取齐再组 self：`buildAbilityCloudSelf` 的 usageOf 是同步回调，而 PG 后端的
    // `store.getUsage` 是 Promise——在回调里直接调会把 Promise 当用量塞进去（静默错数）。
    const usageCache = new Map();
    for (const grant of grants) {
      const abilityId = String(grant?.abilityId ?? "").trim();
      if (!abilityId || usageCache.has(abilityId)) continue;
      usageCache.set(abilityId, (await Promise.resolve(store.getUsage?.({ subject: ctx.subject, abilityId }))) ?? null);
    }
    const usageOf = (abilityId) => usageCache.get(String(abilityId ?? "").trim()) ?? null;
    const self = buildAbilityCloudSelf({
      subject: ctx.subject,
      hostProfileId: hostProfileId ?? null,
      devices,
      grants,
      usageOf,
      now: now(),
    });
    res.setHeader("cache-control", "no-store");
    return res.json({ ok: true, self });
  });

  // ── 裁决一次调用 ──────────────────────────────────────────────────────────
  route("post", `${BASE}/decide`, async (req, res) => {
    if (!tokenSecret) {
      return res.status(503).json({ ok: false, error: "token_secret_missing", message: "FACET_ABILITY_TOKEN_SECRET 未配置：无法校验令牌" });
    }
    const body = bodyOf(req);
    const deviceId = String(body.deviceId ?? body.device_id ?? "").trim();
    const ability = abilityOf(body);
    const tool = body.tool === undefined ? undefined : String(body.tool);
    const ctx = await gate(req, res, ABILITY_ACTIONS.decide, `ability:${ability.id}`);
    if (!ctx) return undefined;

    const device = await store.getDevice({ subject: ctx.subject, deviceId });
    const grant = await store.getGrant({ subject: ctx.subject, abilityId: ability.id });
    const result = decideAbilityAccess({
      ability,
      service: body.service ?? null,
      auth: body.auth,
      device,
      token: tokenOf(req, body),
      secret: tokenSecret,
      now: now(),
      grant,
      usage: await store.getUsage({ subject: ctx.subject, abilityId: ability.id }),
      tool,
    });

    if (result.allow) await store.bumpUsage({ subject: ctx.subject, abilityId: ability.id, calls: 1, seconds: 0, at: now() });
    const line = { ...accessDecisionLine(result), subject: ctx.subject };
    const status = result.allow ? 200 : 403;
    return res.status(status).json({ ok: result.allow, allow: result.allow, limited: result.limited, code: result.code, reason: result.reason, decision: line });
  });

  // ── 按需唤醒 ─────────────────────────────────────────────────────────────
  // 关键顺序：先过访问门（身份/令牌/授权/配额），**门不过就不起进程**。
  // 起不起来由注入的 executor 决定（真子进程 / pod / 沙箱），这里只管把租约与拒绝原因说清楚。
  route("post", `${BASE}/wake`, async (req, res) => {
    if (!wake) {
      return res.status(503).json({ ok: false, error: "wake_unavailable", code: "ability_wake_unavailable", message: "云端唤醒执行器未配置" });
    }
    if (!tokenSecret) {
      return res.status(503).json({ ok: false, error: "token_secret_missing", message: "FACET_ABILITY_TOKEN_SECRET 未配置：无法校验令牌" });
    }
    const body = bodyOf(req);
    const deviceId = String(body.deviceId ?? body.device_id ?? "").trim();
    const sessionId = String(body.sessionId ?? body.session_id ?? "").trim();
    const ability = abilityOf(body);
    const ctx = await gate(req, res, ABILITY_ACTIONS.wake, `ability:${ability.id}`);
    if (!ctx) return undefined;

    const device = await store.getDevice({ subject: ctx.subject, deviceId });
    const grant = await store.getGrant({ subject: ctx.subject, abilityId: ability.id });
    const decision = decideAbilityAccess({
      ability,
      service: body.service ?? null,
      auth: body.auth,
      device,
      token: tokenOf(req, body),
      secret: tokenSecret,
      now: now(),
      grant,
      usage: await store.getUsage({ subject: ctx.subject, abilityId: ability.id }),
      tool: body.tool === undefined ? undefined : String(body.tool),
    });
    if (!decision.allow) {
      return res.status(403).json({ ok: false, allow: false, code: decision.code, reason: decision.reason, decision: { ...accessDecisionLine(decision), subject: ctx.subject } });
    }

    // 每次唤醒前先扫一遍：到点的 idle 槽真停，warm 过期的真销毁，不靠后台定时器也能收敛。
    const swept = typeof wake.sweep === "function" ? wake.sweep() : null;
    const lease = wake.acquire({ sessionId: sessionId || `subject:${ctx.subject}`, meta: { subject: ctx.subject, abilityId: ability.id, version: ability.version ?? null } });
    if (!lease.ok) {
      const status = lease.code === "ability_wake_capacity_exhausted" ? 429 : 503;
      return res.status(status).json({ ok: false, allow: true, code: lease.code, error: lease.error ?? null, decision: { ...accessDecisionLine(decision), subject: ctx.subject } });
    }
    await store.bumpUsage({ subject: ctx.subject, abilityId: ability.id, calls: 1, seconds: 0, at: now() });
    return res.json({ ok: true, allow: true, lease, swept, decision: { ...accessDecisionLine(decision), subject: ctx.subject } });
  });

  // ── 真调用：门 → 唤醒（或复用）→ 执行 → 续命 ─────────────────────────────
  // 这是"云端 ability 能干活"的入口。顺序不能变：**门不过就不起进程、不执行任何东西**。
  // 执行本身交给 executor 的 invoke（它拿到 runner 的 handle，handle 决定是真进程、pod 还是沙箱）。
  route("post", `${BASE}/invoke`, async (req, res) => {
    if (!wake) {
      return res.status(503).json({ ok: false, error: "wake_unavailable", code: "ability_wake_unavailable", message: "云端唤醒执行器未配置" });
    }
    if (!tokenSecret) {
      return res.status(503).json({ ok: false, error: "token_secret_missing", message: "FACET_ABILITY_TOKEN_SECRET 未配置：无法校验令牌" });
    }
    if (typeof wake.invoke !== "function") {
      return res.status(503).json({ ok: false, error: "invoke_unsupported", code: "ability_invoke_unsupported", message: "执行器不支持调用（只支持唤醒）" });
    }
    const body = bodyOf(req);
    const deviceId = String(body.deviceId ?? body.device_id ?? "").trim();
    const sessionId = String(body.sessionId ?? body.session_id ?? "").trim();
    const ability = abilityOf(body);
    const tool = String(body.tool ?? "").trim();
    const args = body.args === undefined ? null : body.args;
    const ctx = await gate(req, res, ABILITY_ACTIONS.invoke, `ability:${ability.id}`);
    if (!ctx) return undefined;

    const device = await store.getDevice({ subject: ctx.subject, deviceId });
    const grant = await store.getGrant({ subject: ctx.subject, abilityId: ability.id });
    const decision = decideAbilityAccess({
      ability,
      service: body.service ?? null,
      auth: body.auth,
      device,
      token: tokenOf(req, body),
      secret: tokenSecret,
      now: now(),
      grant,
      usage: await store.getUsage({ subject: ctx.subject, abilityId: ability.id }),
      tool,
    });
    if (!decision.allow) {
      return res.status(403).json({ ok: false, allow: false, code: decision.code, reason: decision.reason, decision: { ...accessDecisionLine(decision), subject: ctx.subject } });
    }

    const swept = typeof wake.sweep === "function" ? wake.sweep() : null;
    const out = await wake.invoke({
      sessionId: sessionId || `subject:${ctx.subject}`,
      tool,
      args,
      ability: { id: ability.id, version: ability.version ?? null, digest: ability.digest ?? null },
      timeoutMs: Number(body.timeoutMs) > 0 ? Number(body.timeoutMs) : null,
    });
    if (!out.ok) {
      const status =
        out.code === "ability_wake_capacity_exhausted"
          ? 429
          : out.code === "ability_invoke_timeout"
            ? 504
            : out.code === "ability_invoke_unsupported" || out.code === "ability_wake_failed" || out.code === "ability_worker_exited"
              ? 503
              : 500;
      return res.status(status).json({
        ok: false,
        allow: true,
        code: out.code,
        error: out.error ?? null,
        phase: out.phase ?? null,
        lease: out.lease ?? null,
        decision: { ...accessDecisionLine(decision), subject: ctx.subject },
      });
    }

    await store.bumpUsage({ subject: ctx.subject, abilityId: ability.id, calls: 1, seconds: Math.max(0, Math.round((out.durationMs ?? 0) / 1000)), at: now() });
    return res.json({
      ok: true,
      allow: true,
      executionId: `${ctx.subject}|${ability.id}@${ability.version ?? "-"}|${tool}|${sessionId || `subject:${ctx.subject}`}|${out.lease?.leaseId ?? "-"}`,
      lease: out.lease,
      durationMs: out.durationMs,
      result: out.result ?? null,
      swept,
      decision: { ...accessDecisionLine(decision), subject: ctx.subject },
    });
  });

  route("post", `${BASE}/wake/release`, async (req, res) => {
    if (!wake) {
      return res.status(503).json({ ok: false, error: "wake_unavailable", code: "ability_wake_unavailable" });
    }
    const body = bodyOf(req);
    const sessionId = String(body.sessionId ?? body.session_id ?? "").trim();
    const ctx = await gate(req, res, ABILITY_ACTIONS.release_wake, `ability:${body.abilityId ?? body.ability_id ?? "*"}`);
    if (!ctx) return undefined;
    const out = wake.release({ sessionId, reason: "client_release" });
    if (!out.ok) return res.status(404).json({ ok: false, code: out.code });
    return res.json({ ok: true, sessionId });
  });
}
