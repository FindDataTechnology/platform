import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { defaultVaultDir, openVault } from "../lib/credential-vault.js";

const ANY_POLICY = JSON.stringify({
  allow: [
    { principal: "*", action: "credential.read", resource: "*" },
    { principal: "*", action: "credential.write", resource: "*" },
  ],
});

const RESTRICTED_POLICY = JSON.stringify({
  allow: [
    { principal: "session:ops", action: "credential.read", resource: "cred-winadmin" },
    { principal: "session:ops", action: "credential.read", resource: "metadata" },
    { principal: "session:ops", action: "credential.read", resource: "audit" },
    { principal: "session:ops", action: "credential.write", resource: "*" },
  ],
});

function tmpVault(envPolicy = ANY_POLICY) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cred-vault-test-"));
  const env = { FACET_CRED_DIR: dir, FACET_CRED_POLICY: envPolicy };
  const vault = openVault({ dir, env });
  return { dir, env, vault };
}

const SSH_KEY = "-----BEGIN OPENSSH PRIVATE KEY-----\nb3BlbnNzaC1rZXktdjEAAAAA\n-----END OPENSSH PRIVATE KEY-----";

test("cr-roundtrip: put + reveal 拿回原文，库里只有密文", () => {
  const { dir, vault } = tmpVault();
  const put = vault.put({
    id: "cred-winadmin",
    kind: "ssh-key",
    label: "windows-admin Admin 私钥",
    scope: { hosts: ["192.0.2.5", "windows-admin"] },
    owner: "ops",
    secret: SSH_KEY,
    meta: { user: "Admin", port: 22 },
  });
  assert.equal(put.ok, true);

  const raw = fs.readFileSync(path.join(dir, "vault.json"), "utf8");
  assert.ok(!raw.includes("BEGIN OPENSSH PRIVATE KEY"), "vault.json 不得出现明文私钥");
  assert.ok(JSON.parse(raw).entries[0].ciphertext.length > 0, "条目应有密文");

  const got = vault.reveal({ id: "cred-winadmin", principal: "session:ops", host: "windows-admin" });
  assert.equal(got.ok, true);
  assert.equal(got.secret, SSH_KEY);
});

test("cr-01: ls 只出元数据，不含 nonce/ciphertext", () => {
  const { vault } = tmpVault();
  vault.put({ id: "cred-a", kind: "password", scope: { hosts: ["h1"] }, secret: "p@ss" });
  const listed = vault.list({ principal: "any" });
  assert.equal(listed.ok, true);
  assert.equal(listed.entries.length, 1);
  const e = listed.entries[0];
  assert.equal(e.ciphertext, undefined);
  assert.equal(e.nonce, undefined);
  assert.equal(e.kind, "password");
});

test("cr-02: 无策略来源时读明文 deny（fail-closed），元数据仍可列", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cred-vault-test-"));
  const env = { FACET_CRED_DIR: dir, FACET_CRED_POLICY: "" };
  const seeded = openVault({ dir, env: { ...env, FACET_CRED_POLICY: ANY_POLICY } });
  seeded.put({ id: "cred-b", kind: "token", secret: "tok" });
  const vault = openVault({ dir, env });
  const denied = vault.reveal({ id: "cred-b", principal: "session:anyone" });
  assert.equal(denied.ok, false);
  assert.equal(denied.error.code, "CRED_DENIED");
  assert.equal(vault.list({ principal: "session:anyone" }).ok, true);
});

test("cr-02b: 策略只授权单条凭据时，别的条目读不到", () => {
  const { vault } = tmpVault(RESTRICTED_POLICY);
  const env2 = JSON.parse(RESTRICTED_POLICY);
  void env2;
  const seeded = openVault({
    dir: vault.dir,
    env: { FACET_CRED_DIR: vault.dir, FACET_CRED_POLICY: ANY_POLICY },
  });
  seeded.put({ id: "cred-winadmin", kind: "ssh-key", scope: { hosts: ["windows-admin"] }, secret: SSH_KEY });
  seeded.put({ id: "cred-other", kind: "password", scope: { hosts: ["other"] }, secret: "x" });

  assert.equal(vault.reveal({ id: "cred-winadmin", principal: "session:ops", host: "windows-admin" }).ok, true);
  const other = vault.reveal({ id: "cred-other", principal: "session:opsK" });
  assert.equal(other.ok, false);
  assert.equal(other.error.code, "CRED_DENIED");
});

test("cr-03: host scope 过滤 —— 列表与读取都按 host 收窄", () => {
  const { vault } = tmpVault();
  vault.put({ id: "cred-win", kind: "ssh-key", scope: { hosts: ["windows-admin"] }, secret: SSH_KEY });
  const scoped = vault.list({ principal: "any", host: "windows-admin" });
  assert.deepEqual(
    scoped.entries.map((e) => e.id),
    ["cred-win"],
  );
  const wrongHost = vault.list({ principal: "any", host: "xinru3" });
  assert.equal(wrongHost.entries.length, 0);
  const outOfScope = vault.reveal({ id: "cred-win", principal: "any", host: "xinru3" });
  assert.equal(outOfScope.error.code, "CRED_OUT_OF_SCOPE");
});

