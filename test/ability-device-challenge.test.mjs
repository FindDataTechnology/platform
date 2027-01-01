// 设备配对前的 Ed25519 挑战：私钥不出设备，服务端只验签。

import test from "node:test";
import assert from "node:assert/strict";
import { generateKeyPairSync, sign as cryptoSign } from "node:crypto";
import { ATTESTATION_CODES, createDeviceChallenge, deviceAttestationMessage, normalizePublicKey, verifyDeviceAttestation } from "../lib/ability-device-challenge.js";

const NOW = 1_767_225_600_000; // 毫秒：与路由侧 Date.now() 同一单位
const keys = generateKeyPairSync("ed25519");
const publicKeyB64 = keys.publicKey.export({ type: "spki", format: "der" }).toString("base64");

const challengeFor = (deviceId = "dev-1", ttlSec = 120) => createDeviceChallenge({ deviceId, now: NOW, ttlSec }).challenge;
const signChallenge = (challenge, privateKey = keys.privateKey) => {
  const message = deviceAttestationMessage(challenge);
  return cryptoSign(null, Buffer.from(message, "utf8"), privateKey).toString("base64");
};

test("a challenge binds deviceId, nonce and expiry into one signable message", () => {
  const ch = challengeFor();
  assert.equal(ch.schema, "ability-device-challenge/1");
  assert.equal(ch.deviceId, "dev-1");
  assert.equal(ch.expiresAt, NOW + 120_000);
  assert.match(ch.message, /^ability-device-challenge\/1\|dev-1\|.+\|1767225720000$/);
});

test("a genuine signature over the server binding message is accepted", () => {
  const ch = challengeFor();
  const r = verifyDeviceAttestation({ challenge: ch, deviceId: "dev-1", publicKey: publicKeyB64, signature: signChallenge(ch), now: NOW });
  assert.equal(r.ok, true);
  assert.match(r.publicKeyPem, /BEGIN PUBLIC KEY/);
});

test("a signature from another key is rejected as attestation_invalid", () => {
  const ch = challengeFor();
  const other = generateKeyPairSync("ed25519");
  const r = verifyDeviceAttestation({ challenge: ch, deviceId: "dev-1", publicKey: publicKeyB64, signature: signChallenge(ch, other.privateKey), now: NOW });
  assert.equal(r.ok, false);
  assert.equal(r.code, ATTESTATION_CODES.INVALID);
});

test("an expired challenge is refused even with a perfect signature", () => {
  const ch = challengeFor();
  const r = verifyDeviceAttestation({ challenge: ch, deviceId: "dev-1", publicKey: publicKeyB64, signature: signChallenge(ch), now: NOW + 121_000 });
  assert.equal(r.code, ATTESTATION_CODES.EXPIRED);
});

test("replaying another device's challenge is refused by binding", () => {
  const ch = challengeFor("dev-1");
  const r = verifyDeviceAttestation({ challenge: ch, deviceId: "dev-2", publicKey: publicKeyB64, signature: signChallenge(ch), now: NOW });
  assert.equal(r.code, ATTESTATION_CODES.BINDING);
});

test("tampering with the expiry invalidates the signature", () => {
  const ch = challengeFor();
  const sig = signChallenge(ch);
  const tampered = { ...ch, expiresAt: ch.expiresAt + 3600 };
  const r = verifyDeviceAttestation({ challenge: tampered, deviceId: "dev-1", publicKey: publicKeyB64, signature: sig, now: NOW });
  assert.equal(r.code, ATTESTATION_CODES.INVALID);
});

test("a non-key public key blob is refused with ability_device_key_invalid", () => {
  const ch = challengeFor();
  const r = verifyDeviceAttestation({ challenge: ch, deviceId: "dev-1", publicKey: "not-a-key", signature: "AAAA", now: NOW });
  assert.equal(r.code, ATTESTATION_CODES.KEY);
});

test("normalizePublicKey accepts PEM and base64 SPKI alike", () => {
  const pem = keys.publicKey.export({ type: "spki", format: "pem" }).toString();
  assert.equal(normalizePublicKey(pem).ok, true);
  assert.equal(normalizePublicKey(publicKeyB64).ok, true);
  assert.equal(normalizePublicKey("").code, ATTESTATION_CODES.KEY);
});
