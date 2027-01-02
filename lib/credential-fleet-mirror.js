// 凭据跨节点密文镜像：把「谁有权限的会话就能取到」从单机扩到机队，且私钥永远不出本机。
//
// 结构（两条链路分开，最容易搞混的地方）：
//  1) 本机 vault：master.key 直接 AES-256-GCM 封存，钥匙只在本机（既有实现，不动）。
//  2) 镜像：明文本机解密一次 → 用临时随机 dataKey 重新 AES-256-GCM 封存 →
//     dataKey 再逐个用「目标节点的 RSA 公钥」做 RSA-OAEP 包裹后写进 fleet PG。
//     于是 PG 里只有密文 + 包裹后的 dataKey，任何拿到库的人读不出明文；
//     目标节点用自己的私钥解包裹拿回 dataKey 才能还原。私钥不落库、不过网。
//
// 谁配拿哪条由 RBAC 裁决（不是按主机名单硬编码）：push 时对每个候选目标节点
// 以 principal = {kind:"agent", id:"node:<nodeId>"} 问一次 credential.read，
// 只有 allow 的节点才会生成包裹。

import crypto from "node:crypto";

export const MIRROR_ALG = "aes-256-gcm+rsa-oaep-sha256";
export const DATA_KEY_LEN = 32;
export const NODE_KEY_BITS = 2048;

/** 本机节点密钥对（私钥只写本机文件，公钥才登记进 fleet）。 */
export function generateNodeKeypair() {
  const { publicKey, privateKey } = crypto.generateKeyPairSync("rsa", {
    modulusLength: NODE_KEY_BITS,
    publicKeyEncoding: { type: "spki", format: "pem" },
    privateKeyEncoding: { type: "pkcs8", format: "pem" },
  });
  return { publicKeyPem: publicKey, privateKeyPem: privateKey, fingerprint: fingerprintOf(publicKey) };
}

export function fingerprintOf(publicKeyPem) {
  const der = crypto.createPublicKey(publicKeyPem).export({ type: "spki", format: "der" });
  return `sha256:${crypto.createHash("sha256").update(der).digest("hex").slice(0, 32)}`;
}

function mirrorAad({ id, kind, revision }) {
  return Buffer.from(`${id}\u0000${kind}\u0000${revision}`, "utf8");
}

export function wrapDataKey(publicKeyPem, dataKey) {
  return crypto
    .publicEncrypt({ key: publicKeyPem, padding: crypto.constants.RSA_PKCS1_OAEP_PADDING, oaepHash: "sha256" }, dataKey)
    .toString("base64");
}

export function unwrapDataKey(privateKeyPem, wrappedBase64) {
  const key = crypto.privateDecrypt(
    { key: privateKeyPem, padding: crypto.constants.RSA_PKCS1_OAEP_PADDING, oaepHash: "sha256" },
    Buffer.from(wrappedBase64, "base64"),
  );
  if (key.length !== DATA_KEY_LEN) throw new Error("MIRROR_BAD_DATA_KEY");
  return key;
}

/**
 * 封一条凭据给若干目标节点。
 * @returns {{alg, nonce, ciphertext, contentHash, wraps: Array<{nodeId, wrappedKey}>}}
 */
export function sealForMirror({ entry, secret, revision, targets }) {
  if (!entry?.id || !entry?.kind) throw new Error("MIRROR_BAD_ENTRY");
  if (!Array.isArray(targets) || targets.length === 0) throw new Error("MIRROR_NO_TARGETS");
  const dataKey = crypto.randomBytes(DATA_KEY_LEN);
  const nonce = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv("aes-256-gcm", dataKey, nonce);
  cipher.setAAD(mirrorAad({ id: entry.id, kind: entry.kind, revision }));
  const ct = Buffer.concat([cipher.update(String(secret), "utf8"), cipher.final(), cipher.getAuthTag()]);
  const wraps = targets.map((t) => {
    if (!t.nodeId || !t.publicKeyPem) throw new Error(`MIRROR_BAD_TARGET:${t.nodeId ?? "?"}`);
    return { nodeId: t.nodeId, wrappedKey: wrapDataKey(t.publicKeyPem, dataKey) };
  });
  return {
    alg: MIRROR_ALG,
    nonce: nonce.toString("base64"),
    ciphertext: ct.toString("base64"),
    contentHash: contentHashOf(secret),
    wraps,
  };
}