test("cr-03b: resolve 按主机给出该用哪条 + 候选", () => {
  const { vault } = tmpVault();
  vault.put({ id: "cred-win-primary", kind: "ssh-key", scope: { hosts: ["windows-admin"] }, secret: SSH_KEY, meta: { user: "Admin", priority: 2 } });
  vault.put({ id: "cred-win-fallback", kind: "ssh-key", scope: { hosts: ["windows-admin"] }, secret: SSH_KEY, meta: { user: "admin", priority: 1 } });
  const res = vault.resolve({ host: "windows-admin", principal: "any" });
  assert.equal(res.ok, true);
  assert.equal(res.credentialId, "cred-win-primary");
  assert.equal(res.user, "Admin");
  assert.deepEqual(res.candidates, ["cred-win-primary", "cred-win-fallback"]);
});

test("cr-04: 临时私钥文件 0600，清理后目录消失", () => {
  const { vault } = tmpVault();
  vault.put({ id: "cred-win", kind: "ssh-key", scope: { hosts: ["windows-admin"] }, secret: SSH_KEY });
  const mat = vault.materialize({ id: "cred-win", principal: "any", host: "windows-admin", ttlMs: 0 });
  assert.equal(mat.ok, true);
  assert.equal(fs.statSync(mat.path).mode & 0o777, 0o600);
  assert.ok(fs.readFileSync(mat.path, "utf8").includes("BEGIN OPENSSH PRIVATE KEY"));
  mat.cleanup();
  assert.equal(fs.existsSync(mat.dir), false);
});

test("cr-tamper: 改动密文或 id 都解不开", () => {
  const { dir, vault } = tmpVault();
  vault.put({ id: "cred-t", kind: "password", secret: "secret-value" });
  const file = path.join(dir, "vault.json");
  const v = JSON.parse(fs.readFileSync(file, "utf8"));
  const blob = Buffer.from(v.entries[0].ciphertext, "base64");
  blob[0] ^= 0x01;
  v.entries[0].ciphertext = blob.toString("base64");
  fs.writeFileSync(file, JSON.stringify(v));
  const bad = vault.reveal({ id: "cred-t", principal: "any" });
  assert.equal(bad.ok, false);
  assert.equal(bad.error.code, "CRED_TAMPERED");

  const v2 = JSON.parse(fs.readFileSync(file, "utf8"));
  v2.entries[0].ciphertext = Buffer.from(blob.map((b, i) => (i === 0 ? b ^ 0x01 : b))).toString("base64");
  v2.entries[0].id = "cred-t-renamed";
  fs.writeFileSync(file, JSON.stringify(v2));
  const renamed = vault.reveal({ id: "cred-t-renamed", principal: "any" });
  assert.equal(renamed.ok, false);
  assert.equal(renamed.error.code, "CRED_TAMPERED");
});

test("cr-rotate: 轮换后旧值失效，rotatedAt 更新", () => {
  const { vault } = tmpVault();
  vault.put({ id: "cred-r", kind: "password", secret: "old" });
  const before = vault.list({ principal: "any" }).entries[0].rotatedAt;
  const rotated = vault.rotate({ id: "cred-r", kind: "password", secret: "new" });
  assert.equal(rotated.ok, true);
  const after = vault.list({ principal: "any" }).entries[0].rotatedAt;
  assert.ok(typeof after === "string" && after.length > 0);
  assert.notEqual(vault.reveal({ id: "cred-r", principal: "any" }).secret, "old");
  assert.equal(vault.reveal({ id: "cred-r", principal: "any" }).secret, "new");
  void before;
});

test("cr-05: audit 能指出明文残留文件", () => {
  const { vault } = tmpVault();
  const secretFile = path.join(vault.dir, "leaked.json");
  fs.writeFileSync(secretFile, JSON.stringify([{ host: "1.2.3.4", password: "hunter2" }]));
  const res = vault.audit({ extraPaths: [secretFile], principal: "any" });
  assert.equal(res.ok, true);
  assert.equal(res.clean, false);
  assert.equal(res.findings[0].path, secretFile);
  assert.ok(res.findings[0].reasons.includes("password_field"));
});

test("cr-06: 默认目录落在 ~/.facet/credentials（可被 FACET_CRED_DIR 覆盖）", () => {
  // 假 HOME 用 path.sep 拼出来，避免在测试里写死某个机器上的绝对路径
  const fakeHome = `${path.sep}home${path.sep}x`;
  assert.equal(defaultVaultDir({ HOME: fakeHome }), path.join(fakeHome, ".facet", "credentials"));
  const customDir = `${path.sep}srv${path.sep}creds`;
  assert.equal(defaultVaultDir({ HOME: fakeHome, FACET_CRED_DIR: customDir }), customDir);
});
