// credential-vault: 运维凭据的唯一真源（ability 实现层）
//
// 设计约束（与 agent RBAC 分工）：
//  - 这里只负责「保管/交付机密」，不负责「谁能拿」。裁决调 lib/rbac-decision.js 的
//    evaluate()（同一颗裁决点：deny 优先、未知 fail-closed、策略不缓存）；没有策略
//    来源时退化为 FACET_CRED_POLICY，再没有就只放行元数据。
//  - 密文与主密钥分离：vault.json 只存密文，master.key 只在本机（0600）。
//  - 元数据可查、明文必须显式 reveal，每次 reveal / ssh / write 都落审计记录。

import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { evaluate } from "./rbac-decision.js";

export const VAULT_SCHEMA = "credential-vault/1";
export const ENTRY_KINDS = ["ssh-key", "password", "token", "url", "note"];

const KEY_LEN = 32;
const NONCE_LEN = 12;

function ensureDir(dir) {
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  try {
    fs.chmodSync(dir, 0o700);
  } catch {
    /* windows 下 chmod 语义有限，忽略 */
  }
}

function writeFilePrivate(file, data) {
  fs.writeFileSync(file, data, { mode: 0o600 });
  try {
    fs.chmodSync(file, 0o600);
  } catch {
    /* 同上 */
  }
}

function readJson(file, fallback) {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8"));
  } catch {
    return fallback;
  }
}

function atomicWrite(file, data) {
  const tmp = `${file}.tmp-${process.pid}-${crypto.randomBytes(4).toString("hex")}`;
  writeFilePrivate(tmp, data);
  fs.renameSync(tmp, file);
}

export function defaultVaultDir(env = process.env) {
  if (env.FACET_CRED_DIR) return path.resolve(env.FACET_CRED_DIR);
  const home = env.HOME || env.USERPROFILE || os.homedir();
  return path.join(home, ".facet", "credentials");
}

function masterKey(dir, env) {
  const keyFile = env.FACET_CRED_KEY_FILE
    ? path.resolve(env.FACET_CRED_KEY_FILE)
    : path.join(dir, "master.key");
  if (!fs.existsSync(keyFile)) {
    ensureDir(path.dirname(keyFile));
    writeFilePrivate(keyFile, crypto.randomBytes(KEY_LEN).toString("base64") + "\n");
  }
  const raw = Buffer.from(fs.readFileSync(keyFile, "utf8").trim(), "base64");
  if (raw.length !== KEY_LEN) throw new Error(`CRED_KEY_INVALID: ${keyFile} 不是 ${KEY_LEN} 字节主密钥`);
  return raw;
}

function aad(entry) {
  // 把身份字段绑进 AAD：换 id/kind 就解不开，防止条目被裁剪拼接
  return Buffer.from(`${entry.id}\u0000${entry.kind}`, "utf8");
}

function seal(key, entry, secret) {
  const nonce = crypto.randomBytes(NONCE_LEN);
  const cipher = crypto.createCipheriv("aes-256-gcm", key, nonce);
  cipher.setAAD(aad(entry));
  const ct = Buffer.concat([cipher.update(String(secret), "utf8"), cipher.final()]);
  return {
    nonce: nonce.toString("base64"),
    ciphertext: Buffer.concat([ct, cipher.getAuthTag()]).toString("base64"),
  };
}

function openSealed(key, entry) {
  const nonce = Buffer.from(entry.nonce, "base64");
  const blob = Buffer.from(entry.ciphertext, "base64");
  const ct = blob.subarray(0, blob.length - 16);
  const tag = blob.subarray(blob.length - 16);
  const decipher = crypto.createDecipheriv("aes-256-gcm", key, nonce);
  decipher.setAAD(aad(entry));
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(ct), decipher.final()]).toString("utf8");
}