export function openFromMirror({ row, privateKeyPem, wrappedKey }) {
  const dataKey = unwrapDataKey(privateKeyPem, wrappedKey);
  const nonce = Buffer.from(row.nonce, "base64");
  const blob = Buffer.from(row.ciphertext, "base64");
  const ct = blob.subarray(0, blob.length - 16);
  const tag = blob.subarray(blob.length - 16);
  const decipher = crypto.createDecipheriv("aes-256-gcm", dataKey, nonce);
  decipher.setAAD(mirrorAad({ id: row.credId ?? row.cred_id, kind: row.kind, revision: row.revision }));
  decipher.setAuthTag(tag);
  const secret = Buffer.concat([decipher.update(ct), decipher.final()]).toString("utf8");
  const expected = row.contentHash ?? row.content_hash ?? null;
  if (expected && contentHashOf(secret) !== expected) throw new Error("MIRROR_CONTENT_HASH_MISMATCH");
  return secret;
}

export function contentHashOf(secret) {
  return `sha256:${crypto.createHash("sha256").update(String(secret), "utf8").digest("hex")}`;
}

// ── 存储层 ────────────────────────────────────────────────────────────────
// 抽象成方法而不是散落的 SQL：单测用内存实现，运行时用 PG 实现，同一套契约。

export const MIRROR_SCHEMA = "credential_ability";

export const MIRROR_SCHEMA_SQL = [
  `create schema if not exists credential_ability`,
  `create table if not exists credential_ability.node_keys (
     node_id text primary key,
     pubkey text not null,
     key_fp text not null,
     note text,
     hosts text[] not null default '{}',
     updated_at bigint not null
   )`,
  // 已有库里补列（2027-01-02 之后的库都可能缺这一列）
  `alter table credential_ability.node_keys add column if not exists hosts text[] not null default '{}'`,
  `create table if not exists credential_ability.mirror (
     cred_id text not null,
     revision integer not null,
     kind text not null,
     alg text not null,
     nonce text not null,
     ciphertext text not null,
     target_node text not null,
     wrapped_key text not null,
     meta jsonb not null default '{}'::jsonb,
     content_hash text not null,
     source_node text not null,
     source_principal text,
     pushed_at bigint not null,
     primary key (cred_id, revision, target_node)
   )`,
  `create index if not exists mirror_target_idx on credential_ability.mirror (target_node, pushed_at desc)`,
];

