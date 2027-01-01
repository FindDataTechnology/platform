// ── Device attestation (ability-device-challenge/1) ─────────────────────────
//
// 配对不是「填一个 deviceId」。云端能力的门要挡住的是：随便一台机器声称自己是
// 客户那台机器。所以配对前先发一个一次性 nonce，设备用 ADR-0020 的 Ed25519 私钥
// 对「绑定声明」签名，服务端只验签、不接触私钥。
//
// 纯函数 + node:crypto；nonce 的存储与一次性消费由调用方负责（routes 层）。

import { createPublicKey, randomBytes, verify as cryptoVerify } from "node:crypto";

export const DEVICE_CHALLENGE_SCHEMA = "ability-device-challenge/1";

export const ATTESTATION_CODES = Object.freeze({
  EXPIRED: "ability_device_challenge_expired",
  INVALID: "ability_device_attestation_invalid",
  KEY: "ability_device_key_invalid",
  BINDING: "ability_device_binding_mismatch",
  MISSING: "ability_device_challenge_missing",
});

/** 绑定声明：deviceId + nonce + 过期时刻。改任何一个字段都会验签失败。 */
export function deviceAttestationMessage({ deviceId, nonce, expiresAt } = {}) {
  return `${DEVICE_CHALLENGE_SCHEMA}|${String(deviceId ?? "")}|${String(nonce ?? "")}|${String(expiresAt ?? "")}`;
}

/** 发一个挑战。`nonce` 由服务端生成，客户端只能签、不能改。 */
export function createDeviceChallenge({ deviceId, now, ttlSec = 120, nonce } = {}) {
  if (!Number.isFinite(now)) return { ok: false, code: ATTESTATION_CODES.INVALID, challenge: null, errors: ["now 必填"] };
  const id = String(deviceId ?? "").trim();
  if (!id) return { ok: false, code: ATTESTATION_CODES.BINDING, challenge: null, errors: ["deviceId 必填"] };
  const token = String(nonce ?? randomBytes(18).toString("base64url"));
  const expiresAt = Math.floor(now) + Math.max(1, Math.floor(ttlSec)) * 1000;
  return {
    ok: true,
    code: null,
    challenge: {
      schema: DEVICE_CHALLENGE_SCHEMA,
      deviceId: id,
      nonce: token,
      issuedAt: Math.floor(now),
      expiresAt,
      message: deviceAttestationMessage({ deviceId: id, nonce: token, expiresAt }),
    },
  };
}

/** 公钥：接受 PEM，也接受 base64(SPKI DER)（客户端最常给的就是后者）。 */
export function normalizePublicKey(publicKey) {
  const raw = String(publicKey ?? "").trim();
  if (!raw) return { ok: false, code: ATTESTATION_CODES.KEY, errors: ["publicKey 必填"] };
  try {
    if (raw.includes("BEGIN PUBLIC KEY")) {
      return { ok: true, key: createPublicKey(raw), pem: raw };
    }
    const body = raw.replace(/-----[^-]+-----/g, "").replace(/\s+/g, "");
    const pem = `-----BEGIN PUBLIC KEY-----\n${body.match(/.{1,64}/g)?.join("\n") ?? body}\n-----END PUBLIC KEY-----\n`;
    return { ok: true, key: createPublicKey(pem), pem };
  } catch {
    return { ok: false, code: ATTESTATION_CODES.KEY, errors: ["publicKey 无法解析为 Ed25519 SPKI"] };
  }
}

/**
 * 验签。challenge 必须是服务端自己发出的那一份（含过期时刻），
 * 客户端回传的 deviceId 必须与挑战一致 —— 否则就是把别人的挑战挪来用。
 */
export function verifyDeviceAttestation({ challenge, deviceId, publicKey, signature, now } = {}) {
  const ch = challenge && typeof challenge === "object" ? challenge : null;
  if (!ch || ch.schema !== DEVICE_CHALLENGE_SCHEMA) return { ok: false, code: ATTESTATION_CODES.MISSING, errors: ["挑战缺失或不合法"] };
  if (!Number.isFinite(now)) return { ok: false, code: ATTESTATION_CODES.INVALID, errors: ["now 必填"] };
  if (Number(ch.expiresAt) <= Math.floor(now)) return { ok: false, code: ATTESTATION_CODES.EXPIRED, errors: ["挑战已过期"] };
  if (String(deviceId ?? "") !== ch.deviceId) return { ok: false, code: ATTESTATION_CODES.BINDING, errors: ["deviceId 与挑战不一致"] };

  const key = normalizePublicKey(publicKey);
  if (!key.ok) return { ok: false, code: key.code, errors: key.errors };

  let sig;
  try {
    sig = Buffer.from(String(signature ?? ""), "base64");
  } catch {
    return { ok: false, code: ATTESTATION_CODES.INVALID, errors: ["signature 必须是 base64"] };
  }
  if (sig.length === 0) return { ok: false, code: ATTESTATION_CODES.INVALID, errors: ["signature 必填"] };

  const message = deviceAttestationMessage(ch);
  const valid = cryptoVerify(null, Buffer.from(message, "utf8"), key.key, sig);
  if (!valid) return { ok: false, code: ATTESTATION_CODES.INVALID, errors: ["签名与绑定声明不符"], message };
  return { ok: true, code: null, errors: [], publicKeyPem: key.pem, message };
}