// ---- 裁决点：与 agent RBAC 同一颗 evaluate()，未知一律 fail-closed ----
//
// 两档默认值，都是"deny 优先"：
//  - credential.read@metadata（只元数据，不泄密）：默认档 allow —— 让任何会话都能看见
//    「本机有哪些凭据、覆盖哪些主机」，这正是用户要的可发现性；显式 deny 仍然压过它。
//  - 其余（读明文 / 写 / 轮换 / 删除 / audit）：默认档 deny —— 没有策略来源就是拒绝。

/** 把字符串身份归一成 rbac-decision 认得的 principal 形状（"agent:ops-bot" → {kind,id}）。 */
export function normalizePrincipal(principal) {
  if (principal && typeof principal === "object") {
    return {
      kind: principal.kind ?? "service",
      id: principal.id ?? principal.name ?? "unknown",
      ...principal,
    };
  }
  const raw = String(principal ?? "local");
  const idx = raw.indexOf(":");
  if (idx > 0) return { kind: raw.slice(0, idx), id: raw.slice(idx + 1) };
  return { kind: "service", id: raw };
}

/**
 * 策略来源（按优先级，第一个存在者生效）：
 *   1. FACET_RBAC_POLICIES_FILE —— 显式指定文件（部署面/测试用）
 *   2. <凭据目录>/policies.json —— 能力自带策略（随能力一起装，改一条改这里）
 *   3. FACET_CRED_POLICY        —— 极简内联策略（引导/临时）
 * 返回 null 表示「没有任何策略来源」，此时才允许引导期本机 owner 规则。
 */
export function policiesPath(env = process.env) {
  if (env.FACET_RBAC_POLICIES_FILE) return path.resolve(env.FACET_RBAC_POLICIES_FILE);
  const bundled = path.join(defaultVaultDir(env), "policies.json");
  return fs.existsSync(bundled) ? bundled : null;
}

export function loadPolicies(env = process.env) {
  const file = policiesPath(env);
  if (!file) return { policies: null, source: null };
  try {
    const parsed = JSON.parse(fs.readFileSync(file, "utf8"));
    const list = Array.isArray(parsed) ? parsed : Array.isArray(parsed?.policies) ? parsed.policies : null;
    return { policies: list, source: file };
  } catch {
    // 文件坏了也要 fail-closed：给空数组等于「有策略来源但一条都不放行」
    return { policies: [], source: `${file} (unparsable)` };
  }
}

/** 兼容旧调用：只关心策略数组。 */
export function loadPoliciesFromEnv(env = process.env) {
  return loadPolicies(env).policies;
}

// ---- 身份解析：谁在调用这条能力 ----
//
// 关键：agent 必须以 agent 身份被裁决，不能默认借用「本机人类账号」的全权。
// 优先级：显式指定 > agent 会话标记 > 本机人类账号。
export const AGENT_ENV_KEYS = Object.freeze([
  "FACET_AGENT_ID",
  "TIDE_SLOT_ID",
  "FACET_SLOT_ID",
  "FACET_ACP_SESSION",
  "DOUBAO_OFFICE_AGENT_NAME",
]);

export function resolvePrincipal({ env = process.env, explicit = null } = {}) {
  if (explicit) return { principal: String(explicit), kind: normalizePrincipal(explicit).kind, source: "explicit" };
  if (env.FACET_CRED_PRINCIPAL) {
    return {
      principal: env.FACET_CRED_PRINCIPAL,
      kind: normalizePrincipal(env.FACET_CRED_PRINCIPAL).kind,
      source: "explicit",
    };
  }
  for (const key of AGENT_ENV_KEYS) {
    const value = env[key];
    if (typeof value === "string" && value.trim()) {
      const id = value.trim();
      return { principal: `agent:${id}`, kind: "agent", source: `agent_env:${key}` };
    }
  }
  return { principal: `user:${osUser()}`, kind: "user", source: "os_owner" };
}

function osUser() {
  try {
    return os.userInfo().username;
  } catch {
    return "owner";
  }
}