export function pgMirrorStore({ query }) {
  if (typeof query !== "function") throw new Error("MIRROR_STORE_NO_QUERY");
  const run = async (sql, params = []) => {
    const res = await query(sql, params);
    return Array.isArray(res) ? res : (res?.rows ?? []);
  };
  return {
    async ensureSchema() {
      for (const sql of MIRROR_SCHEMA_SQL) await run(sql);
    },
    async upsertNode({ nodeId, publicKeyPem, fingerprint, note = null, hosts = [], now = Date.now() }) {
      await run(
        `insert into credential_ability.node_keys (node_id, pubkey, key_fp, note, hosts, updated_at)
         values ($1,$2,$3,$4,$5,$6)
         on conflict (node_id) do update set pubkey=excluded.pubkey, key_fp=excluded.key_fp, note=excluded.note, hosts=excluded.hosts, updated_at=excluded.updated_at`,
        [nodeId, publicKeyPem, fingerprint, note, hosts, now],
      );
      return { nodeId };
    },
    async listNodes() {
      const rows = await run(`select node_id, pubkey, key_fp, note, hosts, updated_at from credential_ability.node_keys order by node_id`);
      return rows.map((r) => ({
        nodeId: r.node_id,
        publicKeyPem: r.pubkey,
        fingerprint: r.key_fp,
        note: r.note,
        hosts: r.hosts ?? [],
        updatedAt: Number(r.updated_at),
      }));
    },
    async nextRevision(credId) {
      const rows = await run(`select coalesce(max(revision), 0) as rev from credential_ability.mirror where cred_id=$1`, [credId]);
      return Number(rows[0]?.rev ?? 0) + 1;
    },
    async upsertMirror(row) {
      await run(
        `insert into credential_ability.mirror
           (cred_id, revision, kind, alg, nonce, ciphertext, target_node, wrapped_key, meta, content_hash, source_node, source_principal, pushed_at)
         values ($1,$2,$3,$4,$5,$6,$7,$8,$9::jsonb,$10,$11,$12,$13)
         on conflict (cred_id, revision, target_node) do update set
           kind=excluded.kind, alg=excluded.alg, nonce=excluded.nonce, ciphertext=excluded.ciphertext,
           wrapped_key=excluded.wrapped_key, meta=excluded.meta, content_hash=excluded.content_hash,
           source_node=excluded.source_node, source_principal=excluded.source_principal, pushed_at=excluded.pushed_at`,
        [
          row.credId,
          row.revision,
          row.kind,
          row.alg,
          row.nonce,
          row.ciphertext,
          row.targetNode,
          row.wrappedKey,
          JSON.stringify(row.meta ?? {}),
          row.contentHash,
          row.sourceNode,
          row.sourcePrincipal ?? null,
          row.pushedAt ?? Date.now(),
        ],
      );
      return row;
    },
    async listMirror({ targetNode = null, credId = null } = {}) {
      const where = [];
      const params = [];
      if (targetNode) {
        params.push(targetNode);
        where.push(`target_node=$${params.length}`);
      }
      if (credId) {
        params.push(credId);
        where.push(`cred_id=$${params.length}`);
      }
      const rows = await run(
        `select cred_id, revision, kind, alg, nonce, ciphertext, target_node, wrapped_key, meta, content_hash,
                source_node, source_principal, pushed_at
           from credential_ability.mirror ${where.length ? `where ${where.join(" and ")}` : ""}
          order by pushed_at desc, cred_id, revision`,
        params,
      );
      return rows.map((r) => ({
        credId: r.cred_id,
        revision: Number(r.revision),
        kind: r.kind,
        alg: r.alg,
        nonce: r.nonce,
        ciphertext: r.ciphertext,
        targetNode: r.target_node,
        wrappedKey: r.wrapped_key,
        meta: r.meta ?? {},
        contentHash: r.content_hash,
        sourceNode: r.source_node,
        sourcePrincipal: r.source_principal,
        pushedAt: Number(r.pushed_at),
      }));
    },
    async prune({ keepPerCred = 3 } = {}) {
      const rows = await run(
        `with ranked as (
           select cred_id, revision, row_number() over (partition by cred_id order by revision desc) as rn
             from (select distinct cred_id, revision from credential_ability.mirror) v
         )
         delete from credential_ability.mirror m using ranked r
          where m.cred_id=r.cred_id and m.revision=r.revision and r.rn > $1
         returning m.cred_id`,
        [keepPerCred],
      );
      return { removed: rows.length };
    },
  };
}

/** 单测/离线用的内存实现：契约与 PG 实现一致，不碰网络。 */
export function memoryMirrorStore() {
  const nodes = new Map();
  const rows = new Map(); // `${credId}\u0000${revision}\u0000${targetNode}` → row
  return {
    async ensureSchema() {},
    async upsertNode({ nodeId, publicKeyPem, fingerprint, note = null, hosts = [], now = Date.now() }) {
      nodes.set(nodeId, { nodeId, publicKeyPem, fingerprint, note, hosts, updatedAt: now });
      return { nodeId };
    },
    async listNodes() {
      return [...nodes.values()].sort((a, b) => a.nodeId.localeCompare(b.nodeId));
    },
    async nextRevision(credId) {
      const revs = [...rows.values()].filter((r) => r.credId === credId).map((r) => r.revision);
      return (revs.length ? Math.max(...revs) : 0) + 1;
    },
    async upsertMirror(row) {
      rows.set(`${row.credId}\u0000${row.revision}\u0000${row.targetNode}`, { ...row, pushedAt: row.pushedAt ?? Date.now() });
      return row;
    },
    async listMirror({ targetNode = null, credId = null } = {}) {
      return [...rows.values()]
        .filter((r) => (!targetNode || r.targetNode === targetNode) && (!credId || r.credId === credId))
        .sort((a, b) => b.pushedAt - a.pushedAt || a.credId.localeCompare(b.credId) || a.revision - b.revision);
    },
    async prune({ keepPerCred = 3 } = {}) {
      const byCred = new Map();
      for (const r of rows.values()) {
        const list = byCred.get(r.credId) ?? new Set();
        list.add(r.revision);
        byCred.set(r.credId, list);
      }
      let removed = 0;
      for (const [credId, revs] of byCred) {
        const keep = [...revs].sort((a, b) => b - a).slice(0, keepPerCred);
        for (const [key, r] of rows) {
          if (r.credId === credId && !keep.includes(r.revision)) {
            rows.delete(key);
            removed += 1;
          }
        }
      }
      return { removed };
    },
  };
}

