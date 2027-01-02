// us-credential-agent-principal / us-credential-runtime-selfserve 的回归：
//  1) agent 会话必须以 agent 身份被裁决（不能默认借用本机 owner 全权）
//  2) 策略随能力一起装（<凭据目录>/policies.json），agent 只能读授权主机/空间
//  3) 写操作只给人类 owner，agent 代写要显式 --as-owner 并落 escalatedBy
//  4) 缺运行时的机器必须显式 CRED_RUNTIME_MISSING（不许静默退化成翻文件）
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { runCredCommand } from "../facet/cli/cred-commands.mjs";
import { openVault, resolvePrincipal, vaultStatus, loadPolicies } from "../lib/credential-vault.js";
import { validatePolicy } from "../lib/rbac-decision.js";

const REPO = path.resolve(import.meta.dirname, "..");
const POLICIES = path.join(REPO, "config/rbac/credentials.policies.json");
const KEY = "-----BEGIN OPENSSH PRIVATE KEY-----\nabc\n-----END OPENSSH PRIVATE KEY-----";

function tmpdir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), "cred-agent-"));
}

/** 造一个「能力已装」的环境：vault + 策略模板。 */
function installedEnv() {
  const dir = tmpdir();
  const env = { FACET_CRED_DIR: dir };
  fs.writeFileSync(path.join(dir, "policies.json"), fs.readFileSync(POLICIES, "utf8"));
  const owner = openVault({ dir, env });
  const me = `user:${os.userInfo().username}`; // 有策略后必须给显式身份：service/local 一律 fail-closed
  owner.put({ id: "cred-fleet-store", kind: "url", scope: { spaces: ["tide"] }, secret: "postgres://u:p@h/db", principal: me });
  owner.put({ id: "cred-win-admin", kind: "ssh-key", scope: { hosts: ["windows-admin", "<admin-host-ip>"] }, secret: KEY, principal: me });
  owner.put({ id: "cred-host-a", kind: "password", scope: { hosts: ["host-a"] }, secret: "rootpw", principal: me });
  owner.put({ id: "cred-loose-key", kind: "ssh-key", scope: {}, secret: KEY, principal: me });
  return { dir, env };
}

function capture(fn) {
  let text = "";
  const out = { write: (s) => (text += s) };
  const err = { write: (s) => (text += s) };
  return fn(out, err).then((code) => ({ code, text }));
}

test("principal: 显式 > agent 会话标记 > 本机人类账号", () => {
  assert.equal(resolvePrincipal({ env: {}, explicit: "agent:slot-7" }).principal, "agent:slot-7");
  assert.equal(resolvePrincipal({ env: { FACET_CRED_PRINCIPAL: "service:tide" } }).kind, "service");
  for (const key of ["FACET_AGENT_ID", "TIDE_SLOT_ID", "FACET_SLOT_ID", "DOUBAO_OFFICE_AGENT_NAME"]) {
    const r = resolvePrincipal({ env: { [key]: "slot-3" } });
    assert.equal(r.principal, "agent:slot-3", `${key} 应解析成 agent 身份`);
    assert.equal(r.source, `agent_env:${key}`);
  }
  const fallback = resolvePrincipal({ env: {} });
  assert.equal(fallback.principal, `user:${os.userInfo().username}`);
  assert.equal(fallback.source, "os_owner");
});

test("policies: 随能力一起装（<凭据目录>/policies.json 自动生效）且模板本身校验通过", () => {
  const { env } = installedEnv();
  const loaded = loadPolicies(env);
  assert.ok(Array.isArray(loaded.policies), "应从凭据目录加载策略");
  assert.match(loaded.source, /policies\.json$/);
  for (const p of loaded.policies) {
    const v = validatePolicy(p);
    assert.equal(v.ok, true, `${p.id} 非法：${v.errors?.join(";")}`);
  }
});

test("agent：可列元数据、可读授权主机/空间，读不到未授权主机与 root 口令农场", () => {
  const { dir, env } = installedEnv();
  const vault = openVault({ dir, env });
  const agent = "agent:slot-1";

  assert.equal(vault.list({ principal: agent }).ok, true, "元数据列面应对 agent 开放");
  assert.equal(vault.reveal({ id: "cred-fleet-store", principal: agent }).ok, true, "tide 空间凭据可读");
  assert.equal(vault.reveal({ id: "cred-win-admin", principal: agent, host: "windows-admin" }).ok, true);

  const cheap = vault.reveal({ id: "cred-host-a", principal: agent });
  assert.equal(cheap.ok, false, "未授权主机不该读得到");
  assert.match(cheap.error.message, /cred-agent-deny-root-password-farm|默认档/, "deny 策略应压过");

  const loose = vault.reveal({ id: "cred-loose-key", principal: agent });
  assert.equal(loose.ok, false, "scope 为空的散落私钥不在 agent 授权范围");
});