/** 会话线索（只进审计，不参与裁决匹配）：便于把一条 reveal 追到具体会话。 */
export function sessionHint(env = process.env) {
  return (
    env.DOUBAO_OFFICE_LOG_ID ||
    env.FACET_AGENT_SESSION ||
    env.FACET_ACP_SESSION ||
    env.TIDE_SESSION_ID ||
    env.TERM_SESSION_ID ||
    null
  );
}

function simplePolicyDecision(request, env) {
  // 退化策略（无 RBAC 策略文件时）：FACET_CRED_POLICY='{"allow":[{"principal":"*","action":"credential.read","resource":"*"}]}'
  const raw = env.FACET_CRED_POLICY;
  if (raw) {
    let policy = null;
    try {
      policy = JSON.parse(raw);
    } catch {
      return { allow: false, reason: "policy_unparsable" };
    }
    const rules = Array.isArray(policy?.allow) ? policy.allow : [];
    const hit = rules.find(
      (r) => match(r.principal, request.principal) && match(r.action, request.action) && match(r.resource, request.resource),
    );
    return hit ? { allow: true, reason: "policy_allow" } : { allow: false, reason: "policy_deny" };
  }
  if (request.action === "credential.read" && request.resource === "metadata") {
    return { allow: true, reason: "metadata_only" };
  }
  // 引导期：库在本机、钥匙只在本机，所以「本机人类账号」对自己机器上的凭据有读/写权。
  // 每个动作都落审计；装了策略（FACET_RBAC_POLICIES_FILE 或 FACET_CRED_POLICY）后这条就不再生效。
  if (isLocalOwner(request.principal)) return { allow: true, reason: "local_owner_bootstrap" };
  return { allow: false, reason: "no_decision_source" };
}

/** 本机人类账号（引导期写权/读权的唯一凭据来源）。 */
export function isLocalOwner(principal) {
  const p = normalizePrincipal(principal);
  if (String(principal) === "local") return true;
  if (p.kind !== "user") return false;
  let me = null;
  try {
    me = os.userInfo().username;
  } catch {
    me = null;
  }
  return p.id === me || p.id === "owner";
}

function match(pattern, value) {
  if (pattern === "*") return true;
  if (typeof pattern !== "string" || typeof value !== "string") return false;
  return pattern === value;
}

/**
 * 裁决上下文：条件策略只认 args/resource/principal/env/meta 五个根（见 rbac-conditions.js），
 * 所以这里把「这条凭据的元数据 + 会话线索」装成那个形状，别让策略去猜。
 */
function decisionContext(principal, request, env) {
  const scope = request.scope ?? {};
  return {
    args: {},
    resource: {
      id: request.resource ?? null,
      kind: request.entry?.kind ?? null,
      user: request.entry?.meta?.user ?? null,
      hosts: Array.isArray(scope.hosts) ? scope.hosts : [],
      projects: Array.isArray(scope.projects) ? scope.projects : [],
      spaces: Array.isArray(scope.spaces) ? scope.spaces : [],
    },
    principal: {
      kind: principal.kind,
      id: principal.id,
      teamId: principal.teamId ?? null,
    },
    meta: {
      channel: request.channel ?? "cli",
      sessionId: request.sessionId ?? sessionHint(env),
    },
    env: {},
  };
}

