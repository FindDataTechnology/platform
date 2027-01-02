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

import { randomUUID } from "node:crypto";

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
import { boardMachines, boardRetired, boardSignals, boardSummary } from "./ops-board-view.js";

export const OPS_ABILITY = "tide-ops-capability";

const DDL = [
  // 平台 CA 的私钥：进程重启后必须还是同一把，否则所有已签发凭据同时失效（节点只能
  // 重新 join）。生产可用 OPS_CA_PRIVATE_KEY_PEM 覆盖成 KMS/secret 托管，库里这一行
  // 是"没配置时也不漂"的兜底。
  `CREATE TABLE IF NOT EXISTS ops_ca (
     id TEXT PRIMARY KEY,
     key_id TEXT NOT NULL,
     private_key_pem TEXT NOT NULL,
     created_at BIGINT NOT NULL,
     updated_at BIGINT NOT NULL
   )`,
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
  // 受控动作：一次下发一行。state 只走 accepted → running → done|failed，或
  // accepted|running → expired（超时）。action_id 由调用方给，重复调用必须幂等。
  `CREATE TABLE IF NOT EXISTS ops_action_requests (
     action_id TEXT PRIMARY KEY,
     node_id TEXT NOT NULL,
     action TEXT NOT NULL,
     args TEXT,
     state TEXT NOT NULL,
     requested_by TEXT,
     created_at BIGINT NOT NULL,
     claimed_at BIGINT,
     completed_at BIGINT,
     expires_at BIGINT NOT NULL,
     result TEXT,
     receipt_hash TEXT
   )`,
  `CREATE INDEX IF NOT EXISTS ops_action_requests_node_idx ON ops_action_requests (node_id, state)`,
  // 运维自己的心跳账：谁上报过、最后一次是什么时候。与 fleet.work_nodes（调度侧账本）
  // 是两本账——代理上报的机器不一定进调度表，只读调度表会把它们判成"没有心跳"。
  `CREATE TABLE IF NOT EXISTS ops_heartbeats (
     node_id TEXT PRIMARY KEY,
     last_at BIGINT NOT NULL,
     platform TEXT,
     updated_at BIGINT NOT NULL
   )`,
  // 链分叉的"结案"记录：并发写留下的分叉是既成事实（append-only 不改旧行），
  // 取证完就该有人给结论，否则同一条会永久把判定钉在 degraded，把新问题淹掉。
  // 记的是"哪个 node、哪个 at、哪类断点、谁在什么时候下的结论"，可复查（不是删告警）。
  `CREATE TABLE IF NOT EXISTS ops_chain_acks (
     node_id TEXT NOT NULL,
     at BIGINT NOT NULL,
     code TEXT NOT NULL,
     fork_of TEXT,
     note TEXT,
     created_at BIGINT NOT NULL,
     PRIMARY KEY (node_id, at, code)
   )`,
  // 退役记录：机器撤了、换了、或者是误注册留下的空壳，账本里仍留着它的历史（append-only 删不得）。
  // 没有这张表，一台退役的机器会永久以 revoked-identities / 静默 的形式把判定钉在 degraded，
  // 把真正要看的问题淹掉。退役 = "这台已经不在编，历史留着备查"，和链断点结案是一个道理。
  `CREATE TABLE IF NOT EXISTS ops_retired_nodes (
     node_id TEXT PRIMARY KEY,
     note TEXT,
     retired_at BIGINT NOT NULL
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

export const OPS_CA_ROW_ID = "ca";

/**
 * 取回平台 CA：env 优先（KMS/secret 托管），否则用账本里那一行；两者都没有才生成并落库。
 * 关键在于"重启不换 CA"——换了 CA，所有已签发凭据同时验签失败，表现成"机器集体掉线"。
 */
export async function loadOrCreateAuthority({ query, exec, env = process.env } = {}) {
  if (typeof query !== "function") throw new Error("loadOrCreateAuthority 需要 query(sql, params)");
  const run = typeof exec === "function" ? exec : query;
  const envPem = String(env?.OPS_CA_PRIVATE_KEY_PEM ?? env?.FACET_OPS_CA_KEY_PEM ?? "").trim();
  const keyId = String(env?.OPS_CA_KEY_ID ?? "facet-ops-ca-1");
  if (envPem) return { authority: createAuthority({ privateKeyPem: envPem, keyId }), source: "env", keyId };
  for (const stmt of DDL) {
    if (stmt.includes("ops_ca")) await run(stmt, []);
  }
  const read = async () => (await query(`SELECT key_id, private_key_pem FROM ops_ca WHERE id = $1`, [OPS_CA_ROW_ID]))?.rows?.[0] ?? null;
  const existing = await read();
  if (existing) {
    return {
      authority: createAuthority({ privateKeyPem: existing.private_key_pem, keyId: existing.key_id }),
      source: "ledger",
      keyId: existing.key_id,
    };
  }
  const fresh = createAuthority({ keyId });
  await run(
    `INSERT INTO ops_ca (id, key_id, private_key_pem, created_at, updated_at)
     VALUES ($1, $2, $3, $4, $4) ON CONFLICT (id) DO NOTHING`,
    [OPS_CA_ROW_ID, keyId, fresh.privateKeyPem, Date.now()],
  );
  // 竞态：并发启动的第二个进程可能先写入自己的 CA。以库里那行为准，绝不各签各的。
  const settled = await read();
  const pem = settled?.private_key_pem ?? fresh.privateKeyPem;
  return {
    authority: createAuthority({ privateKeyPem: pem, keyId: settled?.key_id ?? keyId }),
    source: settled && settled.private_key_pem !== fresh.privateKeyPem ? "ledger" : "generated",
    keyId: settled?.key_id ?? keyId,
  };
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
    // 每次上报本身就是"这台机器此刻活着"的证据，落进运维心跳账。失败不影响上报本身
    // （心跳账写不进去是运维侧的账本问题，不能让机器上报连带失败）。
    try {
      await query(
        `INSERT INTO ops_heartbeats (node_id, last_at, platform, updated_at)
         VALUES ($1, $2, $3, $2)
         ON CONFLICT (node_id) DO UPDATE SET
           last_at = EXCLUDED.last_at,
           platform = COALESCE(EXCLUDED.platform, ops_heartbeats.platform),
           updated_at = EXCLUDED.updated_at`,
        [nodeId, at, auth.identity?.platform ?? null],
      );
    } catch {
      /* 心跳账写失败不改变这次上报的结论 */
    }
    // 上报的响应就是机器的"取活口"：省一次往返，也让动作只有一个入口（不需要机器
    // 额外开一个常驻轮询）。取不到动作不影响这次上报本身。
    let pendingActions = [];
    try {
      pendingActions = await claimActions({ nodeId, limit: 5 });
    } catch {
      pendingActions = [];
    }
    return {
      ok: true,
      accepted: written.length,
      lastAt: written.at(-1)?.at ?? null,
      credentialExpiresAt: auth.identity.credentialExpiresAt,
      pendingActions,
    };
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
    // 心跳有两本账，必须并读：
    //  - fleet.work_nodes：调度侧账本（老机器、集群里的执行节点）
    //  - ops.heartbeats：运维代理上报账本（经代理接入的机器，可能压根不在调度表里）
    // 只读前者，新接入的机器会被判成"没有心跳账"，运维岗就会漏看它们。
    const errors = [];
    const merged = new Map();
    try {
      const res = await query(`SELECT node_id, heartbeat_at, json FROM work_nodes ORDER BY node_id`, []);
      for (const r of res?.rows ?? []) {
        let meta = {};
        try {
          meta = JSON.parse(r.json ?? "{}");
        } catch {
          meta = {};
        }
        merged.set(r.node_id, {
          nodeId: r.node_id,
          heartbeatAt: toMs(r.heartbeat_at),
          staleAfterMs: Number(meta.staleAfterMs ?? staleAfterMsDefault),
          platform: meta.platform ?? null,
          spaces: meta.spaces ?? meta.projects ?? null,
          ledger: "fleet.work_nodes",
        });
      }
    } catch (error) {
      errors.push(`work_nodes 不可读：${error?.message ?? error}`);
    }
    try {
      const res = await query(`SELECT node_id, last_at, platform FROM ops_heartbeats ORDER BY node_id`, []);
      for (const r of res?.rows ?? []) {
        const beat = toMs(r.last_at);
        const prev = merged.get(r.node_id);
        if (prev) {
          if (beat !== null && (prev.heartbeatAt === null || beat > prev.heartbeatAt)) prev.heartbeatAt = beat;
          prev.platform = prev.platform ?? r.platform ?? null;
          prev.ledger = "fleet.work_nodes+ops.heartbeats";
        } else {
          merged.set(r.node_id, {
            nodeId: r.node_id,
            heartbeatAt: beat,
            staleAfterMs: staleAfterMsDefault,
            platform: r.platform ?? null,
            spaces: null,
            ledger: "ops.heartbeats",
          });
        }
      }
    } catch (error) {
      errors.push(`ops_heartbeats 不可读：${error?.message ?? error}`);
    }
    if (!merged.size && errors.length) {
      return { ok: false, reason: errors.join("; "), code: "SOURCE_UNAVAILABLE" };
    }
    return [...merged.values()].sort((a, b) => a.nodeId.localeCompare(b.nodeId));
  }

  /** ops.nodes：每台机器"在不在 + 最近经历了什么"，两条真相并排。 */
  async function opsNodes({ sampledAt } = {}) {
    const work = await readWorkNodes();
    const workOk = Array.isArray(work);
    // 已撤销的机器退出「现在要看的机器」清单（它的历史仍在 append-only 账本里可回放）。
    // 不这么做的话，端到端演练节点这类已撤销身份会长期冒充"一台静默机器"，把判定染红。
    const revoked = new Set();
    const statusByNode = new Map();
    try {
      const rv = await query(`SELECT node_id, status FROM node_identities`, []);
      for (const r of rv?.rows ?? []) {
        statusByNode.set(r.node_id, r.status);
        if (r.status === "revoked") revoked.add(r.node_id);
      }
    } catch {
      /* 身份表不可读时不做这层过滤，也别把读面拖垮 */
    }
    let latest = new Map();
    try {
      latest = await events.latestByNode();
    } catch {
      latest = new Map();
    }
    const at = now();
    const visible = (workOk ? work : []).filter((w) => !(w.ledger === "ops.heartbeats" && revoked.has(w.nodeId)));
    const data = visible.map((w) => {
      const silentMs = w.heartbeatAt ? at - w.heartbeatAt : null;
      const state = silentMs === null ? "never_reported" : silentMs > w.staleAfterMs ? "silent" : "online";
      const last = latest.get(w.nodeId) ?? null;
      const identityStatus = statusByNode.get(w.nodeId) ?? "none";
      return {
        nodeId: w.nodeId,
        state,
        lastHeartbeatAgoMs: silentMs,
        staleAfterMs: w.staleAfterMs,
        platform: w.platform,
        lastEvent: last,
        heartbeatLedger: w.ledger ?? null,
        identityStatus,
        // 在线但没有事件分两种，处置完全不同：
        //   · 有 ops 身份却没事件 → 代理装了没在报（真缺口，判定要报）
        //   · 没有 ops 身份 → 这个执行位本来就没装代理（信息，不是故障；
        //     同一台物理机若有兄弟 node 在报事件，机器状态已由它代表）
        evidenceGap: state === "online" && !last
          ? (identityStatus === "active" ? "agent_no_events" : "no_agent")
          : null,
      };
    });

    // 身份与事件里有、但心跳账本里没有的节点也要出现：它们有身份、在报事件，
    // 却没进调度账本 —— 这正是新机器刚接入时最容易被漏看的状态。
    const known = new Set(data.map((d) => d.nodeId));
    try {
      const ids = await query(`SELECT node_id, status, platform FROM node_identities ORDER BY node_id`, []);
      for (const r of ids?.rows ?? []) {
        if (known.has(r.node_id)) continue;
        if (r.status === "revoked") continue;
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
            ? { id: "fleet.work_nodes", label: "节点心跳账本（可读，无记录）" }
            : { id: "fleet.work_nodes", label: "节点心跳账本（不可读）", missing: true },
        ],
        sampledAt,
      };
    }
    const sources = [{ id: "fleet.node_events", label: "节点事件账本" }, { id: "fleet.node_identities", label: "机器身份登记表" }];
    sources.unshift(
      workOk
        ? { id: "fleet.work_nodes", label: "节点心跳账本（调度 work_nodes + 运维代理 ops.heartbeats）" }
        : { id: "fleet.work_nodes", label: "节点心跳账本（不可读，判定会降级）", missing: true },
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
    const ackedChains = [];
    let level = "ok";

    // 已有结论的链断点（ops_chain_acks）：结案的不再重复举牌，但仍在返回里留痕，
    // 且只按 (nodeId, at, code) 精确匹配 —— 同一台机器上出现"新的"分叉照样会报。
    const chainAcks = new Set();
    const ackAtsByNode = new Map();
    const ackRows = new Map(); // `${node}|${at}` → {code, note, acknowledgedAt}
    try {
      const res = await query(`SELECT node_id, at, code, note, created_at FROM ops_chain_acks`, []);
      for (const r of res?.rows ?? []) {
        const key = `${r.node_id}|${Number(r.at)}`;
        chainAcks.add(`${key}|${r.code}`);
        ackRows.set(key, { code: r.code, note: r.note, acknowledgedAt: toMs(r.created_at) });
        if (!ackAtsByNode.has(r.node_id)) ackAtsByNode.set(r.node_id, new Set());
        ackAtsByNode.get(r.node_id).add(Number(r.at));
      }
    } catch {
      /* 结案表不可读时按"没结案"处理（宁可多报一条，也不静默吞掉） */
    }

    // 退役表：机器已经不在了，账本里的历史留着备查，但不能再让它参与"谁静默/谁没事件"的判定。
    // 不做这一步，一台退役机器会永久把判定钉在 degraded，把真正要看的问题淹掉。
    const retiredSet = new Set();
    let retiredRows = [];
    try {
      const res = await query(`SELECT node_id, note, retired_at FROM ops_retired_nodes`, []);
      retiredRows = (res?.rows ?? []).map((r) => ({ nodeId: r.node_id, note: r.note ?? null, retiredAt: toMs(r.retired_at) }));
      for (const r of retiredRows) retiredSet.add(r.nodeId);
    } catch {
      /* 退役表不可读：按"没有退役"处理（宁可多举一条，也不要静默吞掉一台在编机器） */
    }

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

    const all = nodes.data ?? [];
    const list = all.filter((n) => !retiredSet.has(n.nodeId));
    const silent = list.filter((n) => n.state === "silent");
    const never = list.filter((n) => n.state === "never_reported");
    const reporting = list.filter((n) => n.evidenceGap === "no_heartbeat_ledger");
    const onlineNoEvents = list.filter((n) => n.evidenceGap === "agent_no_events");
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
        const ackAts = ackAtsByNode.get(n.nodeId) ?? null;
        const chain = await events.verifyChain({ nodeId: n.nodeId, skip: ackAts });
        if (chain.ok === false) {
          const key = `${n.nodeId}|${Number(chain.at)}|${chain.code}`;
          if (chainAcks.has(key)) {
            ackedChains.push({ nodeId: n.nodeId, at: chain.at, code: chain.code });
            continue;
          }
          if (chain.code === "CHAIN_FORK") {
            // 并发写留下的分叉：性质是"两个写者抢同一个链头"，不是账本被改写。
            // 处置是加链闸（node_events_chain_guard）防再发，而不是当篡改去取证。
            if (level === "ok") level = "degraded";
            items.push({ id: `chain-${n.nodeId}`, level: "degraded", evidence: `${n.nodeId} 事件链在 ${chain.at} 处并发分叉（两个写者各挂了一条后继）`, action: "已由链闸 node_events_chain_guard 串行化；确认该机只有一份代理在写" });
          } else {
            level = "incident";
            items.push({ id: `chain-${n.nodeId}`, level: "incident", evidence: `${n.nodeId} 事件链在 ${chain.at} 断点：${chain.reason}`, action: "账本可能被改写，先取证再继续" });
          }
        } else if (ackAts) {
          // 校验通过但该机有结案记录：这是"曾经分叉过、已有人定过性"，留痕但不举牌。
          for (const at of ackAts) {
            const ack = ackRows.get(`${n.nodeId}|${at}`);
            ackedChains.push({ nodeId: n.nodeId, at, code: ack?.code ?? "CHAIN_FORK", acknowledgedAt: ack?.acknowledgedAt ?? null });
          }
        }
      } catch {
        /* 单台校验失败不放大成全局判定 */
      }
    }

    return {
      data: {
        level,
        items: items.length ? items : [{ id: "all-clear", level: "ok", evidence: `${list.length} 台在线且事件可回放`, action: null }],
        // 已结案的链断点：留痕，别让读者以为"从来没出过事"。
        acknowledged: ackedChains,
        // 已退役的机器同样留痕：它们的历史还在账本里，只是不再参与在编判定。
        retired: retiredRows,
      },
      sources: [
        ...(nodes.sources ?? []),
        ...(ackedChains.length ? [{ id: "fleet.ops_chain_acks", label: "链断点结案表" }] : []),
        ...(retiredRows.length ? [{ id: "fleet.ops_retired_nodes", label: "退役机器表" }] : []),
      ],
      sampledAt,
    };
  }

  // ── 受控动作（tasks 5.1–5.5）────────────────────────────────────────────
  // 首版只开一个只读动作 runDiagnostic：它不改机器状态，失败也不会让机器更糟。
  // installComponent / restartService 要等审批门 + 幂等在真机跑顺再开——"能给机器装东西"
  // 是这套能力最容易变成破坏面的地方。
  const OPS_ACTIONS = Object.freeze([
    {
      id: "runDiagnostic",
      title: "采集一次诊断：负载、磁盘、内存、服务状态",
      mutating: false,
      scope: "diagnose",
      ttlMs: 10 * 60 * 1000,
    },
  ]);

  const actionDef = (id) => OPS_ACTIONS.find((a) => a.id === id) ?? null;

  async function actionRows({ nodeId = null, limit = 20 } = {}) {
    const sql = nodeId
      ? `SELECT action_id, node_id, action, args, state, requested_by, created_at, claimed_at, completed_at, expires_at, result
           FROM ops_action_requests WHERE node_id = $1 ORDER BY created_at DESC LIMIT $2`
      : `SELECT action_id, node_id, action, args, state, requested_by, created_at, claimed_at, completed_at, expires_at, result
           FROM ops_action_requests ORDER BY created_at DESC LIMIT $1`;
    const params = nodeId ? [String(nodeId), Number(limit) || 20] : [Number(limit) || 20];
    const res = await query(sql, params);
    return (res?.rows ?? []).map((r) => ({
      actionId: r.action_id,
      nodeId: r.node_id,
      action: r.action,
      args: r.args ? JSON.parse(r.args) : {},
      state: r.state,
      requestedBy: r.requested_by,
      createdAt: toMs(r.created_at),
      claimedAt: toMs(r.claimed_at),
      completedAt: toMs(r.completed_at),
      expiresAt: toMs(r.expires_at),
      result: r.result ? JSON.parse(r.result) : null,
    }));
  }

  async function opsActions({ sampledAt } = {}) {
    const at = sampledAt ?? now();
    let recent = [];
    let ledgerOk = true;
    try {
      recent = await actionRows({ limit: 10 });
    } catch {
      ledgerOk = false;
    }
    return {
      ok: ledgerOk,
      op: "ops.actions",
      sampledAt: at,
      data: OPS_ACTIONS.map((a) => ({ ...a })),
      recent,
      reason: ledgerOk ? null : "动作账本不可读：白名单可读，但看不到历史下发",
      // 白名单是代码里的注册表（不是某个外部账本）：来源要写清楚，读者才知道"没有动作"
      // 是机制决定，不是采集失败。
      sources: [
        { id: "lib/ops-service.js:OPS_ACTIONS", label: "受控动作注册表（代码内白名单）" },
        ledgerOk
          ? { id: "fleet.ops_action_requests", label: "动作账本（下发/回执）" }
          : { id: "fleet.ops_action_requests", label: "动作账本（不可读）", missing: true },
      ],
    };
  }

  /** 下发一个动作。同一 actionId 重复调用返回既有状态，绝不重复排队。 */
  async function requestAction({ nodeId, action, args = {}, actionId = null, requestedBy = null } = {}) {
    if (!nodeId) return { ok: false, http: 400, code: "NODE_REQUIRED", reason: "缺少目标机器" };
    if (!action) return { ok: false, http: 400, code: "ACTION_REQUIRED", reason: "缺少动作名" };
    const def = actionDef(action);
    if (!def) {
      return {
        ok: false,
        http: 403,
        code: "ACTION_NOT_ALLOWED",
        reason: `动作 ${action} 不在受控白名单内（当前：${OPS_ACTIONS.map((a) => a.id).join(", ")}）：拒绝下发，未写任何 action.* 事件`,
      };
    }
    const identity = await readIdentity(nodeId);
    if (!identity) return { ok: false, http: 404, code: "IDENTITY_UNKNOWN", reason: "该机器未登记，不能下发动作" };
    if (identity.status !== "active") return { ok: false, http: 403, code: "IDENTITY_REVOKED", reason: "该机器登记已撤销，不能下发动作" };
    const at = now();
    const id = String(actionId ?? `act_${randomUUID().slice(0, 8)}`);
    const existing = await query(`SELECT state FROM ops_action_requests WHERE action_id = $1`, [id]);
    if (existing?.rows?.[0]) {
      return { ok: true, actionId: id, state: existing.rows[0].state, deduplicated: true };
    }
    const expiresAt = at + (def.ttlMs ?? 10 * 60 * 1000);
    await run(
      `INSERT INTO ops_action_requests (action_id, node_id, action, args, state, requested_by, created_at, expires_at)
       VALUES ($1,$2,$3,$4,'accepted',$5,$6,$7)`,
      [id, String(nodeId), action, JSON.stringify(args ?? {}), requestedBy, at, expiresAt],
    );
    await events.append({
      nodeId,
      now: at,
      events: [{ kind: "action.request", subject: action, payload: { actionId: id, action, args, requestedBy } }],
    });
    return { ok: true, actionId: id, state: "accepted", expiresAt };
  }

  /** 机器取活：accepted → running（UPDATE … WHERE state='accepted' 的 CAS，避免两台抢同一单）。 */
  async function claimActions({ nodeId, limit = 5 } = {}) {
    const at = now();
    const res = await query(
      `UPDATE ops_action_requests SET state = 'running', claimed_at = $1
         WHERE action_id IN (
           SELECT action_id FROM ops_action_requests
            WHERE node_id = $2 AND state = 'accepted' AND expires_at > $1
            ORDER BY created_at LIMIT $3
         ) RETURNING action_id, action, args, created_at, expires_at`,
      [at, String(nodeId), Number(limit) || 5],
    );
    return (res?.rows ?? []).map((r) => ({
      actionId: r.action_id,
      action: r.action,
      args: r.args ? JSON.parse(r.args) : {},
      createdAt: toMs(r.created_at),
      expiresAt: toMs(r.expires_at),
    }));
  }

  /** 回执：done|failed。机器凭据自证；不属于该机器的动作一律拒绝（不能替别人收工）。 */
  async function recordActionResult({
    nodeId,
    actionId,
    state,
    result = null,
    receiptHash = null,
    credential,
    proof,
    method = "POST",
    path = "/api/ops/act-result",
    bodyHash,
  } = {}) {
    const auth = await authenticate({ nodeId, credential, proof, method, path, bodyHash });
    if (!auth.ok) return auth;
    if (!actionId) return { ok: false, http: 400, code: "ACTION_ID_REQUIRED", reason: "缺少 actionId" };
    if (!["done", "failed"].includes(state)) {
      return { ok: false, http: 400, code: "STATE_INVALID", reason: `回执状态只能是 done|failed，收到 ${state}` };
    }
    const row = (await query(`SELECT node_id, action, state FROM ops_action_requests WHERE action_id = $1`, [actionId]))?.rows?.[0];
    if (!row) return { ok: false, http: 404, code: "ACTION_UNKNOWN", reason: "没有这个动作" };
    if (row.node_id !== String(nodeId)) return { ok: false, http: 403, code: "ACTION_NOT_YOURS", reason: "这个动作不是发给你的" };
    if (["done", "failed", "expired"].includes(row.state)) {
      return { ok: true, actionId, state: row.state, deduplicated: true };
    }
    const at = now();
    await run(
      `UPDATE ops_action_requests SET state = $1, completed_at = $2, result = $3, receipt_hash = $4 WHERE action_id = $5`,
      [state, at, result === null ? null : JSON.stringify(result), receiptHash, actionId],
    );
    await events.append({
      nodeId,
      now: at,
      events: [
        {
          kind: "action.result",
          subject: row.action,
          severity: state === "failed" ? "warn" : "info",
          payload: { actionId, state, result, receiptHash },
        },
      ],
    });
    return { ok: true, actionId, state, completedAt: at };
  }

  /** 超时：accepted/running 过了 expires_at → expired，并留事件（不静默吞掉）。 */
  async function sweepExpiredActions({ now: at = now() } = {}) {
    const res = await query(
      `UPDATE ops_action_requests SET state = 'expired', completed_at = $1
         WHERE state IN ('accepted','running') AND expires_at <= $1
         RETURNING action_id, node_id, action`,
      [at],
    );
    const rows = res?.rows ?? [];
    for (const r of rows) {
      await events.append({
        nodeId: r.node_id,
        now: at,
        events: [{ kind: "action.result", subject: r.action, severity: "warn", payload: { actionId: r.action_id, state: "expired" } }],
      });
    }
    return { ok: true, expired: rows.length };
  }

  /**
   * 心跳缺口：一条静默只记一次。gapKey = nodeId:lastHeartbeatAt —— 同一个"最后心跳"
   * 只算一个缺口；节点恢复后再掉会拿到新的 lastHeartbeatAt，那才是新缺口。
   */
  async function sweepHeartbeatGaps({ now: at = now() } = {}) {
    const work = await readWorkNodes();
    if (!Array.isArray(work)) return { ok: false, code: "SOURCE_UNAVAILABLE", reason: work.reason, gaps: 0 };
    let written = 0;
    const recorded = [];
    for (const w of work) {
      if (!w.heartbeatAt) continue;
      const silentMs = at - w.heartbeatAt;
      if (silentMs <= w.staleAfterMs) continue;
      const gapKey = `${w.nodeId}:${w.heartbeatAt}`;
      const past = await events.replay({ nodeId: w.nodeId, kinds: ["heartbeat.gap"], limit: 50, now: at });
      if (past.ok && past.events.some((e) => e?.payload?.gapKey === gapKey)) continue;
      await events.append({
        nodeId: w.nodeId,
        now: at,
        events: [
          {
            kind: "heartbeat.gap",
            subject: w.nodeId,
            severity: silentMs > w.staleAfterMs * 10 ? "error" : "warn",
            payload: { gapKey, silentMs, lastHeartbeatAt: w.heartbeatAt, staleAfterMs: w.staleAfterMs },
          },
        ],
      });
      written += 1;
      recorded.push({ nodeId: w.nodeId, silentMs });
    }
    return { ok: true, gaps: written, recorded };
  }

  /**
   * 链分叉结案：并发写留下的分叉是既成事实（append-only 不改旧行），取证完必须有人下结论。
   * 不结案，同一条会永久把判定钉在 degraded —— 告警被历史事实淹掉，新问题就看不见了。
   * 记的是"哪个 node、哪个 at、什么结论、谁下的"，可复查；不是删记录。
   */
  async function ackChain({ nodeId, at, code = "CHAIN_FORK", forkOf = null, note = null } = {}) {
    if (!nodeId || at === null || at === undefined) {
      return { ok: false, code: "ACK_ARGS_REQUIRED", reason: "结案需要 nodeId 与 at（分叉所在的时间戳）" };
    }
    const ts = now();
    await query(
      `INSERT INTO ops_chain_acks (node_id, at, code, fork_of, note, created_at)
       VALUES ($1, $2, $3, $4, $5, $6)
       ON CONFLICT (node_id, at, code) DO UPDATE SET note = EXCLUDED.note, created_at = EXCLUDED.created_at`,
      [String(nodeId), Number(at), String(code), forkOf, note, ts],
    );
    return { ok: true, nodeId: String(nodeId), at: Number(at), code: String(code), acknowledgedAt: ts };
  }

  async function listChainAcks({ nodeId = null } = {}) {
    const params = [];
    let where = "";
    if (nodeId) {
      params.push(String(nodeId));
      where = ` WHERE node_id = $1`;
    }
    const res = await query(`SELECT node_id, at, code, fork_of, note, created_at FROM ops_chain_acks${where} ORDER BY created_at DESC`, params);
    return {
      ok: true,
      data: (res?.rows ?? []).map((r) => ({
        nodeId: r.node_id,
        at: toMs(r.at),
        code: r.code,
        forkOf: r.fork_of,
        note: r.note,
        acknowledgedAt: toMs(r.created_at),
      })),
    };
  }

  /**
   * 退役一台机器：它在账本里的历史不动（append-only），但从"在编机队"里摘出去。
   * 与 revoke 的区别：revoke 是"不许它再写"，退役是"这台已经不归我管了"。
   * 两者都要，因为换机/报废/误注册这三种情况的处置不同。
   */
  async function retireNode({ nodeId, note = null } = {}) {
    if (!nodeId) return { ok: false, code: "RETIRE_ARGS_REQUIRED", reason: "退役需要 nodeId" };
    const ts = now();
    await query(
      `INSERT INTO ops_retired_nodes (node_id, note, retired_at)
       VALUES ($1, $2, $3)
       ON CONFLICT (node_id) DO UPDATE SET note = EXCLUDED.note, retired_at = EXCLUDED.retired_at`,
      [String(nodeId), note, ts],
    );
    return { ok: true, nodeId: String(nodeId), note, retiredAt: ts };
  }

  /** 复员：把退役记录撤掉（机器回来了、或退错了）。 */
  async function reinstateNode({ nodeId } = {}) {
    if (!nodeId) return { ok: false, code: "REINSTATE_ARGS_REQUIRED", reason: "复员需要 nodeId" };
    const res = await query(`DELETE FROM ops_retired_nodes WHERE node_id = $1`, [String(nodeId)]);
    return { ok: true, nodeId: String(nodeId), removed: res?.rowCount ?? 0 };
  }

  async function listRetiredNodes() {
    const res = await query(`SELECT node_id, note, retired_at FROM ops_retired_nodes ORDER BY retired_at DESC`, []);
    return {
      data: (res?.rows ?? []).map((r) => ({ nodeId: r.node_id, note: r.note ?? null, retiredAt: toMs(r.retired_at) })),
      sources: [{ id: "fleet.ops_retired_nodes", label: "退役机器表" }],
      sampledAt: now(),
    };
  }

  // 一张看板会同时加载 ops.board.summary 与 ops.board.signals，两者都要判定；判定要
  // 重放事件链（实测约 5s）。短 TTL 记忆让同一屏的三次取数共享一次计算，失败不缓存——
  // 偶发错误不能被钉住 10 秒，否则"刚恢复"也要等下一次采样才显示。
  const verdictMemo = { at: 0, promise: null };
  function verdictOnce(sampledAt) {
    const ttlMs = 10000;
    if (verdictMemo.promise && Date.now() - verdictMemo.at < ttlMs) return verdictMemo.promise;
    const promise = opsVerdict({ sampledAt });
    verdictMemo.at = Date.now();
    verdictMemo.promise = promise;
    promise.then(
      () => {},
      () => {
        if (verdictMemo.promise === promise) verdictMemo.promise = null;
      },
    );
    return promise;
  }

  function providers() {
    return {
      // 机队运维看板（本地渲染，随 FACET 进程跑；widget 只认 ability op）：
      // 四块投影全来自上面这批读函数，答案与 ops-cli 一致。
      [`${OPS_ABILITY}/ops.board.summary`]: async ({ sampledAt }) => {
        const [verdict, nodes, retired] = await Promise.all([verdictOnce(sampledAt), opsNodes({ sampledAt }), listRetiredNodes()]);
        return boardSummary({ verdict, nodes, retired, sampledAt });
      },
      [`${OPS_ABILITY}/ops.board.machines`]: async ({ sampledAt }) => boardMachines({ nodes: await opsNodes({ sampledAt }), sampledAt }),
      [`${OPS_ABILITY}/ops.board.signals`]: async ({ sampledAt }) => boardSignals({ verdict: await verdictOnce(sampledAt), sampledAt }),
      [`${OPS_ABILITY}/ops.board.retired`]: async ({ sampledAt }) => boardRetired({ retired: await listRetiredNodes(), sampledAt }),
      [`${OPS_ABILITY}/ops.nodes`]: async ({ sampledAt }) => opsNodes({ sampledAt }),
      [`${OPS_ABILITY}/ops.nodeEvents`]: async ({ args, sampledAt }) =>
        opsNodeEvents({ nodeId: args?.nodeId, since: args?.since ?? null, until: args?.until ?? null, kinds: args?.kinds ?? null, limit: args?.limit ?? 200 }, { sampledAt }),
      [`${OPS_ABILITY}/ops.identities`]: async ({ sampledAt }) => opsIdentities({ sampledAt }),
      [`${OPS_ABILITY}/ops.verdict`]: async ({ sampledAt }) => opsVerdict({ sampledAt }),
      [`${OPS_ABILITY}/ops.actions`]: async ({ sampledAt }) => opsActions({ sampledAt }),
      [`${OPS_ABILITY}/ops.actionRequests`]: async ({ args, sampledAt }) => {
        const rows = await actionRows({ nodeId: args?.nodeId ?? null, limit: args?.limit ?? 20 });
        return {
          data: rows,
          sources: [{ id: "fleet.ops_action_requests", label: "动作账本（下发/回执）" }],
          sampledAt: sampledAt ?? now(),
        };
      },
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
    claimActions,
    recordActionResult,
    sweepExpiredActions,
    sweepHeartbeatGaps,
    actionRows,
    opsVerdict,
    ackChain,
    listChainAcks,
    retireNode,
    reinstateNode,
    listRetiredNodes,
    providers,
  };
}

export { NODE_SCOPES };
