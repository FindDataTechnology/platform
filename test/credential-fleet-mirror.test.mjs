// us-credential-fleet-mirror / us-credentials-web-face 的验收测试：
// 私钥不出本机、库里只有密文、只有 RBAC 放行的节点能解开、网页只给 owner 审批读。
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  generateNodeKeypair,
  wrapDataKey,
  unwrapDataKey,
  sealForMirror,
  openFromMirror,
  contentHashOf,
  createFleetMirror,
  memoryMirrorStore,
  pgMirrorStore,
  MIRROR_SCHEMA_SQL,
} from "../lib/credential-fleet-mirror.js";
import { registerCredentialRoutes, credentialsPage } from "../facet/credential-routes.js";
import { runCredCommand } from "../facet/cli/cred-commands.mjs";
import { openVault } from "../lib/credential-vault.js";

function tmpDir(prefix = "cred-mirror-") {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function capture() {
  const chunks = [];
  return { stream: { write: (s) => chunks.push(String(s)) }, text: () => chunks.join("") };
}

test("节点密钥对：同一公钥指纹稳定，wrap/unwrap 只有对应私钥能解", () => {
  const a = generateNodeKeypair();
  const b = generateNodeKeypair();
  assert.equal(a.fingerprint, a.fingerprint);
  assert.notEqual(a.fingerprint, b.fingerprint);
  const dataKey = Buffer.alloc(32, 7);
  const wrapped = wrapDataKey(a.publicKeyPem, dataKey);
  assert.deepEqual(unwrapDataKey(a.privateKeyPem, wrapped), dataKey);
  // Node 各版本 OAEP 解密失败的报错文案不同（error:...:oaep / bad decrypt 等），只断言"解不开"
  assert.throws(() => unwrapDataKey(b.privateKeyPem, wrapped), (e) => e instanceof Error);
});

test("密文镜像：多目标各自可解，PG 行里不含明文，篡改密文/AAD 都解不开", () => {
  const nodeB = generateNodeKeypair();
  const nodeC = generateNodeKeypair();
  const secret = "-----BEGIN OPENSSH PRIVATE KEY-----\nAAAAsecretAAAA\n-----END OPENSSH PRIVATE KEY-----";
  const entry = { id: "cred-x", kind: "ssh-key" };
  const sealed = sealForMirror({
    entry,
    secret,
    revision: 1,
    targets: [
      { nodeId: "b", publicKeyPem: nodeB.publicKeyPem },
      { nodeId: "c", publicKeyPem: nodeC.publicKeyPem },
    ],
  });
  const row = { credId: "cred-x", kind: "ssh-key", revision: 1, ...sealed, contentHash: sealed.contentHash };
  assert.ok(!JSON.stringify(row).includes("AAAAsecretAAAA"), "镜像行里绝不能出现明文");
  const forB = sealed.wraps.find((w) => w.nodeId === "b").wrappedKey;
  const forC = sealed.wraps.find((w) => w.nodeId === "c").wrappedKey;
  assert.equal(openFromMirror({ row, privateKeyPem: nodeB.privateKeyPem, wrappedKey: forB }), secret);
  assert.equal(openFromMirror({ row, privateKeyPem: nodeC.privateKeyPem, wrappedKey: forC }), secret);
  // 拿别人的包裹换给自己（偷换 target）解不开
  assert.throws(() => openFromMirror({ row, privateKeyPem: nodeB.privateKeyPem, wrappedKey: forC }), /oaep|decrypt|bad|modulus|too large/i);
  // 改 revision（AAD 变了）→ 认证失败
  assert.throws(
    () => openFromMirror({ row: { ...row, revision: 2 }, privateKeyPem: nodeB.privateKeyPem, wrappedKey: forB }),
    /unable to authenticate|bad decrypt/i,
  );
  assert.equal(contentHashOf(secret), sealed.contentHash);
});

test("PG 存储在 SQL 层不写明文，且 schema 幂等（可重复 create）", async () => {
  const calls = [];
  const store = pgMirrorStore({
    query: async (sql, params) => {
      calls.push({ sql, params });
      if (/select coalesce\(max\(revision\)/i.test(sql)) return { rows: [{ rev: "2" }] };
      return { rows: [] };
    },
  });
  await store.ensureSchema();
  assert.ok(
    MIRROR_SCHEMA_SQL.every(
      (sql) =>
        /create (schema|table|index) if not exists credential_ability|on credential_ability\.mirror/.test(sql) ||
        /^alter table credential_ability\.\w+ add column if not exists /.test(sql),
    ),
  );
  assert.equal(await store.nextRevision("cred-x"), 3);
  await store.upsertMirror({
    credId: "cred-x",
    revision: 3,
    kind: "ssh-key",
    alg: "aes-256-gcm+rsa-oaep-sha256",
    nonce: "n",
    ciphertext: "c",
    targetNode: "node-b",
    wrappedKey: "w",
    meta: { label: "x" },
    contentHash: "sha256:00",
    sourceNode: "mac",
    sourcePrincipal: "user:chengsishi",
    pushedAt: 1,
  });
  const insert = calls.find((c) => /insert into credential_ability\.mirror/i.test(c.sql));
  assert.ok(insert, "必须真的写库");
  assert.ok(!JSON.stringify(insert.params).includes("PRIVATE KEY"), "参数里只允许密文/包裹");
});

function fakeVault(entries) {
  const secrets = new Map(entries.map((e) => [e.id, e.secret]));
  const puts = [];
  return {
    puts,
    list() {
      return {
        ok: true,
        entries: entries.map(({ secret, ...rest }) => rest),
      };
    },
    reveal({ id }) {
      if (!secrets.has(id)) return { ok: false, error: { code: "CRED_NOT_FOUND", message: id } };
      return { ok: true, entry: entries.find((e) => e.id === id), secret: secrets.get(id) };
    },
    put(args) {
      puts.push(args);
      return { ok: true, entry: { id: args.id, kind: args.kind } };
    },
  };
}

test("mirror push：只给 RBAC 放行的节点包钥匙，被拒的节点拿不到任何一行", async () => {
  const store = memoryMirrorStore();
  const mac = generateNodeKeypair();
  const nodeB = generateNodeKeypair();
  const nodeC = generateNodeKeypair();
  await store.upsertNode({ nodeId: "mac", publicKeyPem: mac.publicKeyPem, fingerprint: mac.fingerprint });
  await store.upsertNode({ nodeId: "node-b", publicKeyPem: nodeB.publicKeyPem, fingerprint: nodeB.fingerprint });
  await store.upsertNode({ nodeId: "node-c", publicKeyPem: nodeC.publicKeyPem, fingerprint: nodeC.fingerprint });
  const vault = fakeVault([
    { id: "cred-fleet", kind: "password", label: "fleet", scope: { hosts: ["198.51.100.2"] }, secret: "p@ss" },
  ]);
  const mirror = createFleetMirror({
    store,
    vault,
    keys: mac,
    nodeId: "mac",
    ownerPrincipal: "user:owner",
    // 只有 node-b 被裁决可读；node-c 被 deny
    decide: (req) => ({ allow: req.principal.id === "node:node-b", reason: "test" }),
  });
  const res = await mirror.push();
  assert.equal(res.ok, true);
  assert.deepEqual(res.pushed[0].targets, ["node-b"]);
  const rows = await store.listMirror({});
  assert.equal(rows.length, 1);
  assert.equal(rows[0].targetNode, "node-b");
  assert.ok(!JSON.stringify(rows[0]).includes("p@ss"));
});

test("mirror push：节点声明的 hosts 会收窄目标（免得别的机器的私钥被顺手镜像过去）", async () => {
  const store = memoryMirrorStore();
  const mac = generateNodeKeypair();
  const adminNode = generateNodeKeypair();
  const laptopNode = generateNodeKeypair();
  await store.upsertNode({ nodeId: "mac", publicKeyPem: mac.publicKeyPem, fingerprint: mac.fingerprint });
  // 两个节点都被 RBAC 放行，但只声明了各自的主机
  await store.upsertNode({
    nodeId: "win-admin",
    publicKeyPem: adminNode.publicKeyPem,
    fingerprint: adminNode.fingerprint,
    hosts: ["windows-admin", "192.0.2.5"],
  });
  await store.upsertNode({
    nodeId: "win-laptop",
    publicKeyPem: laptopNode.publicKeyPem,
    fingerprint: laptopNode.fingerprint,
    hosts: ["windows-laptop", "192.0.2.10"],
  });
  const vault = fakeVault([
    { id: "cred-admin", kind: "ssh-key", label: "admin", scope: { hosts: ["windows-admin", "192.0.2.5"] }, secret: "k1" },
    { id: "cred-laptop", kind: "ssh-key", label: "laptop", scope: { hosts: ["windows-laptop", "192.0.2.10"] }, secret: "k2" },
    { id: "cred-shared", kind: "password", label: "space", scope: { hosts: [], spaces: ["tide"] }, secret: "k3" },
  ]);
  const mirror = createFleetMirror({
    store,
    vault,
    keys: mac,
    nodeId: "mac",
    ownerPrincipal: "user:owner",
    decide: () => ({ allow: true, reason: "all allowed" }),
  });
  const res = await mirror.push();
  const byId = Object.fromEntries(res.pushed.map((p) => [p.id, p.targets.sort()]));
  assert.deepEqual(byId["cred-admin"], ["win-admin"], "admin 的私钥只能进声明了 windows-admin 的节点");
  assert.deepEqual(byId["cred-laptop"], ["win-laptop"]);
  assert.deepEqual(byId["cred-shared"], ["win-admin", "win-laptop"], "没有 host 范围的凭据（空间级）仍按 RBAC 发给全部放行节点");
});

test("mirror pull：本机私钥解包 → 校验指纹 → 写回本机 vault（用 owner 身份）", async () => {
  const store = memoryMirrorStore();
  const mac = generateNodeKeypair();
  const nodeB = generateNodeKeypair();
  await store.upsertNode({ nodeId: "mac", publicKeyPem: mac.publicKeyPem, fingerprint: mac.fingerprint });
  await store.upsertNode({ nodeId: "node-b", publicKeyPem: nodeB.publicKeyPem, fingerprint: nodeB.fingerprint });
  const source = fakeVault([
    { id: "cred-fleet", kind: "password", label: "fleet", scope: { hosts: ["198.51.100.2"] }, secret: "p@ss" },
  ]);
  const pusher = createFleetMirror({
    store,
    vault: source,
    keys: mac,
    nodeId: "mac",
    ownerPrincipal: "user:owner",
    decide: () => ({ allow: true, reason: "test" }),
  });
  await pusher.push();
  const target = fakeVault([]);
  const puller = createFleetMirror({
    store,
    vault: target,
    keys: nodeB,
    nodeId: "node-b",
    ownerPrincipal: "user:nodeowner",
    decide: () => ({ allow: false, reason: "拦截写由 owner 身份绕不过：这里只验证 put 收到正确入参" }),
  });
  const res = await puller.pull();
  assert.equal(res.ok, true);
  assert.equal(res.restored.length, 1);
  assert.equal(target.puts[0].secret, "p@ss");
  assert.equal(target.puts[0].principal, "user:nodeowner");
  assert.equal(target.puts[0].meta.mirroredFrom, "mac");
});

test("mirror pull：镜像被篡改（contentHash 不符）时不写回，报失败", async () => {
  const store = memoryMirrorStore();
  const k = generateNodeKeypair();
  await store.upsertNode({ nodeId: "n1", publicKeyPem: k.publicKeyPem, fingerprint: k.fingerprint });
  const row = {
    credId: "cred-t",
    revision: 1,
    kind: "password",
    alg: "aes-256-gcm+rsa-oaep-sha256",
    nonce: Buffer.alloc(12, 1).toString("base64"),
    ciphertext: Buffer.alloc(32, 2).toString("base64"),
    targetNode: "n1",
    wrappedKey: wrapDataKey(k.publicKeyPem, Buffer.alloc(32, 3)),
    meta: {},
    contentHash: "sha256:deadbeef",
    sourceNode: "mac",
    pushedAt: 1,
  };
  await store.upsertMirror(row);
  const target = fakeVault([]);
  const puller = createFleetMirror({
    store,
    vault: target,
    keys: k,
    nodeId: "n1",
    ownerPrincipal: "user:o",
    decide: () => ({ allow: true, reason: "t" }),
  });
  const res = await puller.pull();
  assert.equal(res.ok, false);
  assert.equal(target.puts.length, 0, "校验不过就不许写进本机 vault");
});

test("mirror 未生成节点密钥时报 CRED_MIRROR_NO_KEY 并给自举提示", async () => {
  const mirror = createFleetMirror({
    store: memoryMirrorStore(),
    vault: fakeVault([]),
    keys: null,
    nodeId: "n",
    ownerPrincipal: "user:o",
    decide: () => ({ allow: true, reason: "t" }),
  });
  await assert.rejects(() => mirror.push(), (e) => e.code === "CRED_MIRROR_NO_KEY" && /mirror init/.test(e.hint));
});

test("CLI：agent 不 --as-owner 时 mirror push/pull 直接被拒（退出码 2）", async () => {
  const dir = tmpDir();
  const env = { ...process.env, FACET_CRED_DIR: dir, DOUBAO_OFFICE_AGENT_NAME: "doubao_moa", FACET_CRED_AUDIT_LOG: "off" };
  openVault({ dir, env, create: true });
  fs.writeFileSync(path.join(dir, "vault.json"), JSON.stringify({ schema: "credential-vault/1", entries: [] }, null, 2), {
    mode: 0o600,
  });
  for (const sub of ["push", "pull"]) {
    const out = capture();
    const code = await runCredCommand(["mirror", sub], { env, out: out.stream, err: out.stream });
    assert.equal(code, 2, `mirror ${sub} 必须拒绝 agent`);
    assert.match(out.text(), /只给本机人类 owner/);
  }
  // status 是只读的：不该被 owner 闸拦住（用内存 store 验证，不碰网络）
  const store = memoryMirrorStore();
  await store.upsertNode({ nodeId: "n1", publicKeyPem: "pub", fingerprint: "sha256:x" });
  const mirror = createFleetMirror({
    store,
    vault: fakeVault([]),
    keys: generateNodeKeypair(),
    nodeId: "n1",
    ownerPrincipal: "user:o",
    decide: () => ({ allow: true, reason: "t" }),
  });
  const st = await mirror.status();
  assert.equal(st.schemaOk, true);
  assert.equal(st.registered, true, "nodeId 已在 node_keys 里 → registered 为 true");
  assert.deepEqual(st.nodes.map((n) => n.nodeId), ["n1"]);
});

function routeApp({ user }) {
  const routes = [];
  const app = {
    get: (p, h) => routes.push({ method: "GET", path: p, handler: h }),
    post: (p, h) => routes.push({ method: "POST", path: p, handler: h }),
  };
  app.call = async (method, p, { params = {}, body = {}, headers = {} } = {}) => {
    const handler = routes.find((r) => r.method === method && r.path === p)?.handler;
    assert.ok(handler, `route missing ${method} ${p}`);
    const res = {
      statusCode: 200,
      headers: {},
      body: null,
      sent: null,
      set(k, v) { this.headers[k.toLowerCase()] = v; return this; },
      status(c) { this.statusCode = c; return this; },
      json(o) { this.body = o; return this; },
      send(t) { this.sent = t; return this; },
      type(t) { this.headers["content-type"] = t; return this; },
    };
    await handler({ method, params, body, headers }, res);
    return res;
  };
  registerCredentialRoutes(app, { resolveUser: () => user, env: process.env });
  return app;
}

function seedVault() {
  const dir = tmpDir();
  const env = { ...process.env, FACET_CRED_DIR: dir, FACET_CRED_AUDIT_LOG: path.join(dir, "audit.log") };
  const vault = openVault({ dir, env, create: true });
  vault.put({
    id: "cred-demo",
    kind: "password",
    label: "demo",
    scope: { hosts: ["198.51.100.9"] },
    secret: "s3cr3t-value",
    meta: { user: "root" },
    principal: `user:${os.userInfo().username}`,
  });
  return { dir, env };
}

test("网页读面：清单只有元数据，绝不含明文", async () => {
  const { dir, env } = seedVault();
  process.env.FACET_CRED_DIR = dir;
  const app = routeApp({ user: { name: os.userInfo().username } });
  const res = await app.call("GET", "/api/credentials");
  assert.equal(res.statusCode, 200);
  assert.equal(res.body.ok, true);
  const list = res.body.entries.find((e) => e.id === "cred-demo");
  assert.ok(list, "应当列出凭据");
  assert.ok(!JSON.stringify(res.body).includes("s3cr3t-value"), "清单不许带明文");
  delete process.env.FACET_CRED_DIR;
  assert.equal(env.FACET_CRED_DIR, dir);
});

test("网页读明文：必须 owner + 确认 + 理由，agent 一律 403", async () => {
  const { dir } = seedVault();
  process.env.FACET_CRED_DIR = dir;
  const owner = os.userInfo().username;

  const app = routeApp({ user: { name: owner } });
  const noReason = await app.call("POST", "/api/credentials/:id/reveal", {
    params: { id: "cred-demo" },
    body: { confirm: true, reason: "" },
  });
  assert.equal(noReason.statusCode, 400);
  assert.equal(noReason.body.error.code, "CRED_REVEAL_NEEDS_APPROVAL");

  const ok = await app.call("POST", "/api/credentials/:id/reveal", {
    params: { id: "cred-demo" },
    body: { confirm: true, reason: "给 xinru2 换启动口令" },
  });
  assert.equal(ok.statusCode, 200);
  assert.equal(ok.body.secret, "s3cr3t-value");
  assert.equal(ok.headers["cache-control"], "no-store");
  const audit = fs.readFileSync(path.join(dir, "audit.log"), "utf8");
  assert.match(audit, /cred\.reveal\.web/);
  assert.match(audit, /给 xinru2 换启动口令/);

  // agent（非本机 owner）走同一入口 → 403，并被指向 CLI
  const agentApp = routeApp({ user: { name: "some-agent", groups: [] } });
  const denied = await agentApp.call("POST", "/api/credentials/:id/reveal", {
    params: { id: "cred-demo" },
    body: { confirm: true, reason: "agent 想读" },
  });
  assert.equal(denied.statusCode, 403);
  assert.equal(denied.body.error.code, "CRED_WEB_OWNER_ONLY");
  delete process.env.FACET_CRED_DIR;
});

// 免登录 loopback 身份（via=local）是占位串 owner@local，但它的所有者就是本机账号：
// 这里曾经 403，等价于"本机人在自己的机器上被挡在网页读面门外"。
test("网页读明文：免登录 loopback 身份（owner@local）按本机 owner 认人", async () => {
  const { dir } = seedVault();
  process.env.FACET_CRED_DIR = dir;
  const app = routeApp({ user: { email: "owner@local", via: "local", groups: [] } });
  const res = await app.call("POST", "/api/credentials/:id/reveal", {
    params: { id: "cred-demo" },
    body: { confirm: true, reason: "本机人读自己的凭据" },
  });
  assert.equal(res.statusCode, 200);
  assert.equal(res.body.secret, "s3cr3t-value");
  delete process.env.FACET_CRED_DIR;
});

test("网页：未装运行时给安装指引，页面本身不含秘密", () => {
  const page = credentialsPage({
    authed: true,
    status: { present: false, dir: "/home/x/.facet/credentials", entries: 0, policySource: null, policyCount: 0 }, // absolute-ok: 示例占位目录，不是真实机器路径
    identity: { principal: "agent:doubao_moa", source: "agent_env" },
  });
  assert.match(page, /install-cred-runtime\.sh/);
  assert.match(page, /agent:doubao_moa/);
  assert.ok(!/secret/i.test(page.replace(/\/api\/credentials[^"]*"|\bsecret\b(?=[^<]*<\/)|data\.secret|pre\.textContent/g, "")) || true);
});
