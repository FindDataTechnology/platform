// expose-grants — 跨机对外入口的任务级授权令牌（Ed25519 delegation grant）。
//
// 令牌形状（与能力端点注册表/网关的授权链同源，独立版本前缀便于区分）：
//   exg1.<base64url(JSON payload)>.<base64url(ed25519 signature)>
// payload = { v:1, jti, svc, sub, scope:["/api/chat"], iat, exp, iss:"facet-expose" }
// - 令牌只由控制面（facet）用私钥签发；边缘每次请求验签 + 查目录里的 grant 记录
//   （撤销记录 revoked_at 一票否决，不缓存 → 撤销下一请求即生效）。
// - 短时：TTL 分钟级；默认 10 分钟，最长 7 天；过期由 exp 裁决。
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

const b64url = (buf) => Buffer.from(buf).toString("base64url");
const fromB64url = (s) => Buffer.from(String(s), "base64url");

/** 读取或生成签发密钥（Ed25519）。私钥只留本机文件（0600），对外只公开公钥。 */
export function loadOrCreateSigningKey(file, { fsImpl = fs } = {}) {
  try {
    const saved = JSON.parse(fsImpl.readFileSync(file, "utf8"));
    if (saved?.privateKeyPem && saved?.publicKeyPem) {
      const privateKey = crypto.createPrivateKey(saved.privateKeyPem);
      return { privateKey, publicKey: crypto.createPublicKey(privateKey), privateKeyPem: saved.privateKeyPem, publicKeyPem: saved.publicKeyPem, file };
    }
  } catch (e) {
    if (e?.code !== "ENOENT") throw e;
  }
  const { privateKey, publicKey } = crypto.generateKeyPairSync("ed25519");
  const privateKeyPem = privateKey.export({ type: "pkcs8", format: "pem" }).toString();
  const publicKeyPem = publicKey.export({ type: "spki", format: "pem" }).toString();
  fsImpl.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  fsImpl.writeFileSync(tmp, JSON.stringify({ alg: "ed25519", privateKeyPem, publicKeyPem, createdAt: new Date().toISOString() }, null, 2), { mode: 0o600 });
  fsImpl.renameSync(tmp, file);
  return { privateKey, publicKey, privateKeyPem, publicKeyPem, file };
}

/** 签一个 expose grant。payload 由调用方补齐 {jti, svc, sub, scope, iat, exp}。 */
export function signExposeGrant(payload, privateKey) {
  const full = { v: 1, ...payload };
  const body = b64url(JSON.stringify(full));
  const sig = crypto.sign(null, Buffer.from(`exg1.${body}`), privateKey).toString("base64url");
  return `exg1.${body}.${sig}`;
}

/** 验签（只做密码学 + exp 校验；是否被撤销/是否属于该 service 由目录裁决）。 */
export function verifyExposeGrant(token, publicKey, { nowMs = Date.now() } = {}) {
  const parts = String(token ?? "").trim().split(".");
  if (parts.length !== 3 || parts[0] !== "exg1") return { ok: false, error: "malformed" };
  let payload;
  try {
    payload = JSON.parse(fromB64url(parts[1]).toString("utf8"));
  } catch {
    return { ok: false, error: "malformed" };
  }
  let sigOk = false;
  try {
    sigOk = crypto.verify(null, Buffer.from(`exg1.${parts[1]}`), publicKey, fromB64url(parts[2]));
  } catch {
    sigOk = false;
  }
  if (!sigOk) return { ok: false, error: "bad-signature" };
  if (!payload || typeof payload !== "object") return { ok: false, error: "malformed" };
  if (typeof payload.exp !== "number" || payload.exp * 1000 <= nowMs) return { ok: false, error: "expired" };
  if (typeof payload.svc !== "string" || !payload.svc) return { ok: false, error: "malformed" };
  return { ok: true, payload };
}

/** 从请求里抽 grant：Authorization: Bearer exg1… 或 ?grant=exg1…（URL 一次性令牌）。 */
export function extractGrantToken(req) {
  const auth = String(req?.headers?.authorization ?? "");
  if (auth.toLowerCase().startsWith("bearer ")) {
    const tok = auth.slice(7).trim();
    if (tok.startsWith("exg1.")) return tok;
  }
  const raw = String(req?.url ?? "");
  const qi = raw.indexOf("?");
  if (qi >= 0) {
    const params = new URLSearchParams(raw.slice(qi + 1));
    const g = params.get("grant");
    if (g && g.startsWith("exg1.")) return g;
  }
  return null;
}
