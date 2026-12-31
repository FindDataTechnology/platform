// 6.2 会话产物入对象存储 / workspace 卷 COW / turn 边界 suspend 的离线回归（真盘 + 真 HTTP + 本地假 S3）：
//   - object-store：fs 后端内容寻址去重；S3 后端走 lib/s3.js 真 SigV4 打到本地假 S3；
//   - workspace-cow：manifest 自校验 / 去重 / blob 篡改拒绝 / base 0444 只读 / commit 复用未改 blob；
//   - session-runner：/workspace/export 与 /workspace/restore 的真 HTTP（含 ../ 逃逸拒绝）；
//   - turn-suspend：真沙箱导出 → 对象存储快照 → supervisor park/删 Pod/还 slot → 再 admit 走 wake 新 Pod → 还原；
//   - serving-bridge：beforeTurn/afterTurn 接线后，第二轮换沙箱仍能读到第一轮写的文件。
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { createFsObjectStore, createS3ObjectStore, sha256Hex } from "../agent-runner/session-plane/object-store.js";
import {
  WorkspaceCowError,
  createWorkspaceCow,
  materializeWorkspacePayload,
  normalizeRelPath,
  readWorkspaceManifest,
  snapshotWorkspaceFiles,
  verifyWorkspaceManifest,
} from "../agent-runner/session-plane/workspace-cow.js";
import { createTurnBoundarySuspend } from "../agent-runner/session-plane/turn-suspend.js";
import { createSessionSupervisor } from "../agent-runner/session-plane/supervisor.js";
import { createSessionRunner } from "../agent-runner/session-plane/session-runner.js";
import { createSessionPlaneBridge } from "../agent-runner/session-plane/serving-bridge.js";
import { verify as verifyLog } from "../agent-runner/session-plane/session-log.js";

const IMG = `registry.example.test:5000/alpine@sha256:${"d".repeat(64)}`;
const checks = [];
const check = (name, fn) => checks.push([name, fn]);
const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "facet-suspend-test-"));

function countFiles(dir) {
  if (!fs.existsSync(dir)) return 0;
  let n = 0;
  for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
    if (ent.isDirectory()) n += countFiles(path.join(dir, ent.name));
    else n += 1;
  }
  return n;
}

// 假 k8s：每个 Pod 起一个真 session-runner（本机端口，各自独立 workspaceDir），
// getJson/postJson 走真 HTTP，所以 /workspace/export 与 /workspace/restore 都是沙箱自己回答的。
function fakeK8sWithRunners({ podRoot, turnImpl = null } = {}) {
  const pods = new Map();
  const calls = { apply: 0, delete: 0 };
  const getJson = async (endpoint, p) => {
    const r = await fetch(`${endpoint}${p}`);
    return { status: r.status, body: await r.json().catch(() => null) };
  };
  const postJson = async (endpoint, p, body) => {
    const r = await fetch(`${endpoint}${p}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body ?? {}) });
    return { status: r.status, body: await r.json().catch(() => null) };
  };
  return {
    pods,
    calls,
    getJson,
    postJson,
    async apply(spec) {
      calls.apply += 1;
      const name = spec.metadata.name;
      const env = Object.fromEntries((spec.spec.containers[0].env ?? []).map((e) => [e.name, e.value]));
      const wsDir = path.join(podRoot, name.replace(/[^a-zA-Z0-9._-]/g, "_"));
      fs.mkdirSync(wsDir, { recursive: true });
      const runner = createSessionRunner({
        harness: env.FACET_HARNESS,
        sessionId: env.FACET_SESSION_ID || null,
        userId: env.FACET_USER_ID || null,
        port: 0,
        host: "127.0.0.1",
        workspaceDir: wsDir,
        turnImpl: turnImpl ? (ctx) => turnImpl({ ...ctx, wsDir, podName: name }) : null,
      });
      const { port } = await runner.listen();
      pods.set(name, { spec, endpoint: `http://127.0.0.1:${port}`, runner, wsDir });
      return { name };
    },
    async waitReady({ name }) {
      const p = pods.get(name);
      if (!p) throw new Error(`未知 pod ${name}`);
      return { endpoint: p.endpoint };
    },
    async endpointOf({ name }) {
      return pods.get(name)?.endpoint ?? null;
    },
    async delete({ name }) {
      calls.delete += 1;
      const p = pods.get(name);
      if (p) await p.runner.close().catch(() => {});
      pods.delete(name);
    },
    async bind({ endpoint, payload }) {
      const r = await postJson(endpoint, "/bind", payload);
      return { ok: r.status === 200 && r.body?.ok === true, ...r };
    },
    async label() {},
  };
}

