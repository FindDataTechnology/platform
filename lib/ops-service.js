// ── 运维能力服务（openspec: establish-tide-ops-capability）────────────────────
//
// 一个服务对象，四个写入口（issueJoin / enroll / report / rotate+revoke）和四个读 op
// （ops.nodes / ops.nodeEvents / ops.identities / ops.verdict）。路由只是薄封装，
// 逻辑都在这里，方便单测与将来换传输（HTTP / MCP / 会话工具调用）。
//
// 硬纪律：
//   · 凭据过期/撤登记 → 拒绝，且撤销不依赖缓存（每次读登记状态）
//   · proof 绑定 method/path/bodyHash/ts/nonce：凭据被拷走也不能冒用
//   · 读 op 走 read envelope：账本不可读 ok:false，可读零行 empty:true，"看不见"是 unknown

import {
  DEFAULT_CREDENTIAL_TTL_MS,
  DEFAULT_JOIN_TTL_MS,
  NODE_SCOPES,
  createAuthority,
  issueCredential,
  issueJoinToken,
  normalizeScopes,
  sha256Hex,
  verifyCredential,
  verifyProof,
  nodeSpiffeId,
} from "./node-identity.js";
import { createNodeEventStore } from "./node-events.js";

export const OPS_ABILITY = "tide-ops-capability";

const DDL = [
  `CREATE TABLE IF NOT EXISTS node_identities (
     node_id TEXT PRIMARY KEY,
     spiffe_id TEXT NOT NULL,
     platform TEXT,
     holder_spki TEXT NOT NULL,
     scopes TEXT NOT NULL,
     status TEXT NOT NULL,
     created_at BIGINT NOT NULL,
     updated_at BIGINT NOT NULL,
     last_seen_at BIGINT,
     credential_expires_at BIGINT,
     credential_serial TEXT
   )`,
  `CREATE TABLE IF NOT EXISTS node_join_tokens (
     token_hash TEXT PRIMARY KEY,
     node_id TEXT NOT NULL,
     scopes TEXT NOT NULL,
     expires_at BIGINT NOT NULL,
     used_at BIGINT,
     created_at BIGINT NOT NULL
   )`,
];

const toMs = (v) => (v === null || v === undefined ? null : Number(v));

function parseScopes(text) {
  try {
    const arr = JSON.parse(String(text ?? "[]"));
    return Array.isArray(arr) ? arr : [];
  } catch {
    return [];
  }
}