export function decideCredential(request, { env = process.env, policies = null, logger = null } = {}) {
  const principal = normalizePrincipal(request.principal);
  const metadataOnly = request.action === "credential.read" && request.resource === "metadata";
  const source = Array.isArray(policies) ? { policies, source: "caller" } : loadPolicies(env);
  const list = source.policies;
  let result;
  if (Array.isArray(list)) {
    try {
      const r = evaluate({
        principal,
        action: request.action,
        resource: request.resource,
        policies: list,
        defaultEffect: metadataOnly ? "allow" : "deny",
        context: decisionContext(principal, request, env),
      });
      result = {
        allow: r.decision === true,
        reason: r.reason ?? r.verdict,
        verdict: r.verdict ?? null,
        mode: r.mode ?? null,
        policyId: r.policyId ?? null,
      };
    } catch (err) {
      result = { allow: false, reason: `decision_threw:${err?.message ?? err}` };
    }
  } else {
    // 退化路径用原始字符串身份匹配（FACET_CRED_POLICY 写的是 "session:ops" 这类字符串）
    result = simplePolicyDecision(request, env);
  }
  const decision = {
    allow: result.allow === true,
    reason: result.reason ?? (result.allow ? "allow" : "deny"),
    verdict: result.verdict ?? (result.allow ? "allow" : "deny"),
    policyId: result.policyId ?? null,
    mode: result.mode ?? null,
    principalKind: principal.kind,
    source: source.source,
  };
  logger?.({
    event: "cred.decision",
    principal: `${principal.kind}:${principal.id}`,
    action: request.action,
    resource: request.resource,
    allow: decision.allow,
    reason: decision.reason,
    verdict: decision.verdict,
    policyId: decision.policyId,
    policySource: decision.source,
    sessionId: request.sessionId ?? sessionHint(env),
  });
  return decision;
}

// ---- 凭据库 ----

/**
 * 运行时探针：不建目录、不建密钥、不碰 vault，只回答「这台机器有没有能力运行时」。
 * 缺运行时的机器必须显式报错（CRED_RUNTIME_MISSING），不能静默退化成翻文件。
 */
export function vaultStatus({ dir = defaultVaultDir(), env = process.env } = {}) {
  const file = path.join(dir, "vault.json");
  const keyFile = env.FACET_CRED_KEY_FILE ? path.resolve(env.FACET_CRED_KEY_FILE) : path.join(dir, "master.key");
  const present = fs.existsSync(file);
  let entries = 0;
  let schema = null;
  if (present) {
    try {
      const parsed = JSON.parse(fs.readFileSync(file, "utf8"));
      entries = Array.isArray(parsed.entries) ? parsed.entries.length : 0;
      schema = parsed.schema ?? null;
    } catch {
      schema = "unparsable";
    }
  }
  const policy = loadPolicies(env);
  return {
    dir,
    file,
    present,
    keyPresent: fs.existsSync(keyFile),
    entries,
    schema,
    masterKeyFile: keyFile,
    policySource: policy.source,
    policyCount: Array.isArray(policy.policies) ? policy.policies.length : 0,
  };
}