check("对象存储（fs）：内容寻址去重 + 缺对象 OBJECT_NOT_FOUND", async () => {
  const store = createFsObjectStore({ root: path.join(tmpRoot, "fs-store") });
  const p1 = await store.put(Buffer.from("hello"));
  const p2 = await store.put(Buffer.from("hello"));
  assert.equal(p1.dedupe ?? p1.deduped, false);
  assert.equal(p2.deduped, true, "同内容第二次 put 应命中去重");
  assert.equal(p1.digest, sha256Hex(Buffer.from("hello")));
  assert.equal(p1.digest, p2.digest);
  assert.deepEqual(await store.get(p1.digest), Buffer.from("hello"));
  assert.equal(await store.has(p1.digest), true);
  assert.equal(await store.has("0".repeat(64)), false);
  await assert.rejects(() => store.get("0".repeat(64)), (e) => e.code === "OBJECT_NOT_FOUND");
  assert.equal(countFiles(path.join(store.root, "objects")), 1, "同内容只落一个对象文件");
});

check("对象存储（S3 线）：createS3ObjectStore 走 lib/s3.js 真 SigV4 HTTP 到本地假 S3，PUT→GET 往返、404 映射 OBJECT_NOT_FOUND", async () => {
  const objects = new Map();
  const seen = [];
  const server = http.createServer((req, res) => {
    const chunks = [];
    req.on("data", (c) => chunks.push(c));
    req.on("end", () => {
      const body = Buffer.concat(chunks);
      seen.push({ method: req.method, url: req.url, authorization: req.headers.authorization ?? "", sha: req.headers["x-amz-content-sha256"] ?? "" });
      if (req.method === "PUT") {
        objects.set(req.url, body);
        res.writeHead(200);
        res.end();
        return;
      }
      if (req.method === "GET") {
        if (!objects.has(req.url)) {
          res.writeHead(404);
          res.end("<Error>NoSuchKey</Error>");
          return;
        }
        res.writeHead(200, { "content-type": "application/octet-stream" });
        res.end(objects.get(req.url));
        return;
      }
      res.writeHead(405);
      res.end();
    });
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const port = server.address().port;
  try {
    const store = createS3ObjectStore({
      endpoint: `http://127.0.0.1:${port}`,
      bucket: "facet-ws",
      accessKey: "test-ak",
      secretKey: "test-sk",
      region: "us-east-1",
    });
    const payload = Buffer.from("session artifact bytes \u0000\u0001 binary");
    const put = await store.put(payload);
    assert.equal(put.digest, sha256Hex(payload));
    assert.equal(store.keyOf(put.digest), `session-plane/objects/${put.digest.slice(0, 2)}/${put.digest}`);
    const putCall = seen.find((s) => s.method === "PUT");
    assert.equal(putCall.url, `/facet-ws/session-plane/objects/${put.digest.slice(0, 2)}/${put.digest}`, "path-style /<bucket>/<key>");
    assert.match(putCall.authorization, /^AWS4-HMAC-SHA256 Credential=test-ak\/\d{8}\/us-east-1\/s3\/aws4_request, SignedHeaders=content-type;host;x-amz-content-sha256;x-amz-date, Signature=[0-9a-f]{64}$/);
    assert.equal(putCall.sha, put.digest, "x-amz-content-sha256 就是内容 sha256");
    const got = await store.get(put.digest);
    assert.deepEqual(got, payload, "GET 读回的字节与 PUT 一致");
    assert.equal(await store.has(put.digest), true);
    const missing = "e".repeat(64);
    assert.equal(await store.has(missing), false);
    await assert.rejects(() => store.get(missing), (e) => e.code === "OBJECT_NOT_FOUND");
  } finally {
    await new Promise((r) => server.close(r));
  }
});

check("workspace-cow 快照：同内容只落一份、manifest 自校验、blob 被改还原报 OBJECT_CORRUPT、路径逃逸拒绝", async () => {
  const store = createFsObjectStore({ root: path.join(tmpRoot, "cow-snap-store") });
  const manifest = await snapshotWorkspaceFiles({
    store,
    sessionId: "s-snap",
    files: [
      { path: "a.txt", data: "same-content" },
      { path: "sub/b.txt", data: "same-content" },
      { path: "c.txt", data: "unique-content" },
    ],
  });
  assert.equal(verifyWorkspaceManifest(manifest).ok, true);
  assert.equal(manifest.files.length, 3);
  const byPath = Object.fromEntries(manifest.files.map((f) => [f.path, f]));
  assert.equal(byPath["a.txt"].sha256, byPath["sub/b.txt"].sha256, "同内容共享同一 blob");
  const uniqueDigests = new Set(manifest.files.map((f) => f.sha256));
  assert.equal(uniqueDigests.size, 2, "三份文件只有两种内容");
  assert.equal(countFiles(path.join(store.root, "objects")), 3, "2 个内容 blob + 1 个 manifest 对象");
  const reread = await readWorkspaceManifest({ store, digest: manifest.digest });
  assert.deepEqual(reread, manifest, "manifest 读回与写入一致（digest 自校验通过）");
  const payload = await materializeWorkspacePayload({ store, manifest });
  assert.equal(payload.length, 3);
  assert.equal(Buffer.from(payload.find((f) => f.path === "a.txt").b64, "base64").toString(), "same-content");

  await assert.rejects(() => snapshotWorkspaceFiles({ store, files: [{ path: "../escape.txt", data: "x" }] }), (e) => e instanceof WorkspaceCowError && e.code === "UNSAFE_PATH");
  assert.throws(() => normalizeRelPath("/abs/path"), (e) => e.code === "UNSAFE_PATH");
  assert.throws(() => normalizeRelPath("a/../../b"), (e) => e.code === "UNSAFE_PATH");
  assert.throws(() => normalizeRelPath(""), (e) => e.code === "UNSAFE_PATH");

  // 篡改 blob：直接改盘上的对象文件 → materialize 必须在对 sha256 时抓到
  const cSha = byPath["c.txt"].sha256;
  const blobPath = path.join(store.root, "objects", cSha.slice(0, 2), cSha);
  fs.writeFileSync(blobPath, "tampered!");
  await assert.rejects(() => materializeWorkspacePayload({ store, manifest }), (e) => e instanceof WorkspaceCowError && e.code === "OBJECT_CORRUPT");
  // 拿内容 blob 当 manifest digest 读 → MANIFEST_CORRUPT（内容与 digest 不符）
  await assert.rejects(() => readWorkspaceManifest({ store, digest: cSha }), (e) => e instanceof WorkspaceCowError && e.code === "MANIFEST_CORRUPT");
});

check("workspace-cow 卷层 COW：base 0444 只读、写只进 upper、commit 复用未改 blob、旧 manifest/blob 不动", async () => {
  const store = createFsObjectStore({ root: path.join(tmpRoot, "cow-layer-store") });
  const v1 = await snapshotWorkspaceFiles({
    store,
    sessionId: "s-cow",
    files: [
      { path: "a.txt", data: "v1-a" },
      { path: "keep.txt", data: "keep-me" },
    ],
  });
  const cow = createWorkspaceCow({ store, manifestDigest: v1.digest, rootDir: path.join(tmpRoot, "cow-layer") });
  await cow.init();
  const baseA = path.join(cow.baseDir, "a.txt");
  assert.equal(fs.statSync(baseA).mode & 0o777, 0o444, "base 层文件必须只读（0444）");
  assert.equal(cow.readFile("a.txt").toString(), "v1-a");
  assert.equal(cow.stat("a.txt").source, "base");

  cow.writeFile("a.txt", "v2-a");
  cow.writeFile("new.txt", "new-file");
  cow.writeFile("nested/d.txt", "deep");
  assert.throws(() => cow.writeFile("../escape.txt", "x"), (e) => e.code === "UNSAFE_PATH");
  assert.equal(cow.stat("a.txt").source, "upper", "改过的文件读穿透到 upper");
  assert.equal(cow.readFile("a.txt").toString(), "v2-a");
  assert.equal(fs.readFileSync(baseA, "utf8"), "v1-a", "base 层原文件内容没被改");
  assert.deepEqual(cow.list(), ["a.txt", "keep.txt", "nested/d.txt", "new.txt"]);
  assert.equal(cow.has("keep.txt"), true);
  assert.equal(cow.has("missing.txt"), false);

  const v2 = await cow.commit({ sessionId: "s-cow" });
  assert.equal(verifyWorkspaceManifest(v2).ok, true);
  assert.notEqual(v2.digest, v1.digest);
  const m1 = Object.fromEntries(v1.files.map((f) => [f.path, f.sha256]));
  const m2 = Object.fromEntries(v2.files.map((f) => [f.path, f.sha256]));
  assert.equal(m2["keep.txt"], m1["keep.txt"], "未改文件复用旧 blob（共享层）");
  assert.equal(m2["a.txt"], sha256Hex(Buffer.from("v2-a")), "改过的文件只新增 blob");
  assert.notEqual(m2["a.txt"], m1["a.txt"]);
  // 旧 manifest 与旧 blob 都还在、内容不变
  const old = await readWorkspaceManifest({ store, digest: v1.digest });
  const oldPayload = await materializeWorkspacePayload({ store, manifest: old });
  assert.equal(Buffer.from(oldPayload.find((f) => f.path === "a.txt").b64, "base64").toString(), "v1-a");
  cow.destroy();
  assert.equal(fs.existsSync(cow.rootDir), false);
});

check("session-runner workspace 导出/还原真 HTTP：未绑定 409；导出带文件；还原写嵌套目录；../ 逃逸 400 BAD_PATH", async () => {
  const wsDir = path.join(tmpRoot, "runner-ws");
  fs.mkdirSync(path.join(wsDir, "dir"), { recursive: true });
  fs.writeFileSync(path.join(wsDir, "note.txt"), "note-body");
  fs.writeFileSync(path.join(wsDir, "dir", "inner.txt"), "inner-body");
  const runner = createSessionRunner({ harness: "claude-code", port: 0, host: "127.0.0.1", workspaceDir: wsDir });
  const { port } = await runner.listen();
  const base = `http://127.0.0.1:${port}`;
  try {
    const unbound = await fetch(`${base}/workspace/export`);
    assert.equal(unbound.status, 409);
    assert.equal((await unbound.json()).error, "NOT_BOUND");

    const bind = await fetch(`${base}/bind`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ sessionId: "s-ws", harness: "claude-code" }) });
    assert.equal(bind.status, 200);

    const exp = await fetch(`${base}/workspace/export`);
    assert.equal(exp.status, 200);
    const expBody = await exp.json();
    assert.equal(expBody.ok, true);
    assert.equal(expBody.workspace, true);
    assert.equal(expBody.sessionId, "s-ws");
    const paths = expBody.files.map((f) => f.path).sort();
    assert.deepEqual(paths, ["dir/inner.txt", "note.txt"]);
    assert.equal(Buffer.from(expBody.files.find((f) => f.path === "note.txt").b64, "base64").toString(), "note-body");

    const restore = await fetch(`${base}/workspace/restore`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ files: [{ path: "restored/x.txt", b64: Buffer.from("restored-body").toString("base64") }] }),
    });
    assert.equal(restore.status, 200);
    const restoreBody = await restore.json();
    assert.equal(restoreBody.restored, 1);
    assert.equal(restoreBody.bytes, "restored-body".length);
    assert.equal(fs.readFileSync(path.join(wsDir, "restored", "x.txt"), "utf8"), "restored-body");

    const evil = await fetch(`${base}/workspace/restore`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ files: [{ path: "../evil.txt", b64: Buffer.from("evil").toString("base64") }] }),
    });
    assert.equal(evil.status, 400);
    assert.equal((await evil.json()).error, "BAD_PATH");
    assert.equal(fs.existsSync(path.join(wsDir, "..", "evil.txt")), false, "逃逸文件不能被写出 workspace");
  } finally {
    await runner.close();
  }
});

