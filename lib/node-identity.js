// ── 机器身份（openspec: establish-tide-ops-capability, D2）───────────────────
//
// 三件事，零外部依赖（只用 node:crypto）：
//   1. join token：一次性、带过期，用来解决"凭什么第一次信你"
//   2. 短期凭据（JWT-SVID 形态）：平台 CA 用 Ed25519 签，默认 24h，到期前轮换；
//      `cnf` 绑定机器自己的公钥，所以凭据被拷走也用不了
//   3. 持有者证明：机器用自己的私钥签 (method,path,bodyHash,ts,nonce)，
//      平台用 cnf 里的公钥验 —— 凭据 + 私钥缺一不可
//
// 为什么不是 X.509：SPIFFE 本身有两种 SVID 形态，X.509-SVID 与 JWT-SVID。
// 节点多在客户内网/NAT 后，走 HTTP 上报不需要 TLS 客户端证书链；用 JWT-SVID 形态
// 可以零依赖落地，且协议面（sub/cnf/exp/jti）与将来换 step-ca 或 SPIRE 一致。

import crypto from "node:crypto";

export const NODE_IDENTITY_SCHEMA = "node-identity/1";
export const DEFAULT_CREDENTIAL_TTL_MS = 24 * 60 * 60 * 1000;
export const DEFAULT_JOIN_TTL_MS = 15 * 60 * 1000;
export const CLOCK_SKEW_MS = 120 * 1000;
export const NODE_SCOPES = Object.freeze(["report", "diagnose", "action"]);

const NODE_ID_RE = /^[a-z0-9][a-z0-9._-]{0,63}$/;

function b64u(input) {
  return Buffer.from(input).toString("base64url");
}

function fail(code, reason) {
  return { ok: false, code, reason };
}

export function nodeSpiffeId(nodeId) {
  if (!NODE_ID_RE.test(String(nodeId ?? ""))) throw new Error(`invalid nodeId: ${nodeId}`);
  return `spiffe://finddata/node/${nodeId}`;
}

export function sha256Hex(input) {
  return crypto.createHash("sha256").update(input).digest("hex");
}

// ── 平台 CA ────────────────────────────────────────────────────────────────

export function createAuthority({ privateKeyPem, keyId = "facet-ops-ca-1" } = {}) {
  const pair = privateKeyPem
    ? { privateKey: crypto.createPrivateKey(privateKeyPem), publicKey: crypto.createPublicKey(privateKeyPem) }
    : crypto.generateKeyPairSync("ed25519");
  const privateKey = pair.privateKey;
  const publicKey = pair.publicKey;
  return {
    keyId,
    privateKey,
    publicKey,
    privateKeyPem: privateKey.export({ type: "pkcs8", format: "pem" }),
    publicKeyPem: publicKey.export({ type: "spki", format: "pem" }),
    sign(payload) {
      return crypto.sign(null, Buffer.from(payload), privateKey);
    },
    verify(payload, signature) {
      return crypto.verify(null, Buffer.from(payload), publicKey, signature);
    },
  };
}

// ── 机器侧密钥 ──────────────────────────────────────────────────────────────

export function generateHolderKey() {
  const { privateKey, publicKey } = crypto.generateKeyPairSync("ed25519");
  const spki = publicKey.export({ type: "spki", format: "der" });
  return {
    privateKey,
    publicKey,
    privateKeyPem: privateKey.export({ type: "pkcs8", format: "pem" }),
    holderSpki: b64u(spki),
    fingerprint: sha256Hex(spki),
  };
}

export function holderSpkiFromPem(privateKeyPem) {
  const privateKey = crypto.createPrivateKey(privateKeyPem);
  const publicKey = crypto.createPublicKey(privateKey);
  return b64u(publicKey.export({ type: "spki", format: "der" }));
}

export function holderPublicKeyFromSpki(holderSpki) {
  return crypto.createPublicKey({ key: Buffer.from(String(holderSpki), "base64url"), format: "der", type: "spki" });
}

// ── join token ─────────────────────────────────────────────────────────────

export function issueJoinToken({ nodeId, scopes = ["report"], ttlMs = DEFAULT_JOIN_TTL_MS, now = Date.now() } = {}) {
  nodeSpiffeId(nodeId); // 校验 nodeId 形态
  const normalized = normalizeScopes(scopes);
  if (!normalized.length) throw new Error("join token 至少需要一个 scope");
  const token = `jt_${b64u(crypto.randomBytes(24))}`;
  return {
    token,
    tokenHash: sha256Hex(token),
    nodeId: String(nodeId),
    scopes: normalized,
    createdAt: now,
    expiresAt: now + Math.max(1000, Number(ttlMs) || DEFAULT_JOIN_TTL_MS),
  };
}

export function normalizeScopes(scopes) {
  const list = Array.isArray(scopes) ? scopes : [];
  return [...new Set(list.map((s) => String(s).trim()).filter((s) => NODE_SCOPES.includes(s)))];
}

// ── 短期凭据 ───────────────────────────────────────────────────────────────

function canonicalClaims(claims) {
  return [
    claims.schema,
    claims.iss,
    claims.sub,
    claims.cnf,
    (claims.scopes || []).join(","),
    String(claims.iat),
    String(claims.exp),
    claims.jti,
  ].join("\n");
}