export function openVault({ dir = defaultVaultDir(), env = process.env, logger = null, policies = null, create = true } = {}) {
  if (!create && !fs.existsSync(path.join(dir, "vault.json"))) {
    const err = new Error(`CRED_RUNTIME_MISSING: 这台机器上还没有凭据运行时（${dir}）`);
    err.code = "CRED_RUNTIME_MISSING";
    err.dir = dir;
    err.hint = "先装能力（bash scripts/install-cred-runtime.sh），不要绕过能力去翻 ~/.ssh 或 secrets/*.json";
    throw err;
  }
  ensureDir(dir);
  const key = masterKey(dir, env);
  const file = path.join(dir, "vault.json");
  const decide = (request) => decideCredential(request, { env, policies, logger });

  const load = () => {
    const v = readJson(file, { schema: VAULT_SCHEMA, entries: [] });
    if (v.schema !== VAULT_SCHEMA) throw new Error(`CRED_VAULT_SCHEMA: ${v.schema}`);
    v.entries = Array.isArray(v.entries) ? v.entries : [];
    return v;
  };

  const save = (v) => atomicWrite(file, `${JSON.stringify(v, null, 2)}\n`);

  const log = (event) => logger?.(event);

  function scopeOf(entry) {
    const s = entry.scope ?? {};
    return {
      hosts: Array.isArray(s.hosts) ? s.hosts : [],
      projects: Array.isArray(s.projects) ? s.projects : [],
      spaces: Array.isArray(s.spaces) ? s.spaces : [],
    };
  }

  function inScope(entry, { host, project, space } = {}) {
    const s = scopeOf(entry);
    const check = (list, want) => !want || list.length === 0 || list.includes("*") || list.includes(want);
    return check(s.hosts, host) && check(s.projects, project) && check(s.spaces, space);
  }

  return {
    dir,
    file,

    /** 只列元数据，永不返回明文 */
    list({ principal = "local", host, project, space } = {}) {
      const meta = decide({ principal, action: "credential.read", resource: "metadata" });
      if (!meta.allow) return { ok: false, error: { code: "CRED_DENIED", message: meta.reason }, entries: [] };
      const entries = load()
        .entries.filter((e) => inScope(e, { host, project, space }))
        .map((e) => {
          const { nonce, ciphertext, ...publicPart } = e;
          return publicPart;
        });
      return { ok: true, entries };
    },

    /** 读明文：需要 credential.read + 条目 scope 命中 */
    reveal({ id, principal = "local", host, project, space, audit = true }) {
      const entry = load().entries.find((e) => e.id === id);
      if (!entry) return { ok: false, error: { code: "CRED_NOT_FOUND", message: id } };
      const decision = decide({
        principal,
        action: "credential.read",
        resource: id,
        scope: scopeOf(entry),
        entry: { id: entry.id, kind: entry.kind, meta: entry.meta },
      });
      if (!decision.allow) {
        if (audit) log({ event: "cred.reveal.denied", id, principal, reason: decision.reason });
        return { ok: false, error: { code: "CRED_DENIED", message: decision.reason } };
      }
      if (!inScope(entry, { host, project, space })) {
        if (audit) log({ event: "cred.reveal.out_of_scope", id, principal });
        return { ok: false, error: { code: "CRED_OUT_OF_SCOPE", message: id } };
      }
      let secret;
      try {
        secret = openSealed(key, entry);
      } catch {
        return { ok: false, error: { code: "CRED_TAMPERED", message: "密文校验失败（AAD/密钥不匹配）" } };
      }
      if (audit) log({ event: "cred.reveal", id, principal, host: host ?? null });
      return { ok: true, entry: { ...entry, nonce: undefined, ciphertext: undefined }, secret };
    },

    put({ id, kind, label, scope = {}, owner = null, secret, meta = {}, principal = "local" }) {
      if (!id || !ENTRY_KINDS.includes(kind)) {
        return { ok: false, error: { code: "CRED_INVALID", message: `kind 必须是 ${ENTRY_KINDS.join("|")}` } };
      }
      const decision = decide({ principal, action: "credential.write", resource: id, scope, entry: { kind, meta } });
      if (!decision.allow) return { ok: false, error: { code: "CRED_DENIED", message: decision.reason } };
      const vault = load();
      const now = new Date().toISOString();
      const existing = vault.entries.find((e) => e.id === id);
      const base = {
        id,
        kind,
        label: label ?? existing?.label ?? id,
        scope: scopeOf({ scope }),
        owner: owner ?? existing?.owner ?? null,
        meta: { ...(existing?.meta ?? {}), ...meta },
        createdAt: existing?.createdAt ?? now,
        rotatedAt: now,
      };
      const sealed = seal(key, base, secret);
      const next = { ...base, ...sealed };
      if (existing) Object.assign(existing, next);
      else vault.entries.push(next);
      save(vault);
      log({ event: "cred.put", id, kind, principal, rotated: Boolean(existing) });
      return { ok: true, entry: { ...base, nonce: undefined, ciphertext: undefined } };
    },

    rotate(args) {
      return this.put({ ...args, rotated: true });
    },

    remove({ id, principal = "local" }) {
      const decision = decide({ principal, action: "credential.write", resource: id });
      if (!decision.allow) return { ok: false, error: { code: "CRED_DENIED", message: decision.reason } };
      const vault = load();
      const before = vault.entries.length;
      vault.entries = vault.entries.filter((e) => e.id !== id);
      if (vault.entries.length === before) return { ok: false, error: { code: "CRED_NOT_FOUND", message: id } };
      save(vault);
      log({ event: "cred.remove", id, principal });
      return { ok: true };
    },

    /** 按主机反查可用凭据（只给 id/kind/user，不给秘密） */
    resolve({ host, principal = "local" }) {
      const listed = this.list({ principal, host });
      if (!listed.ok) return listed;
      const hits = listed.entries.filter((e) => e.kind === "ssh-key" || e.kind === "password");
      if (hits.length === 0) return { ok: false, error: { code: "CRED_NO_MATCH", message: host }, entries: [] };
      const sorted = hits.sort((a, b) => (b.meta?.priority ?? 0) - (a.meta?.priority ?? 0));
      const picked = sorted[0];
      return {
        ok: true,
        credentialId: picked.id,
        user: picked.meta?.user ?? null,
        port: picked.meta?.port ?? 22,
        kind: picked.kind,
        candidates: sorted.map((e) => e.id),
      };
    },

    /** 把 ssh-key 落成临时文件（0600），返回 path 与清理函数 */
    materialize({ id, principal = "local", host, ttlMs = 60_000, now = Date.now() }) {
      const got = this.reveal({ id, principal, host });
      if (!got.ok) return got;
      if (got.entry.kind !== "ssh-key") {
        return { ok: false, error: { code: "CRED_NOT_SSH_KEY", message: id } };
      }
      const dir = path.join(os.tmpdir(), `facet-cred-${crypto.randomBytes(6).toString("hex")}`);
      ensureDir(dir);
      const file = path.join(dir, "id");
      writeFilePrivate(file, got.secret.endsWith("\n") ? got.secret : `${got.secret}\n`);
      const cleanup = () => {
        try {
          fs.rmSync(dir, { recursive: true, force: true });
        } catch {
          /* ignore */
        }
      };
      if (ttlMs > 0) setTimeout(cleanup, ttlMs).unref?.();
      log({ event: "cred.materialize", id, principal, ttlMs, expiresAt: new Date(now + ttlMs).toISOString() });
      return { ok: true, path: file, dir, cleanup, entry: got.entry };
    },

    /** 明文残留审计：给出仍在明文保存凭据的文件，便于迁移收口 */
    audit({ extraPaths = [], principal = "local" } = {}) {
      const decision = decide({ principal, action: "credential.read", resource: "audit" });
      if (!decision.allow) return { ok: false, error: { code: "CRED_DENIED", message: decision.reason } };
      const known = new Set(load().entries.map((e) => e.id));
      const findings = [];
      for (const p of extraPaths) {
        const resolved = path.resolve(p);
        if (!fs.existsSync(resolved)) continue;
        const text = safeRead(resolved);
        if (text === null) continue;
        const reasons = [];
        if (/BEGIN [A-Z ]*PRIVATE KEY/.test(text)) reasons.push("private_key_inline");
        if (/"password"\s*:/.test(text)) reasons.push("password_field");
        if (/postgres(ql)?:\/\/[^\s"']+:[^\s"'@]+@/.test(text)) reasons.push("pg_url_with_password");
        if (/ssh-(rsa|ed25519)\s+AAAA/.test(text) && /authorized_keys/.test(resolved)) reasons.push("authorized_keys");
        if (reasons.length) findings.push({ path: resolved, reasons });
      }
      return { ok: true, vaultEntries: known.size, findings, clean: findings.length === 0 };
    },
  };
}

function safeRead(file) {
  try {
    const stat = fs.statSync(file);
    if (!stat.isFile() || stat.size > 2 * 1024 * 1024) return null;
    return fs.readFileSync(file, "utf8");
  } catch {
    return null;
  }
}