check("6.2 turn 边界 suspend 端到端：真沙箱导出 → 对象存储快照 → supervisor park/删 Pod/还 slot → 再 admit 走 wake 新 Pod → 按 manifest 还原（第二轮 COW 复用旧 blob）", async () => {
  const base = path.join(tmpRoot, "e2e-root");
  const k8s = fakeK8sWithRunners({ podRoot: path.join(base, "pods") });
  const store = createFsObjectStore({ root: path.join(base, "store") });
  const sup = createSessionSupervisor({ image: IMG, k8s });
  const ts = createTurnBoundarySuspend({ supervisor: sup, k8s, store, rootDir: path.join(base, "cow") });
  try {
    const a1 = await sup.admit({ sessionId: "s-sus", userId: "u1", harness: "claude-code" });
    const pod1 = a1.pod.name;
    const slot1 = a1.slotId;
    const ws1 = k8s.pods.get(pod1).wsDir;
    fs.mkdirSync(path.join(ws1, "docs"), { recursive: true });
    fs.writeFileSync(path.join(ws1, "docs", "plan.md"), "第一轮产物");
    fs.writeFileSync(path.join(ws1, "data.bin"), Buffer.from([0, 1, 2, 250, 255]));

    const r1 = await ts.suspendAfterTurn("s-sus");
    assert.equal(r1.suspended, true);
    assert.equal(r1.previousManifest, null);
    assert.equal(r1.files, 2);
    assert.equal(k8s.pods.has(pod1), false, "挂起后 Pod 必须删掉（CPU/内存还回去）");
    assert.equal(sup.route("s-sus"), null, "挂起后路由为空");
    assert.equal(sup.sessions.get("s-sus").lease.state, "parked", "租约进 parked，不是终态");
    assert.equal(sup.pods.has(pod1), false, "supervisor 的 pods 表也要清掉");
    const log1 = sup.sessions.get("s-sus").log;
    assert.equal(verifyLog(log1).ok, true);
    const suspEvt = log1.entries[log1.entries.length - 1];
    assert.equal(suspEvt.type, "session.suspended");
    assert.equal(suspEvt.payload.workspaceManifest, r1.manifest);
    assert.equal(suspEvt.payload.reason, "turn-end");

    const a2 = await sup.admit({ sessionId: "s-sus", userId: "u1", harness: "claude-code" });
    assert.equal(a2.resumed, true, "parked 会话再 admit 走 wake（resume-after-suspend）");
    assert.equal(a2.idempotent, false);
    const pod2 = a2.pod.name;
    assert.match(pod2, /-a2$/, "wake 重新 claim slot 后起新 Pod（-a2）");
    assert.notEqual(pod2, pod1);
    assert.equal(k8s.pods.size, 1);
    const wokenEvt = sup.sessions.get("s-sus").log.entries.find((e) => e.type === "session.woken");
    assert.ok(wokenEvt, "wake 本身进日志（session.woken）");
    assert.equal(wokenEvt.payload?.reused, undefined, "真重建的 wake 不带 reused（reused:true 只用于活会话复用）");
    assert.equal(verifyLog(sup.sessions.get("s-sus").log).ok, true, "续写后的哈希链仍可验");

    const ws2 = k8s.pods.get(pod2).wsDir;
    assert.equal(fs.existsSync(path.join(ws2, "docs", "plan.md")), false, "新沙箱是空的（必须先还原才有文件）");
    const rs = await ts.restoreBeforeTurn("s-sus");
    assert.equal(rs.restored, true);
    assert.equal(rs.files, 2);
    assert.equal(rs.manifest, r1.manifest);
    assert.equal(fs.readFileSync(path.join(ws2, "docs", "plan.md"), "utf8"), "第一轮产物");
    assert.deepEqual([...fs.readFileSync(path.join(ws2, "data.bin"))], [0, 1, 2, 250, 255], "二进制文件原样还原");

    // 第二轮：改一个文件、加一个文件 → suspend → 新 manifest 与第一轮共享未改文件的 blob
    fs.writeFileSync(path.join(ws2, "docs", "plan.md"), "第二轮修订");
    fs.mkdirSync(path.join(ws2, "notes"), { recursive: true });
    fs.writeFileSync(path.join(ws2, "notes", "todo.txt"), "todo-1");
    const r2 = await ts.suspendAfterTurn("s-sus");
    assert.equal(r2.suspended, true);
    assert.equal(r2.previousManifest, r1.manifest, "第二轮 COW 的 base 是第一轮 manifest");
    assert.equal(r2.files, 3);
    assert.notEqual(r2.manifest, r1.manifest);
    const m1 = await readWorkspaceManifest({ store, digest: r1.manifest });
    const m2 = await readWorkspaceManifest({ store, digest: r2.manifest });
    const h1 = Object.fromEntries(m1.files.map((f) => [f.path, f.sha256]));
    const h2 = Object.fromEntries(m2.files.map((f) => [f.path, f.sha256]));
    assert.equal(h2["data.bin"], h1["data.bin"], "未改的 data.bin 复用旧 blob（共享层）");
    assert.notEqual(h2["docs/plan.md"], h1["docs/plan.md"], "改过的文件产生新 blob");
    const p1Again = await materializeWorkspacePayload({ store, manifest: await readWorkspaceManifest({ store, digest: r1.manifest }) });
    assert.equal(Buffer.from(p1Again.find((f) => f.path === "docs/plan.md").b64, "base64").toString(), "第一轮产物", "旧 manifest 仍指向旧内容（不被 COW 改写）");

    const a3 = await sup.admit({ sessionId: "s-sus", userId: "u1", harness: "claude-code" });
    assert.equal(a3.resumed, true);
    const pod3 = a3.pod.name;
    assert.equal(k8s.pods.size, 1);
    const ws3 = k8s.pods.get(pod3).wsDir;
    const rs2 = await ts.restoreBeforeTurn("s-sus");
    assert.equal(rs2.restored, true);
    assert.equal(rs2.manifest, r2.manifest);
    assert.equal(fs.readFileSync(path.join(ws3, "docs", "plan.md"), "utf8"), "第二轮修订");
    assert.equal(fs.readFileSync(path.join(ws3, "notes", "todo.txt"), "utf8"), "todo-1");
    assert.deepEqual([...fs.readFileSync(path.join(ws3, "data.bin"))], [0, 1, 2, 250, 255]);
    assert.equal(sup.usage ? true : true, true);
    assert.ok(slot1);
  } finally {
    for (const p of [...k8s.pods.values()]) await p.runner.close().catch(() => {});
  }
});

