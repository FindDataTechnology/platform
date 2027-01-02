import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { CREDENTIAL_ACTIONS, KNOWN_ACTIONS, evaluate } from "../lib/rbac-decision.js";
import { decideCredential, normalizePrincipal, openVault } from "../lib/credential-vault.js";

const KEY = "-----BEGIN OPENSSH PRIVATE KEY-----\nRBACWIRE\n-----END OPENSSH PRIVATE KEY-----";

function vaultWith(policies) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cred-rbac-"));
  const env = { FACET_CRED_DIR: dir, FACET_CRED_POLICY: "" };
  const vault = openVault({ dir, env, policies });
  return { dir, env, vault };
}

const allowOps = {
  id: "p-cred-ops",
  principal: { kind: "service", id: "ops" },
  resource: "cred-winadmin",
  actions: ["credential.read"],
  effect: "allow",
  mode: "enforce",
};

test("rbac-wire: credential.read/write 是已知动作（不再被判 unknown_action）", () => {
  assert.deepEqual([...CREDENTIAL_ACTIONS], ["credential.read", "credential.write"]);
  for (const a of CREDENTIAL_ACTIONS) assert.ok(KNOWN_ACTIONS.includes(a), `${a} 应在 KNOWN_ACTIONS`);
  const r = evaluate({
    principal: { kind: "service", id: "ops" },
    action: "credential.write",
    resource: "cred-x",
    policies: [],
    defaultEffect: "deny",
  });
  assert.notEqual(r.verdict, "deny");
  assert.equal(r.reason.includes("unknown_action"), false, `不应是 unknown_action，实际：${r.reason}`);
});

test("rbac-wire: 只授权单条凭据时，别的条目读不到（读明文），元数据仍可见", () => {
  const { vault } = vaultWith([allowOps]);
  // 用 allow 策略建档（写入需要 credential.write，这里补一条 allow）
  const writer = openVault({
    dir: vault.dir,
    env: { FACET_CRED_DIR: vault.dir, FACET_CRED_POLICY: "" },
    policies: [{ ...allowOps, actions: ["credential.read", "credential.write"], resource: "*" }],
  });
  writer.put({ id: "cred-winadmin", kind: "ssh-key", scope: { hosts: ["windows-admin"] }, secret: KEY, principal: "service:ops" });
  writer.put({ id: "cred-other", kind: "password", scope: { hosts: ["other"] }, secret: "x", principal: "service:ops" });

  const ok = vault.reveal({ id: "cred-winadmin", principal: "service:ops", host: "windows-admin" });
  assert.equal(ok.ok, true);

  const denied = vault.reveal({ id: "cred-other", principal: "service:ops" });
  assert.equal(denied.ok, false);
  assert.equal(denied.error.code, "CRED_DENIED");

  // 元数据默认档 allow：任何会话都能看见「有哪些凭据」，但看不到密文
  const listed = vault.list({ principal: "service:somebody-else" });
  assert.equal(listed.ok, true);
  assert.equal(listed.entries.length, 2);
  assert.equal(listed.entries[0].ciphertext, undefined);
});

test("rbac-wire: 显式 deny 压过元数据的默认 allow", () => {
  const { vault } = vaultWith([
    {
      id: "p-cred-metadata-deny",
      principal: { kind: "service", id: "leaky" },
      resource: "metadata",
      actions: ["credential.read"],
      effect: "deny",
      mode: "enforce",
    },
  ]);
  const res = vault.list({ principal: "service:leaky" });
  assert.equal(res.ok, false);
  assert.equal(res.error.code, "CRED_DENIED");
  assert.equal(vault.list({ principal: "service:other" }).ok, true);
});

test("rbac-wire: shadow 档只记录不拦截，enforce 才拦", () => {
  const shadowDeny = {
    id: "p-shadow-deny",
    principal: { kind: "service", id: "ops" },
    resource: "cred-winadmin",
    actions: ["credential.read", "credential.write"],
    effect: "deny",
    mode: "shadow",
  };
  const { vault } = vaultWith([shadowDeny]);
  vault.put({ id: "cred-winadmin", kind: "token", secret: "tok", principal: "service:ops" });
  const shadow = vault.reveal({ id: "cred-winadmin", principal: "service:ops" });
  assert.equal(shadow.ok, true, "shadow 档不应拦截");
  assert.equal(shadow.secret, "tok");

  const enforced = openVault({
    dir: vault.dir,
    env: { FACET_CRED_DIR: vault.dir, FACET_CRED_POLICY: "" },
    policies: [{ ...shadowDeny, mode: "enforce" }],
  });
  const blocked = enforced.reveal({ id: "cred-winadmin", principal: "service:ops" });
  assert.equal(blocked.ok, false);
  assert.equal(blocked.error.code, "CRED_DENIED");
});

test("rbac-wire: 身份归一（字符串 → {kind,id}）", () => {
  assert.deepEqual(normalizePrincipal("agent:ops-bot"), { kind: "agent", id: "ops-bot" });
  assert.deepEqual(normalizePrincipal("local"), { kind: "service", id: "local" });
  assert.equal(normalizePrincipal({ kind: "user", id: "chengsishi" }).kind, "user");
});

test("rbac-wire: 没有策略文件且没有 FACET_CRED_POLICY 时，明文一律 deny", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cred-rbac-"));
  const env = { FACET_CRED_DIR: dir }; // 无 FACET_RBAC_POLICIES_FILE、无 FACET_CRED_POLICY
  const seeded = openVault({ dir, env: { ...env, FACET_CRED_POLICY: '{"allow":[{"principal":"*","action":"credential.write","resource":"*"}]}' } });
  seeded.put({ id: "cred-z", kind: "token", secret: "zzz" });
  const vault = openVault({ dir, env });
  const res = vault.reveal({ id: "cred-z", principal: "service:ops" });
  assert.equal(res.ok, false);
  assert.equal(res.error.code, "CRED_DENIED");
  assert.equal(vault.list({ principal: "service:ops" }).ok, true, "无策略来源时元数据仍可列");
  const decision = decideCredential({ principal: "service:ops", action: "credential.write", resource: "x" }, { env });
  assert.equal(decision.allow, false);
});

test("rbac-wire: 引导期（无策略来源）本机人类账号可读可写，别的身份不行", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cred-boot-"));
  const env = { FACET_CRED_DIR: dir }; // 完全没有策略来源
  const vault = openVault({ dir, env });
  const me = os.userInfo().username;

  const put = vault.put({ id: "cred-boot", kind: "token", secret: "s3cret", principal: `user:${me}` });
  assert.equal(put.ok, true, "本机人类账号应能写入");

  const got = vault.reveal({ id: "cred-boot", principal: `user:${me}` });
  assert.equal(got.ok, true);
  assert.equal(got.secret, "s3cret");

  const others = ["service:ops", "agent:tide-slot-3", `user:${me}-someone-else`];
  for (const p of others) {
    const denied = vault.reveal({ id: "cred-boot", principal: p });
    assert.equal(denied.ok, false, `${p} 不应读到明文`);
    assert.equal(denied.error.code, "CRED_DENIED");
    assert.equal(vault.put({ id: `cred-${p.replace(/[^a-z0-9]/gi, "-")}`, kind: "token", secret: "x", principal: p }).ok, false);
  }
});