export function createOpsService({
  query,
  exec,
  authority,
  eventStore,
  now = () => Date.now(),
  credentialTtlMs = DEFAULT_CREDENTIAL_TTL_MS,
  joinTtlMs = DEFAULT_JOIN_TTL_MS,
  staleAfterMsDefault = 180_000,
} = {}) {
  if (typeof query !== "function") throw new Error("createOpsService 需要 query(sql, params)");
  const run = typeof exec === "function" ? exec : query;
  const ca = authority ?? createAuthority();
  const events = eventStore ?? createNodeEventStore({ query, exec });
  const seenNonces = new Map(); // nonce → 过期时间（单进程；多副本时换 PG 表）

  function consumeNonce(nodeId, nonce, ttlMs = 10 * 60 * 1000) {
    const key = `${nodeId}:${nonce}`;
    const current = now();
    for (const [k, exp] of seenNonces) if (exp <= current) seenNonces.delete(k);
    if (seenNonces.has(key)) return false;
    seenNonces.set(key, current + ttlMs);
    return true;
  }

  async function ensureSchema() {
    for (const stmt of DDL) await run(stmt, []);
    await events.ensureSchema();
  }

  async function readIdentity(nodeId) {
    const res = await query(
      `SELECT node_id, spiffe_id, platform, holder_spki, scopes, status, created_at, updated_at,
              last_seen_at, credential_expires_at, credential_serial
         FROM node_identities WHERE node_id = $1`,
      [String(nodeId)],
    );
    const r = res?.rows?.[0];
    if (!r) return null;
    return {
      nodeId: r.node_id,
      spiffeId: r.spiffe_id,
      platform: r.platform,
      holderSpki: r.holder_spki,
      scopes: parseScopes(r.scopes),
      status: r.status,
      createdAt: toMs(r.created_at),
      updatedAt: toMs(r.updated_at),
      lastSeenAt: toMs(r.last_seen_at),
      credentialExpiresAt: toMs(r.credential_expires_at),
      credentialSerial: r.credential_serial,
    };
  }

  // ── 写面 ───────────────────────────────────────────────────────────────

  /** 运维岗签发一次性 join token：明文只回这一次，库里只存 hash。 */
  async function issueJoin({ nodeId, scopes = ["report", "diagnose"], ttlMs = joinTtlMs, platform = null } = {}) {
    const issued = issueJoinToken({ nodeId, scopes, ttlMs, now: now() });
    await query(
      `INSERT INTO node_join_tokens (token_hash, node_id, scopes, expires_at, used_at, created_at)
       VALUES ($1, $2, $3, $4, NULL, $5)`,
      [issued.tokenHash, issued.nodeId, JSON.stringify(issued.scopes), issued.expiresAt, issued.createdAt],
    );
    return { ...issued, platform };
  }

  /** 机器首次注册：一次性 token → 24h 凭据。token 用完即废（used_at 落库）。 */
  async function enroll({ joinToken, holderSpki, platform = null } = {}) {
    const hash = sha256Hex(String(joinToken ?? ""));
    const res = await query(
      `SELECT token_hash, node_id, scopes, expires_at, used_at FROM node_join_tokens WHERE token_hash = $1`,
      [hash],
    );
    const row = res?.rows?.[0];
    if (!row) return { ok: false, code: "JOIN_TOKEN_UNKNOWN", http: 401, reason: "join token 不存在" };
    if (row.used_at !== null && row.used_at !== undefined) {
      return { ok: false, code: "JOIN_TOKEN_USED", http: 401, reason: "join token 已用过（一次性）" };
    }
    if (Number(row.expires_at) <= now()) return { ok: false, code: "JOIN_TOKEN_EXPIRED", http: 401, reason: "join token 已过期" };
    if (!holderSpki) return { ok: false, code: "HOLDER_KEY_REQUIRED", http: 400, reason: "缺少机器公钥（csr）" };

    const nodeId = String(row.node_id);
    const scopes = parseScopes(row.scopes);
    const at = now();
    await query(`UPDATE node_join_tokens SET used_at = $1 WHERE token_hash = $2`, [at, hash]);

    const existing = await readIdentity(nodeId);
    if (existing && existing.status === "revoked") {
      return { ok: false, code: "IDENTITY_REVOKED", http: 403, reason: "该机器登记已被撤销，需重新签发 join token 并显式解除" };
    }
    await query(
      `INSERT INTO node_identities (node_id, spiffe_id, platform, holder_spki, scopes, status, created_at, updated_at, last_seen_at, credential_expires_at, credential_serial)
       VALUES ($1, $2, $3, $4, $5, 'active', $6, $6, NULL, NULL, NULL)
       ON CONFLICT (node_id) DO UPDATE SET
         platform = COALESCE(EXCLUDED.platform, node_identities.platform),
         holder_spki = EXCLUDED.holder_spki,
         scopes = EXCLUDED.scopes,
         status = 'active',
         updated_at = EXCLUDED.updated_at`,
      [nodeId, nodeSpiffeId(nodeId), platform, holderSpki, JSON.stringify(normalizeScopes(scopes)), at],
    );

    const cred = issueCredential({ authority: ca, nodeId, scopes, holderSpki, ttlMs: credentialTtlMs, now: at });
    await query(
      `UPDATE node_identities SET credential_expires_at = $1, credential_serial = $2, updated_at = $3 WHERE node_id = $4`,
      [cred.expiresAt, cred.serial, at, nodeId],
    );
    await events.append({ nodeId, now: at, events: [{ kind: "identity.enroll", subject: nodeId, payload: { platform, scopes: normalizeScopes(scopes) } }] });
    return { ok: true, nodeId, credential: cred.credential, claims: cred.claims, expiresAt: cred.expiresAt };
  }

  async function authenticate({ nodeId, credential, proof, method, path, bodyHash } = {}) {
    const verified = verifyCredential({ credential, authority: ca, now: now() });
    if (!verified.ok) return { ok: false, http: 401, ...verified };
    const claims = verified.claims;
    if (claims.sub !== nodeSpiffeId(nodeId)) {
      return { ok: false, http: 401, code: "CREDENTIAL_SUBJECT_MISMATCH", reason: `凭据主体 ${claims.sub} 与 nodeId 不符` };
    }
    const identity = await readIdentity(nodeId);
    if (!identity) return { ok: false, http: 401, code: "IDENTITY_UNKNOWN", reason: "该机器未登记" };
    if (identity.status !== "active") return { ok: false, http: 403, code: "IDENTITY_REVOKED", reason: "该机器登记已撤销" };
    if (sha256Hex(Buffer.from(String(identity.holderSpki), "base64url")) !== claims.cnf) {
      return { ok: false, http: 401, code: "CREDENTIAL_CNF_MISMATCH", reason: "凭据绑定的公钥与当前登记不符（已轮换）" };
    }
    // 序列比对：轮换后旧凭据即使未过期也必须失效，否则"轮换"只是多发一张
    if (identity.credentialSerial && claims.jti !== identity.credentialSerial) {
      return { ok: false, http: 401, code: "CREDENTIAL_SUPERSEDED", reason: "凭据已被轮换，请使用最新凭据" };
    }
    const proofOut = verifyProof({
      holderSpki: identity.holderSpki,
      method,
      path,
      bodyHash,
      proof,
      now: now(),
    });
    if (!proofOut.ok) return { ok: false, http: 401, ...proofOut };
    if (!consumeNonce(nodeId, proofOut.nonce)) {
      return { ok: false, http: 401, code: "PROOF_REPLAY", reason: "nonce 重放，已拒绝" };
    }
    if (!identity.scopes.includes("report")) {
      return { ok: false, http: 403, code: "SCOPE_MISSING", reason: "该凭据没有 report scope" };
    }
    return { ok: true, identity, claims };
  }

  /** 上报事件（report scope）。 */
  async function report({ nodeId, credential, proof, method = "POST", path = "/api/ops/report", bodyHash, events: incoming = [] } = {}) {
    const auth = await authenticate({ nodeId, credential, proof, method, path, bodyHash });
    if (!auth.ok) return auth;
    const list = Array.isArray(incoming) ? incoming : [];
    const written = await events.append({ nodeId, now: now(), events: list });
    const at = now();
    await query(`UPDATE node_identities SET last_seen_at = $1, updated_at = $1 WHERE node_id = $2`, [at, nodeId]);
    return { ok: true, accepted: written.length, lastAt: written.at(-1)?.at ?? null, credentialExpiresAt: auth.identity.credentialExpiresAt };
  }

  /** 轮换：用当前凭据 + 证明换新凭据（可同时换机器公钥）。 */
  async function rotate({ nodeId, credential, proof, method = "POST", path = "/api/ops/rotate", bodyHash, newHolderSpki = null } = {}) {
    const auth = await authenticate({ nodeId, credential, proof, method, path, bodyHash });
    if (!auth.ok) return auth;
    const holderSpki = newHolderSpki || auth.identity.holderSpki;
    const at = now();
    const cred = issueCredential({ authority: ca, nodeId, scopes: auth.identity.scopes, holderSpki, ttlMs: credentialTtlMs, now: at });
    await query(
      `UPDATE node_identities SET holder_spki = $1, credential_expires_at = $2, credential_serial = $3, updated_at = $4 WHERE node_id = $5`,
      [holderSpki, cred.expiresAt, cred.serial, at, nodeId],
    );
    await events.append({ nodeId, now: at, events: [{ kind: "credential.rotate", subject: nodeId, payload: { serial: cred.serial, expiresAt: cred.expiresAt, rotatedHolder: Boolean(newHolderSpki) } }] });
    return { ok: true, nodeId, credential: cred.credential, claims: cred.claims, expiresAt: cred.expiresAt };
  }

  /** 撤销：撤登记即生效（下一次认证直接 403），不依赖 CRL/缓存。 */
  async function revoke({ nodeId, reason = null } = {}) {
    const identity = await readIdentity(nodeId);
    if (!identity) return { ok: false, code: "IDENTITY_UNKNOWN", http: 404, reason: "该机器未登记" };
    const at = now();
    await query(`UPDATE node_identities SET status = 'revoked', updated_at = $1 WHERE node_id = $2`, [at, nodeId]);
    if (events?.append) {
      await events.append({ nodeId, now: at, events: [{ kind: "credential.revoke", subject: nodeId, severity: "warn", payload: { reason } }] });
    }
    return { ok: true, nodeId, revokedAt: at };
  }

  /** 解除撤销（重新签发 join token 前必须显式做，避免"撤销"被静默绕过）。 */
  async function reinstate({ nodeId } = {}) {
    const at = now();
    await query(`UPDATE node_identities SET status = 'active', updated_at = $1 WHERE node_id = $2`, [at, nodeId]);
    return { ok: true, nodeId, reinstatedAt: at };
  }

  // ── 读 op（read envelope 片段）──────────────────────────────────────────

  async function readWorkNodes() {
    try {
      const res = await query(`SELECT node_id, heartbeat_at, json FROM work_nodes ORDER BY node_id`, []);
      return (res?.rows ?? []).map((r) => {
        let meta = {};
        try {
          meta = JSON.parse(r.json ?? "{}");
        } catch {
          meta = {};
        }
        return {
          nodeId: r.node_id,
          heartbeatAt: toMs(r.heartbeat_at),
          staleAfterMs: Number(meta.staleAfterMs ?? staleAfterMsDefault),
          platform: meta.platform ?? null,
          spaces: meta.spaces ?? meta.projects ?? null,
        };
      });
    } catch (error) {
      return { ok: false, reason: `work_nodes 不可读：${error?.message ?? error}`, code: "SOURCE_UNAVAILABLE" };
    }
  }

  /** ops.nodes：每台机器"在不在 + 最近经历了什么"，两条真相并排。 */
  async function opsNodes({ sampledAt } = {}) {
    const work = await readWorkNodes();
    const workOk = Array.isArray(work);
    let latest = new Map();
    try {
      latest = await events.latestByNode();
    } catch {
      latest = new Map();
    }
    const at = now();
    const data = (workOk ? work : []).map((w) => {
      const silentMs = w.heartbeatAt ? at - w.heartbeatAt : null;
      const state = silentMs === null ? "never_reported" : silentMs > w.staleAfterMs ? "silent" : "online";
      const last = latest.get(w.nodeId) ?? null;
      return {
        nodeId: w.nodeId,
        state,
        lastHeartbeatAgoMs: silentMs,
        staleAfterMs: w.staleAfterMs,
        platform: w.platform,
        lastEvent: last,
        identityStatus: "unknown",
        // 在线但没有事件 = 只知道"在"，不知道"经历了什么"
        evidenceGap: state === "online" && !last ? "online_without_events" : null,
      };
    });

    // 身份与事件里有、但心跳账本里没有的节点也要出现：它们有身份、在报事件，
    // 却没进调度账本 —— 这正是新机器刚接入时最容易被漏看的状态。
    const known = new Set(data.map((d) => d.nodeId));
    try {
      const ids = await query(`SELECT node_id, status, platform FROM node_identities ORDER BY node_id`, []);
      for (const r of ids?.rows ?? []) {
        if (known.has(r.node_id)) continue;
        const last = latest.get(r.node_id) ?? null;
        data.push({
          nodeId: r.node_id,
          state: last ? "reporting" : "never_reported",
          lastHeartbeatAgoMs: null,
          staleAfterMs: staleAfterMsDefault,
          platform: r.platform,
          identityStatus: r.status,
          lastEvent: last,
          evidenceGap: last ? "no_heartbeat_ledger" : "identity_only",
        });
      }
    } catch {
      /* 身份表不可读就不补这一块，别把整个读面拖垮 */
    }

    if (!data.length) {
      return {
        ok: workOk ? undefined : false,
        empty: workOk ? true : undefined,
        reason: workOk ? "账本里没有 node 心跳记录，也没有机器登记" : work.reason,
        code: workOk ? undefined : "SOURCE_UNAVAILABLE",
        // 空账本 ≠ 账本不可读：前者是"确实没有机器"，后者是"看不见"。label 必须分开，
        // 否则运维岗会把"空"读成"坏了"（或反过来）。
        sources: [
          workOk
            ? { id: "fleet.work_nodes", label: "Fleet 节点心跳账本（可读，无记录）" }
            : { id: "fleet.work_nodes", label: "Fleet 节点心跳账本（不可读）", missing: true },
        ],
        sampledAt,
      };
    }
    const sources = [{ id: "fleet.node_events", label: "节点事件账本" }, { id: "fleet.node_identities", label: "机器身份登记表" }];
    sources.unshift(
      workOk
        ? { id: "fleet.work_nodes", label: "Fleet 节点心跳账本" }
        : { id: "fleet.work_nodes", label: "Fleet 节点心跳账本（不可读，判定会降级）", missing: true },
    );
    return { data: data.sort((a, b) => a.nodeId.localeCompare(b.nodeId)), workLedgerOk: workOk, sources, sampledAt };
  }

  /** ops.nodeEvents：回放一台机器的经历。 */
  async function opsNodeEvents({ nodeId, since = null, until = null, kinds = null, limit = 200 } = {}, { sampledAt } = {}) {
    if (!nodeId) return { ok: false, code: "NODE_ID_REQUIRED", reason: "需要 nodeId", sampledAt };
    try {
      const out = await events.replay({ nodeId, since, until, kinds, limit, now: now() });
      if (!out.ok) return { ...out, sampledAt };
      if (!out.events.length) {
        return {
          empty: true,
          reason: out.outsideWindow ? "查询窗口早于事件保留窗口：该期间看不见，不等于无事发生" : "窗口内无事件",
          outsideWindow: out.outsideWindow,
          data: [],
          sources: [{ id: "fleet.node_events", label: `节点事件账本（${nodeId}）` }],
          sampledAt,
        };
      }
      return {
        data: out.events,
        outsideWindow: out.outsideWindow,
        sources: [{ id: "fleet.node_events", label: `节点事件账本（${nodeId}）` }],
        sampledAt,
      };
    } catch (error) {
      return { ok: false, code: "SOURCE_UNAVAILABLE", reason: `事件账本不可读：${error?.message ?? error}`, sampledAt };
    }
  }

  /** ops.identities：登记清单（不回传公钥全文，只给指纹前缀）。 */
  async function opsIdentities({ sampledAt } = {}) {
    const res = await query(
      `SELECT node_id, spiffe_id, platform, holder_spki, scopes, status, created_at, last_seen_at, credential_expires_at
         FROM node_identities ORDER BY node_id`,
      [],
    );
    const data = (res?.rows ?? []).map((r) => ({
      nodeId: r.node_id,
      spiffeId: r.spiffe_id,
      platform: r.platform,
      scopes: parseScopes(r.scopes),
      status: r.status,
      holderFingerprint: sha256Hex(Buffer.from(String(r.holder_spki), "base64url")).slice(0, 16),
      createdAt: toMs(r.created_at),
      lastSeenAt: toMs(r.last_seen_at),
      credentialExpiresAt: toMs(r.credential_expires_at),
    }));
    if (!data.length) return { empty: true, reason: "还没有机器登记", sources: [{ id: "fleet.node_identities", label: "机器身份登记表" }], sampledAt };
    return { data, sources: [{ id: "fleet.node_identities", label: "机器身份登记表" }], sampledAt };
  }

  /** ops.verdict：分数判定 —— 看不见必须是 unknown，不许算成健康。 */
  async function opsVerdict({ sampledAt } = {}) {
    const nodes = await opsNodes({ sampledAt });
    const items = [];
    let level = "ok";

    if (nodes.ok === false) {
      return {
        data: { level: "unknown", items: [{ id: "ledger", level: "unknown", evidence: nodes.reason, action: "先修账本连接，再谈判定" }] },
        sources: nodes.sources ?? [],
        reason: "账本不可读，判定降级为 unknown",
        sampledAt,
      };
    }
    if (nodes.empty) {
      return {
        data: { level: "unknown", items: [{ id: "nodes", level: "unknown", evidence: "账本里既没有心跳也没有机器登记", action: "确认 fleet 是否在跑、节点是否 enroll" }] },
        reason: "无节点数据，无法判定",
        // 判定也是读面：没有 sources 的结论等于没有依据（读者无从复查）。
        sources: nodes.sources ?? [{ id: "fleet.work_nodes", label: "Fleet 节点心跳账本" }],
        sampledAt,
      };
    }

    const list = nodes.data ?? [];
    const silent = list.filter((n) => n.state === "silent");
    const never = list.filter((n) => n.state === "never_reported");
    const reporting = list.filter((n) => n.evidenceGap === "no_heartbeat_ledger");
    const onlineNoEvents = list.filter((n) => n.evidenceGap === "online_without_events");
    const revoked = list.filter((n) => n.identityStatus === "revoked");

    const withHeartbeat = list.filter((n) => n.state === "online" || n.state === "silent");
    if (silent.length && silent.length === withHeartbeat.length) {
      level = "incident";
      items.push({
        id: "pool-offline",
        level: "incident",
        evidence: `池内全部静默（${silent.length}/${withHeartbeat.length}），最久 ${Math.round(Math.max(...silent.map((n) => n.lastHeartbeatAgoMs || 0)) / 3600000)}h`,
        action: "检查节点电源/网络/服务是否存活；池内全离线时无法派活，先恢复一台",
      });
    } else if (silent.length) {
      level = "degraded";
      items.push({
        id: "nodes-silent",
        level: "degraded",
        evidence: `${silent.length} 台静默：${silent.map((n) => `${n.nodeId}(${Math.round((n.lastHeartbeatAgoMs || 0) / 60000)}m)`).join("、")}`,
        action: "对静默节点回放事件，确认是关机/断网/卡死",
      });
    }
    if (reporting.length) {
      if (level === "ok") level = "degraded";
      items.push({
        id: "reporting-without-heartbeat",
        level: "degraded",
        evidence: `${reporting.length} 台有身份且在报事件，但没进心跳账本（调度看不见它们）：${reporting.map((n) => n.nodeId).join("、")}`,
        action: "把这些机器的 nodeId 接进 fleet work 心跳，否则派活会绕过它们",
      });
    }
    if (onlineNoEvents.length) {
      if (level === "ok") level = "degraded";
      items.push({
        id: "events-missing",
        level: "degraded",
        evidence: `${onlineNoEvents.length} 台在线但账本里没有事件（只知道"在"，不知道"经历了什么"）`,
        action: "接上节点代理的事件上报（本 change 的 P1）",
      });
    }
    if (never.length) {
      if (level === "ok") level = "degraded";
      items.push({ id: "never-reported", level: "degraded", evidence: `${never.length} 台有登记但从未上报：${never.map((n) => n.nodeId).join("、")}`, action: "确认代理是否启动、join token 是否已用" });
    }
    if (revoked.length) {
      if (level === "ok") level = "degraded";
      items.push({ id: "revoked-identities", level: "degraded", evidence: `${revoked.length} 台身份已撤销但账本里仍有记录：${revoked.map((n) => n.nodeId).join("、")}`, action: "撤掉心跳/事件侧残留，避免僵尸节点影响判定" });
    }
    if (nodes.workLedgerOk === false) {
      if (level === "ok") level = "degraded";
      items.push({ id: "work-ledger-unreadable", level: "degraded", evidence: "work_nodes 心跳账本不可读，只能看到事件与身份", action: "检查 fleet 账本连接" });
    }

    for (const n of list.slice(0, 50)) {
      try {
        const chain = await events.verifyChain({ nodeId: n.nodeId });
        if (chain.ok === false) {
          level = "incident";
          items.push({ id: `chain-${n.nodeId}`, level: "incident", evidence: `${n.nodeId} 事件链在 ${chain.at} 断点：${chain.reason}`, action: "账本可能被改写，先取证再继续" });
        }
      } catch {
        /* 单台校验失败不放大成全局判定 */
      }
    }

    return {
      data: { level, items: items.length ? items : [{ id: "all-clear", level: "ok", evidence: `${list.length} 台在线且事件可回放`, action: null }] },
      sources: nodes.sources,
      sampledAt,
    };
  }

  // ── 受控动作注册表（tasks 5.1 的形状，执行器尚未接线）──────────────
  // 白名单刻意为空：能力可以先被问"你能做什么"，但答案必须是"现在什么也做不了"。
  const OPS_ACTIONS = Object.freeze([]);

  async function opsActions({ sampledAt } = {}) {
    const at = sampledAt ?? now();
    const data = OPS_ACTIONS.map((a) => ({ ...a }));
    return {
      ok: true,
      op: "ops.actions",
      sampledAt: at,
      data,
      empty: data.length === 0,
      reason: data.length === 0 ? "受控动作尚未开放：需先过审批门、幂等与回执（tasks 5.x），当前白名单为空" : null,
      // 白名单是代码里的注册表（不是某个外部账本）：来源要写清楚，读者才知道"没有动作"
      // 是机制决定，不是采集失败。
      sources: [{ id: "lib/ops-service.js:OPS_ACTIONS", label: "受控动作注册表（代码内白名单）" }],
    };
  }

  async function requestAction({ nodeId, action } = {}) {
    if (!nodeId) return { ok: false, http: 400, code: "NODE_REQUIRED", reason: "缺少目标机器" };
    if (!action) return { ok: false, http: 400, code: "ACTION_REQUIRED", reason: "缺少动作名" };
    const allowed = OPS_ACTIONS.find((a) => a.id === action);
    if (!allowed) {
      return {
        ok: false,
        http: 403,
        code: "ACTION_NOT_ALLOWED",
        reason: `动作 ${action} 不在受控白名单内（白名单当前为空）：拒绝下发，未写任何 action.* 事件`,
      };
    }
    return { ok: false, http: 501, code: "ACTION_NOT_IMPLEMENTED", reason: "动作已登记但执行器未接线" };
  }

  function providers() {
    return {
      [`${OPS_ABILITY}/ops.nodes`]: async ({ sampledAt }) => opsNodes({ sampledAt }),
      [`${OPS_ABILITY}/ops.nodeEvents`]: async ({ args, sampledAt }) =>
        opsNodeEvents({ nodeId: args?.nodeId, since: args?.since ?? null, until: args?.until ?? null, kinds: args?.kinds ?? null, limit: args?.limit ?? 200 }, { sampledAt }),
      [`${OPS_ABILITY}/ops.identities`]: async ({ sampledAt }) => opsIdentities({ sampledAt }),
      [`${OPS_ABILITY}/ops.verdict`]: async ({ sampledAt }) => opsVerdict({ sampledAt }),
      [`${OPS_ABILITY}/ops.actions`]: async ({ sampledAt }) => opsActions({ sampledAt }),
    };
  }

  return {
    ability: OPS_ABILITY,
    authority: ca,
    events,
    ensureSchema,
    issueJoin,
    enroll,
    report,
    rotate,
    revoke,
    reinstate,
    readIdentity,
    opsNodes,
    opsNodeEvents,
    opsIdentities,
    opsActions,
    requestAction,
    opsVerdict,
    providers,
  };
}

export { NODE_SCOPES };