// ── 编排层：push / pull / status ─────────────────────────────────────────

/**
 * @param {object} deps
 * @param {object} deps.store            注入的存储（PG 或内存）
 * @param {object} deps.vault            openVault() 得到的本机 vault
 * @param {object} deps.keys             {publicKeyPem, privateKeyPem, fingerprint} 或 null
 * @param {string} deps.nodeId
 * @param {string} deps.ownerPrincipal   本机 owner（push 读明文 / pull 写回都用它）
 * @param {(req:{principal,action,resource,scope}) => {allow:boolean,reason:string}} deps.decide
 */
export function createFleetMirror({ store, vault, keys, nodeId, ownerPrincipal, decide, now = Date.now }) {
  const requireKeys = () => {
    if (!keys?.publicKeyPem || !keys?.privateKeyPem) {
      const err = new Error("CRED_MIRROR_NO_KEY: 本机还没有节点密钥对");
      err.code = "CRED_MIRROR_NO_KEY";
      err.hint = "先跑 `facet cred mirror init`（生成 RSA 节点密钥对并登记公钥），私钥不出本机";
      throw err;
    }
    return keys;
  };

  return {
    nodeId,

    async register({ note = null, hosts = [] } = {}) {
      const k = requireKeys();
      await store.ensureSchema();
      // hosts: null = 不改动库里的声明（幂等重登记时用），数组 = 覆盖
      const declared =
        hosts === null
          ? ((await store.listNodes()).find((n) => n.nodeId === nodeId)?.hosts ?? [])
          : (hosts ?? []).map((h) => String(h).trim()).filter(Boolean);
      await store.upsertNode({ nodeId, publicKeyPem: k.publicKeyPem, fingerprint: k.fingerprint, note, hosts: declared, now: now() });
      return { nodeId, fingerprint: k.fingerprint, hosts: declared };
    },

    async status() {
      let nodes = [];
      let schemaOk = false;
      let schemaError = null;
      try {
        await store.ensureSchema();
        nodes = await store.listNodes();
        schemaOk = true;
      } catch (e) {
        schemaError = e?.message ?? String(e);
      }
      const mine = nodes.find((n) => n.nodeId === nodeId) ?? null;
      const forMe = schemaOk ? await store.listMirror({ targetNode: nodeId }).catch(() => []) : [];
      return {
        nodeId,
        schemaOk,
        schemaError,
        registered: Boolean(mine),
        fingerprint: mine?.fingerprint ?? keys?.fingerprint ?? null,
        nodes: nodes.map((n) => ({ nodeId: n.nodeId, fingerprint: n.fingerprint, hosts: n.hosts ?? [], updatedAt: n.updatedAt })),
        mirroredForMe: forMe.length,
        mirrors: forMe.slice(0, 20).map((r) => ({
          credId: r.credId,
          revision: r.revision,
          kind: r.kind,
          sourceNode: r.sourceNode,
          pushedAt: r.pushedAt,
        })),
      };
    },

    /**
     * 把本机凭据（或指定条目）镜像给有权拿到的节点。
     * 读明文用 owner 身份（agent 禁写禁读明文，这是同一套裁决，不在这里开口子）。
     */
    async push({ ids = [], dryRun = false } = {}) {
      const k = requireKeys();
      await store.ensureSchema();
      const mine = (await store.listNodes()).find((n) => n.nodeId === nodeId) ?? null;
      await store.upsertNode({
        nodeId,
        publicKeyPem: k.publicKeyPem,
        fingerprint: k.fingerprint,
        note: mine?.note ?? null,
        hosts: mine?.hosts ?? [],
        now: now(),
      });
      const nodes = (await store.listNodes()).filter((n) => n.nodeId !== nodeId);
      const listed = vault.list({ principal: ownerPrincipal });
      if (!listed.ok) return { ok: false, error: listed.error };
      const wanted = ids.length ? listed.entries.filter((e) => ids.includes(e.id)) : listed.entries;
      const skipped = [];
      const pushed = [];
      for (const entry of wanted) {
        const scope = entry.scope ?? {};
        const credHosts = Array.isArray(scope.hosts) ? scope.hosts : [];
        const targets = nodes.filter((n) => {
          // 先过「这节点声明的主机」这一层：节点声明了 hosts，就只收跟它主机有交集的凭据，
          // 免得 windows-admin 的私钥被顺手镜像到笔记本；没声明则只按 RBAC 裁决（兼容老节点）。
          const nodeHosts = Array.isArray(n.hosts) ? n.hosts : [];
          const hostFit = nodeHosts.length === 0 || credHosts.length === 0 || credHosts.some((h) => nodeHosts.includes(h));
          if (!hostFit) return false;
          return decide({
            principal: { kind: "agent", id: `node:${n.nodeId}` },
            action: "credential.read",
            resource: entry.id,
            scope,
          }).allow;
        });
        if (targets.length === 0) {
          skipped.push({ id: entry.id, reason: "没有节点被裁决为可读（RBAC 未放行或机队未登记目标节点）" });
          continue;
        }
        const got = vault.reveal({ id: entry.id, principal: ownerPrincipal });
        if (!got.ok) {
          skipped.push({ id: entry.id, reason: got.error?.message ?? "reveal failed" });
          continue;
        }
        const revision = await store.nextRevision(entry.id);
        const sealed = sealForMirror({ entry, secret: got.secret, revision, targets });
        const base = {
          credId: entry.id,
          revision,
          kind: entry.kind,
          alg: sealed.alg,
          nonce: sealed.nonce,
          ciphertext: sealed.ciphertext,
          contentHash: sealed.contentHash,
          meta: { label: entry.label, owner: entry.owner, scope, entryMeta: entry.meta ?? {} },
          sourceNode: nodeId,
          sourcePrincipal: ownerPrincipal,
          pushedAt: now(),
        };
        const writes = sealed.wraps.map((w) => ({ ...base, targetNode: w.nodeId, wrappedKey: w.wrappedKey }));
        if (!dryRun) for (const row of writes) await store.upsertMirror(row);
        pushed.push({ id: entry.id, revision, targets: sealed.wraps.map((w) => w.nodeId) });
      }
      return { ok: true, dryRun, nodeId, pushed, skipped };
    },

    /** 把镜像给本节点的条目录回本机 vault（写回需要用本机 owner 身份）。 */
    async pull({ ids = [], dryRun = false } = {}) {
      const k = requireKeys();
      await store.ensureSchema();
      const rows = await store.listMirror({ targetNode: nodeId });
      const latest = new Map();
      for (const r of rows) {
        const prev = latest.get(r.credId);
        if (!prev || r.revision > prev.revision) latest.set(r.credId, r);
      }
      const wanted = ids.length ? [...latest.values()].filter((r) => ids.includes(r.credId)) : [...latest.values()];
      const restored = [];
      const failed = [];
      for (const row of wanted) {
        let secret;
        try {
          secret = openFromMirror({ row, privateKeyPem: k.privateKeyPem, wrappedKey: row.wrappedKey });
        } catch (e) {
          failed.push({ id: row.credId, reason: e.message });
          continue;
        }
        if (dryRun) {
          restored.push({ id: row.credId, revision: row.revision, dryRun: true });
          continue;
        }
        const put = vault.put({
          id: row.credId,
          kind: row.kind,
          label: row.meta?.label ?? row.credId,
          scope: row.meta?.scope ?? {},
          owner: row.meta?.owner ?? null,
          secret,
          meta: { ...(row.meta?.entryMeta ?? {}), mirroredFrom: row.sourceNode, mirroredRevision: row.revision },
          principal: ownerPrincipal,
        });
        if (put.ok) restored.push({ id: row.credId, revision: row.revision });
        else failed.push({ id: row.credId, reason: put.error?.message ?? "put failed" });
      }
      return { ok: failed.length === 0, nodeId, restored, failed };
    },
  };
}