export function issueCredential({
  authority,
  nodeId,
  scopes,
  holderSpki,
  ttlMs = DEFAULT_CREDENTIAL_TTL_MS,
  now = Date.now(),
} = {}) {
  if (!authority) throw new Error("issueCredential 需要 authority");
  const normalized = normalizeScopes(scopes);
  const claims = {
    schema: NODE_IDENTITY_SCHEMA,
    iss: authority.keyId,
    sub: nodeSpiffeId(nodeId),
    cnf: sha256Hex(Buffer.from(String(holderSpki), "base64url")),
    scopes: normalized,
    iat: now,
    exp: now + Math.max(60_000, Number(ttlMs) || DEFAULT_CREDENTIAL_TTL_MS),
    jti: b64u(crypto.randomBytes(12)),
  };
  const signature = authority.sign(canonicalClaims(claims));
  return {
    credential: `${b64u(JSON.stringify(claims))}.${b64u(signature)}`,
    claims,
    expiresAt: claims.exp,
    serial: claims.jti,
    holderSpki,
  };
}

export function verifyCredential({ credential, authority, now = Date.now() } = {}) {
  if (!authority) return fail("OP_UPSTREAM_ERROR", "authority 未接线");
  const raw = String(credential ?? "");
  const dot = raw.indexOf(".");
  if (dot <= 0) return fail("CREDENTIAL_MALFORMED", "凭据不是 <claims>.<sig> 形态");
  let claims;
  try {
    claims = JSON.parse(Buffer.from(raw.slice(0, dot), "base64url").toString("utf8"));
  } catch {
    return fail("CREDENTIAL_MALFORMED", "claims 不是合法 JSON");
  }
  const signature = Buffer.from(raw.slice(dot + 1), "base64url");
  if (claims?.schema !== NODE_IDENTITY_SCHEMA) return fail("CREDENTIAL_MALFORMED", "schema 不是 " + NODE_IDENTITY_SCHEMA);
  if (claims?.iss !== authority.keyId) return fail("CREDENTIAL_UNTRUSTED", `签发者 ${claims?.iss} 不是当前 CA`);
  if (!authority.verify(canonicalClaims(claims), signature)) return fail("CREDENTIAL_UNTRUSTED", "签名校验失败");
  if (!(Number(claims.exp) > now)) return fail("CREDENTIAL_EXPIRED", "凭据已过期（应已轮换）");
  if (Number(claims.iat) - CLOCK_SKEW_MS > now) return fail("CREDENTIAL_CLOCK_SKEW", "iat 在未来，超出允许时钟漂移");
  return { ok: true, claims };
}

// ── 持有者证明 ─────────────────────────────────────────────────────────────

function proofMessage({ method, path, bodyHash, ts, nonce }) {
  return [String(method).toUpperCase(), String(path), String(bodyHash), String(ts), String(nonce)].join("\n");
}

export function buildProof({ privateKey, method, path, bodyHash, ts = Date.now(), nonce = b64u(crypto.randomBytes(12)) } = {}) {
  const signature = crypto.sign(null, Buffer.from(proofMessage({ method, path, bodyHash, ts, nonce })), privateKey);
  return { ts, nonce, signature: b64u(signature) };
}

export function verifyProof({ holderSpki, method, path, bodyHash, proof, now = Date.now() } = {}) {
  const ts = Number(proof?.ts);
  const nonce = String(proof?.nonce ?? "");
  const signature = String(proof?.signature ?? "");
  if (!Number.isFinite(ts) || !nonce || !signature) return fail("PROOF_MALFORMED", "proof 缺 ts/nonce/signature");
  if (Math.abs(now - ts) > CLOCK_SKEW_MS) return fail("PROOF_STALE", `ts 与当前时间差 ${Math.abs(now - ts)}ms 超出 ${CLOCK_SKEW_MS}ms`);
  let publicKey;
  try {
    publicKey = holderPublicKeyFromSpki(holderSpki);
  } catch {
    return fail("PROOF_MALFORMED", "登记的持有者公钥不可解析");
  }
  const okSig = crypto.verify(
    null,
    Buffer.from(proofMessage({ method, path, bodyHash, ts, nonce })),
    publicKey,
    Buffer.from(signature, "base64url"),
  );
  if (!okSig) return fail("PROOF_INVALID", "请求证明签名不匹配（凭据被挪用或私钥不符）");
  return { ok: true, ts, nonce };
}

// ── 请求体指纹 ─────────────────────────────────────────────────────────────
//
// proof 里签的是 bodyHash，而 JSON 的键顺序不稳定，所以两侧必须用同一个
// 稳定序列化：键排序、数组保序、undefined 省略。凭据/签名不参与指纹。

export function stableStringify(value) {
  if (value === null || typeof value !== "object") return JSON.stringify(value) ?? "null";
  if (Array.isArray(value)) return `[${value.map((v) => stableStringify(v ?? null)).join(",")}]`;
  const keys = Object.keys(value).filter((k) => value[k] !== undefined).sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${stableStringify(value[k])}`).join(",")}}`;
}

export function bodyHashOf(body) {
  return sha256Hex(stableStringify(body ?? null));
}

/** 机器侧统一用它算指纹：bodyHash = bodyHashOf({ nodeId, events | newHolderSpki })。 */
export function reportBodyHash({ nodeId, events }) {
  return bodyHashOf({ nodeId, events: Array.isArray(events) ? events : [] });
}

export { b64u, NODE_ID_RE };