test("agent：不能建/轮换/删除凭据；owner 可以", () => {
  const { dir, env } = installedEnv();
  const vault = openVault({ dir, env });
  const agent = "agent:slot-1";
  assert.equal(vault.put({ id: "cred-new", kind: "token", secret: "x", principal: agent }).ok, false);
  assert.equal(vault.remove({ id: "cred-win-admin", principal: agent }).ok, false);
  const me = `user:${os.userInfo().username}`;
  assert.equal(vault.put({ id: "cred-new", kind: "token", secret: "x", principal: me }).ok, true);
});

test("deny 策略的条件在有/无上下文时都不误伤元数据列面", () => {
  const { dir, env } = installedEnv();
  const vault = openVault({ dir, env });
  const res = vault.list({ principal: "agent:slot-1" });
  assert.equal(res.ok, true);
  assert.equal(res.entries.length, 4);
});

test("agent 可以跑明文残留审计（只回路径与原因，不回明文）", () => {
  const { dir, env } = installedEnv();
  const vault = openVault({ dir, env });
  const leaky = path.join(dir, "leaky.json");
  fs.writeFileSync(leaky, JSON.stringify({ password: "p@ss" }));
  const res = vault.audit({ extraPaths: [leaky], principal: "agent:slot-1" });
  assert.equal(res.ok, true, "审计是收口的必要动作，agent 应当能跑");
  assert.equal(res.clean, false);
  assert.match(res.findings[0].path, /leaky\.json$/);
  assert.doesNotMatch(JSON.stringify(res.findings), /p@ss/, "审计结果不许带明文");
});

test("运行时缺失：显式报 CRED_RUNTIME_MISSING（退出码 3）且不建目录", async () => {
  const dir = path.join(tmpdir(), "not-installed");
  const env = { FACET_CRED_DIR: dir, FACET_CRED_AUDIT_LOG: "off" };
  const { code, text } = await capture((out, err) => runCredCommand(["ls"], { env, out, err }));
  assert.equal(code, 3);
  assert.match(text, /CRED_RUNTIME_MISSING/);
  assert.match(text, /install-cred-runtime\.sh/);
  assert.equal(fs.existsSync(dir), false, "只读命令不许在没装运行时的机器上建 vault 目录");

  const doctor = await capture((out, err) => runCredCommand(["doctor", "--json"], { env, out, err }));
  assert.equal(doctor.code, 3);
  assert.match(doctor.text, /"runtime": "missing"/);
});

test("installedEnv 之外：init 建空 vault，doctor 转 present", async () => {
  const dir = tmpdir();
  const env = { FACET_CRED_DIR: dir, FACET_CRED_AUDIT_LOG: "off" };
  const init = await capture((out, err) => runCredCommand(["init"], { env, out, err }));
  assert.equal(init.code, 0);
  const status = vaultStatus({ dir, env });
  assert.equal(status.present, true);
  assert.equal(status.keyPresent, true);
  assert.equal(status.entries, 0);
  const doctor = await capture((out, err) => runCredCommand(["doctor", "--json"], { env, out, err }));
  assert.equal(doctor.code, 0);
  assert.match(doctor.text, /"runtime": "present"/);
});

test("agent 代写：只有 --as-owner <本机 owner> 能过，并在审计记 escalatedBy", async () => {
  const { dir, env } = installedEnv();
  const audit = path.join(dir, "audit.log");
  const me = os.userInfo().username;
  const agentEnv = { ...env, FACET_AGENT_ID: "slot-9", FACET_CRED_AUDIT_LOG: audit };

  const secretFile = path.join(dir, "secret.txt");
  fs.writeFileSync(secretFile, "tok-value");
  const denied = await capture((out, err) =>
    runCredCommand(["set", "cred-by-agent", "--kind", "token", "--file", secretFile], {
      env: agentEnv,
      out,
      err,
    }),
  );
  assert.notEqual(denied.code, 0, "agent 直接写应当被拒");

  const wrong = await capture((out, err) =>
    runCredCommand(["set", "cred-by-agent", "--kind", "token", "--file", secretFile, "--as-owner", "someone-else"], {
      env: agentEnv,
      out,
      err,
    }),
  );
  assert.equal(wrong.code, 2, "不能冒充别的 owner");

  const ok = await capture((out, err) =>
    runCredCommand(["set", "cred-by-agent", "--kind", "token", "--file", secretFile, "--as-owner", me], {
      env: agentEnv,
      out,
      err,
    }),
  );
  assert.equal(ok.code, 0);
  const logged = fs.readFileSync(audit, "utf8");
  assert.match(logged, /"event":"cred.escalation"/);
  assert.match(logged, /"escalatedBy":"agent:slot-9"/);
});