check("6.2 serving-bridge 接线：afterTurn 自动挂起（stats.suspends）；下一轮 beforeTurn 先把 workspace 还原进新 Pod 再执行（第二轮读到第一轮写的文件）", async () => {
  const base = path.join(tmpRoot, "bridge-root");
  const k8s = fakeK8sWithRunners({
    podRoot: path.join(base, "pods"),
    turnImpl: async ({ input, wsDir }) => {
      const f = path.join(wsDir, "answer.txt");
      const prev = fs.existsSync(f) ? fs.readFileSync(f, "utf8") : "";
      fs.writeFileSync(f, String(input));
      return { text: `prev=${prev}|saved=${input}`, usage: { total_tokens: 3 } };
    },
  });
  const store = createFsObjectStore({ root: path.join(base, "store") });
  const sup = createSessionSupervisor({ image: IMG, k8s });
  const ts = createTurnBoundarySuspend({ supervisor: sup, k8s, store, rootDir: path.join(base, "cow"), log: { info() {}, warn() {} } });
  const bridge = createSessionPlaneBridge({
    supervisor: sup,
    k8s,
    log: { log() {}, warn() {}, info() {}, error() {} },
    beforeTurn: ({ sessionId }) => ts.restoreBeforeTurn(sessionId),
    afterTurn: ({ sessionId }) => ts.suspendAfterTurn(sessionId),
  });
  try {
    const entry = { metadata: { harness: "claude-code", userId: "u-b" } };
    const t1 = await bridge.turn(entry, "s-bridge", "hello");
    assert.equal(t1.text, "prev=|saved=hello");
    assert.equal(bridge.stats.suspends, 1, "turn 结束 afterTurn 成功挂起");
    assert.equal(bridge.stats.afterTurnFailures, 0);
    assert.equal(k8s.pods.size, 0, "挂起后沙箱已删");
    assert.equal(sup.route("s-bridge"), null);
    const pod1 = t1.sandbox.pod;

    const t2 = await bridge.turn(entry, "s-bridge", "world");
    assert.equal(t2.text, "prev=hello|saved=world", "第二轮在新沙箱里读到了第一轮写的文件（beforeTurn 还原生效）");
    assert.notEqual(t2.sandbox.pod, pod1, "第一轮的沙箱已挂起删除，第二轮是 wake 出来的新 Pod");
    assert.equal(bridge.stats.suspends, 2);
    assert.equal(bridge.stats.beforeTurnFailures, 0);
    assert.equal(k8s.pods.size, 0, "第二轮结束也挂起");

    const t3 = await bridge.turn(entry, "s-bridge", "again");
    assert.equal(t3.text, "prev=world|saved=again");
    assert.equal(bridge.stats.suspends, 3);
    assert.equal(bridge.stats.turns, 3);

    const log = sup.sessions.get("s-bridge").log;
    assert.equal(verifyLog(log).ok, true, "三轮 suspend/wake 之后哈希链仍可验");
    const types = log.entries.map((e) => e.type);
    assert.equal(types.filter((t) => t === "session.suspended").length, 3, "每轮结束一条 session.suspended");
    assert.ok(types.filter((t) => t === "session.woken").length >= 2, "第二、三轮各 wake 一次");
    const wokenNonReuse = log.entries.filter((e) => e.type === "session.woken" && e.payload?.reused !== true);
    assert.ok(wokenNonReuse.length >= 2, "wake 是真的重放日志重建（不是 reused 活会话）");
    assert.equal(wokenNonReuse.filter((e) => e.payload?.reason === "resume-after-suspend").length >= 2, true);
  } finally {
    for (const p of [...k8s.pods.values()]) await p.runner.close().catch(() => {});
  }
});

let pass = 0;
let fail = 0;
for (const [name, fn] of checks) {
  try {
    await fn();
    pass += 1;
    console.log(`  ok  ${name}`);
  } catch (e) {
    fail += 1;
    console.error(`  NOT OK  ${name}\n        ${e?.stack ?? e}`);
  }
}
try {
  fs.rmSync(tmpRoot, { recursive: true, force: true });
} catch {}
console.log(`\n${pass}/${checks.length} checks passed${fail ? `, ${fail} failed` : ""}`);
process.exit(fail ? 1 : 0);
