// ── exec-k8s-plugin —— 集群执行形态的契约（openspec: packs-exec-k8s-adapter）──
//
// 这份测试要证明的不是「插件写了一个 registerAdapter」，而是**三份契约真的接上
// 了**，且每一份都用真东西验：
//
//   · 宿主契约（真盘 + 真动态 import）：`packs/exec-k8s` 这个目录被 install() 装
//     进去，适配器名进 facet-kernel 的 harness registry，`create()` 产出的对象过
//     assertAdapter；
//   · turn 协议：一轮 turn 只建**一个** Job，stdout 变 assistant text，非零退出
//     码原样透传；单参（work.js）与三参（session.js）两种调用形状都接得住；
//   · kube 客户端契约（三方法）：用假客户端，**不连集群**。真集群轮是部署侧的
//     环境门（tasks 2.1），本仓 CI 不该、也不能去碰一个真 API server。
//
// 为什么假客户端在这里是诚实的：适配器与集群之间只有三个方法那么宽的缝，缝的
// 两边各自有判据——缝的这边（spec 形状、名字合法性、退出码映射）由本文件钉住；
// 缝的那边（真 Job 建起来、日志回收）由 2.1 的真集群轮钉住。把假客户端换成真
// 客户端不该改变本文件的任何断言，这正是这层缝值得存在的理由。

import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { createPluginHost } from "../../facet/plugin-host.js";
import { ADAPTER_CAPABILITIES, assertAdapter, createHarnessRegistry } from "../../packages/facet-kernel/src/harness.js";
import { execKindsOf, validateFacetPlugin } from "../../lib/plugin-contribution-spec.js";
import { validatePackManifest } from "../../lib/pack-manifest.js";
import {
  ADAPTER_CODES,
  ADAPTER_NAME,
  DEFAULT_TURN_TIMEOUT_MS,
  EXEC_KIND,
  JOB_NAME_MAX,
  KUBE_CLIENT_METHODS,
  PLUGIN_ID,
  TTL_SECONDS_AFTER_FINISHED,
  TURN_ENV_SESSION,
  TURN_ENV_TEXT,
  assertKubeClient,
  buildJobSpec,
  createK8sAdapter,
  normalizeJobResult,
  normalizeJobTemplate,
  normalizeTurnArgs,
  sanitizeJobName,
} from "./facet-plugin/index.mjs";

const REPO = fileURLToPath(new URL("../..", import.meta.url));
const PACK_DIR = path.join(REPO, "packs", "exec-k8s");
const PACK_MANIFEST = JSON.parse(fs.readFileSync(path.join(PACK_DIR, "manifest.json"), "utf8"));

const operator = () => "tide-test";
const INLINE_TEMPLATE = { image: "ghcr.io/finddata/facet-turn:0.1.0" };

// 一次运行一个父目录，退出时整棵删掉（与 facet-plugin-host 的夹具同款纪律）。
const tmpParent = fs.mkdtempSync(path.join(os.tmpdir(), "exec-k8s-plugin-run-"));
process.on("exit", () => {
  try {
    fs.rmSync(tmpParent, { recursive: true, force: true });
  } catch {
    /* 退出路径上不再抛 */
  }
});
const tmpRoot = () => fs.mkdtempSync(path.join(tmpParent, "host-"));

const until = async (predicate, timeoutMs = 2000) => {
  const deadline = Date.now() + timeoutMs;
  while (!predicate()) {
    if (Date.now() > deadline) throw new Error("condition not met in time");
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
};

/**
 * 假 kube 客户端：只做三件事——记下 spec、给一个结局、记下删了谁。
 * `waitFor` 可以是函数，用来暂停在飞的 turn（测 stop 删的是那一个）。
 */
function makeFakeClient({ waitFor } = {}) {
  const calls = { createJob: [], waitFor: [], deleteJob: [] };
  const client = {
    calls,
    async createJob(spec) {
      calls.createJob.push(spec);
      return { name: spec.metadata.name };
    },
    async waitFor(spec, timeoutMs) {
      calls.waitFor.push({ spec, timeoutMs });
      if (typeof waitFor === "function") return waitFor(spec, timeoutMs);
      return { status: "succeeded", stdout: "", stderr: "", exitCode: 0 };
    },
    async deleteJob(name) {
      calls.deleteJob.push(name);
      return { deleted: true };
    },
  };
  return client;
}

/** 造一个临时插件包，用来钉住宿主侧的拒注册行为。 */
function writePack(parent, { id, declaration, entrySource }) {
  const dir = fs.mkdtempSync(path.join(parent, "pack-"));
  fs.writeFileSync(
    path.join(dir, "manifest.json"),
    `${JSON.stringify({ name: id, version: "0.0.1", facetPlugin: declaration }, null, 2)}\n`,
    "utf8",
  );
  fs.mkdirSync(path.join(dir, "facet-plugin"), { recursive: true });
  fs.writeFileSync(path.join(dir, "facet-plugin", "index.mjs"), entrySource, "utf8");
  return dir;
}

/** 最小合法适配器（只用来证明「名字对不对」与「谁没注册」，不跑 turn）。 */
const STUB_FACTORY = "{ start(){}, turn(){}, stop(){}, pid(){ return null; }, capabilities(){ return {}; } }";

// ── 1.1 声明：磁盘上那一份必须过两层判据 ────────────────────────────────────

test("1.1 manifest：exec-only 声明（有 exec、无 routes），两层判据都绿", () => {
  assert.deepEqual(validatePackManifest(PACK_MANIFEST), []);
  assert.deepEqual(validateFacetPlugin(PACK_MANIFEST.facetPlugin), []);
  assert.deepEqual(execKindsOf(PACK_MANIFEST.facetPlugin), [EXEC_KIND]);
  assert.equal(EXEC_KIND, "k8s", "闭集 FACET_EXEC_KINDS 里的集群值");
  assert.equal(PACK_MANIFEST.facetPlugin.provides.routes, undefined, "exec 插件不挂 HTTP 面");
  assert.deepEqual(PACK_MANIFEST.facetPlugin.contributes, ["service"]);
});

// ── 1.2 宿主接线：真 pack 装得进、适配器名字进 registry、create() 过 assertAdapter ──

test("1.2 registerAdapter：真 pack 装进宿主，harness 收下 k8s，create() 过 assertAdapter", async () => {
  const root = tmpRoot();
  const harness = createHarnessRegistry({});
  const host = createPluginHost({ root, coreVersion: "0.6.1", operator, harness });

  host.install({ source: PACK_DIR });
  await host.sync({ force: true });

  assert.deepEqual(host.harnessNames(), [ADAPTER_NAME], "适配器名进的是 facet-kernel 的 harness registry");
  assert.equal(host.list().find((plugin) => plugin.id === "exec-k8s").active, true);

  const adapter = harness.create(ADAPTER_NAME, {});
  // registry.create() 内部已经调过 assertAdapter；这里再显式调一次，让判据在测试
  // 里可读（不是「碰巧没抛」）。
  assert.doesNotThrow(() => assertAdapter(adapter, { name: ADAPTER_NAME }));
  for (const method of ["start", "turn", "stop", "pid", "capabilities"]) {
    assert.equal(typeof adapter[method], "function", `assertAdapter 要求的五方法之一：${method}`);
  }
  assert.equal(adapter.pid(), null, "还没跑过任何一轮：没有运行时可指");
});

test("1.2 缺 client：start() 带原因拒绝；工厂本身不碰集群（构造期零 IO）", async () => {
  const adapter = createK8sAdapter({ template: INLINE_TEMPLATE });
  // 构造发生在 session.js 读静态能力表时——那一刻不能要求集群可达。
  assert.doesNotThrow(() => assertAdapter(adapter));
  await assert.rejects(
    () => adapter.start(),
    (err) => {
      assert.equal(err.code, ADAPTER_CODES.NO_CLIENT);
      assert.match(err.message, /kube client/);
      assert.match(err.message, /createJob, waitFor, deleteJob/);
      return true;
    },
  );

  // 残缺的客户端与「没有客户端」分开报：一个查装配时机，一个查装配内容。
  assert.throws(
    () => assertKubeClient({ createJob() {} }),
    (err) => {
      assert.equal(err.code, ADAPTER_CODES.BAD_CLIENT);
      assert.match(err.message, /missing waitFor, deleteJob/);
      return true;
    },
  );
});

test("1.2 start 只记录模板，一个资源也不建", async () => {
  const client = makeFakeClient();
  const adapter = createK8sAdapter({ client, template: INLINE_TEMPLATE });
  const started = await adapter.start();

  assert.deepEqual(client.calls.createJob, [], "start 的语义是「记录并能建」，不是「建」");
  assert.deepEqual(client.calls.waitFor, []);
  assert.equal(started.created, false);
  assert.equal(started.mode, "kubernetes-job");
  assert.equal(started.source, "inline");
  assert.equal(adapter.pid(), null);

  // ConfigMap 源：同一份模板形状，来源不同。
  const cmClient = makeFakeClient();
  const cmAdapter = createK8sAdapter({ client: cmClient, template: { ...INLINE_TEMPLATE, configMap: { name: "facet-turn-script", key: "turn.sh" } } });
  const cmStarted = await cmAdapter.start();
  assert.equal(cmStarted.source, "configMap");
  assert.deepEqual(cmClient.calls.createJob, []);

  // 模板坏了在 start 就报，不是等第一轮跑到一半才发现没有镜像。
  await assert.rejects(
    () => createK8sAdapter({ client: makeFakeClient(), template: {} }).start(),
    (err) => err.code === ADAPTER_CODES.BAD_TEMPLATE && /container image/.test(err.message),
  );
});

test("1.2 一轮 turn = 一个 Job：spec 形状、stdout 回传、失败退出码原样透传", async () => {
  const client = makeFakeClient({ waitFor: () => ({ status: "failed", stdout: "partial answer", stderr: "command exited 7", exitCode: 7 }) });
  const adapter = createK8sAdapter({ client, template: INLINE_TEMPLATE });
  await adapter.start();

  const result = await adapter.turn("session-1", "explain the diff");

  assert.equal(client.calls.createJob.length, 1, "一轮 turn 只建一个 Job");
  const [spec] = client.calls.createJob;
  assert.equal(spec.apiVersion, "batch/v1");
  assert.equal(spec.kind, "Job");
  assert.equal(spec.metadata.namespace, "default");
  assert.equal(spec.metadata.labels["facet.exec.kind"], "k8s");
  assert.equal(spec.metadata.labels["facet.exec.adapter"], ADAPTER_NAME);
  assert.equal(spec.metadata.labels["facet.exec.plugin"], PLUGIN_ID, "插件 id 与适配器名是两个身份，标签里都要能筛");
  assert.equal(spec.metadata.labels["app.kubernetes.io/managed-by"], "facet-plugin-host");
  assert.equal(spec.spec.backoffLimit, 0, "一轮只跑一次：重试是编排层的判断");
  assert.equal(spec.spec.ttlSecondsAfterFinished, TTL_SECONDS_AFTER_FINISHED);
  assert.equal(spec.spec.activeDeadlineSeconds, Math.ceil(DEFAULT_TURN_TIMEOUT_MS / 1000));
  assert.equal(spec.spec.template.spec.restartPolicy, "Never");

  const container = spec.spec.template.spec.containers[0];
  assert.equal(container.image, INLINE_TEMPLATE.image);
  const env = Object.fromEntries(container.env.map((entry) => [entry.name, entry.value]));
  assert.equal(env[TURN_ENV_TEXT], "explain the diff", "turn 正文进 Job");
  assert.equal(env[TURN_ENV_SESSION], "session-1");

  // waitFor 收到的是同一份 spec 与同一份超时——不是另建一个 spec 再等。
  assert.equal(client.calls.waitFor.length, 1);
  assert.equal(client.calls.waitFor[0].spec, spec);
  assert.equal(client.calls.waitFor[0].timeoutMs, DEFAULT_TURN_TIMEOUT_MS);

  assert.equal(result.text, "partial answer", "stdout 是 assistant text");
  assert.equal(result.stderr, "command exited 7");
  assert.equal(result.exitCode, 7, "退出码透传，不改写成 0/1");
  assert.equal(result.stopReason, "error");
  assert.equal(result.jobName, spec.metadata.name);
  assert.equal(adapter.pid(), spec.metadata.name, "结算之后、stop 之前，Job 名仍是对运行时的指认");
});

test("1.2 成功轮：stopReason complete；超时轮：stopReason timeout（不伪装成成功）", async () => {
  const okClient = makeFakeClient({ waitFor: () => ({ status: "succeeded", stdout: "done", exitCode: 0 }) });
  const okAdapter = createK8sAdapter({ client: okClient, template: INLINE_TEMPLATE });
  await okAdapter.start();
  const ok = await okAdapter.turn("s", "go");
  assert.equal(ok.stopReason, "complete");
  assert.equal(ok.text, "done");
  assert.equal(ok.exitCode, 0);

  const slowClient = makeFakeClient({ waitFor: () => ({ status: "timeout", stdout: "", stderr: "" }) });
  const slowAdapter = createK8sAdapter({ client: slowClient, template: INLINE_TEMPLATE });
  await slowAdapter.start();
  const slow = await slowAdapter.turn("s", "go");
  assert.equal(slow.stopReason, "timeout");
  assert.equal(slow.exitCode, 1, "没有退出码的超时按非零算");
});

test("1.2 两种调用形状都接得住：session.js 的 (sessionId, text) 与 work.js 的 (text)", async () => {
  // 纯函数先钉住归一规则，再让适配器真跑一遍单参形状。
  assert.deepEqual(normalizeTurnArgs("hi"), { sessionId: "main", text: "hi", options: {} });
  assert.deepEqual(normalizeTurnArgs("s1", "hi", { timeoutMs: 1 }), { sessionId: "s1", text: "hi", options: { timeoutMs: 1 } });
  assert.equal(normalizeTurnArgs("", "hi").sessionId, "main", "空 sessionId 落到默认上下文");
  assert.throws(
    () => normalizeTurnArgs(42, undefined, {}),
    (err) => err.code === ADAPTER_CODES.BAD_TURN_ARGS && /takes \(sessionId, text, options\?\) or \(text\)/.test(err.message),
  );

  const client = makeFakeClient();
  const adapter = createK8sAdapter({ client, template: INLINE_TEMPLATE });
  await adapter.start();
  const result = await adapter.turn("a bare prompt");
  const env = Object.fromEntries(client.calls.createJob[0].spec.template.spec.containers[0].env.map((entry) => [entry.name, entry.value]));
  assert.equal(env[TURN_ENV_TEXT], "a bare prompt");
  assert.equal(env[TURN_ENV_SESSION], "main");
  assert.equal(result.stopReason, "complete");
});

test("1.2 stop 删掉这个 Job；重复 stop 不再删；stop 后 pid 为 null", async () => {
  const client = makeFakeClient();
  const adapter = createK8sAdapter({ client, template: INLINE_TEMPLATE });
  await adapter.start();
  await adapter.turn("s", "one");
  const jobName = client.calls.createJob[0].metadata.name;

  await adapter.stop();
  assert.deepEqual(client.calls.deleteJob, [jobName]);
  assert.equal(adapter.pid(), null, "stop 之后不再指认任何运行时");

  await adapter.stop();
  assert.equal(client.calls.deleteJob.length, 1, "幂等：kernel 会连调两次 stop()");

  // stop 之后还能重新 start（fresh runtime），名字序列接着往后走。
  await adapter.start();
  await adapter.turn("s", "two");
  assert.equal(client.calls.createJob.length, 2);
  assert.notEqual(client.calls.createJob[1].metadata.name, jobName, "Job 名必须唯一，否则第二次 create 会被集群拒");
});

test("1.2 Job 名跨实例唯一：两个宿主用同一个 sessionId 也不撞名", async () => {
  // 真集群里撞名的结果是 create 被 AlreadyExists 拒——只靠 seq（实例内计数）
  // 挡不住。每个实例带一个 run id：显式的（部署侧 pod 名）或随机的。
  const clientA = makeFakeClient();
  const clientB = makeFakeClient();
  const a = createK8sAdapter({ client: clientA, template: INLINE_TEMPLATE, runId: "host-a" });
  const b = createK8sAdapter({ client: clientB, template: INLINE_TEMPLATE, runId: "host-b" });
  await a.start();
  await b.start();
  await a.turn("main", "same prompt");
  await b.turn("main", "same prompt");
  const nameA = clientA.calls.createJob[0].metadata.name;
  const nameB = clientB.calls.createJob[0].metadata.name;
  assert.notEqual(nameA, nameB, "同一个 sessionId + 同一个 seq，名字必须仍不同");
  assert.match(nameA, /^facet-turn-host-a-main-1$/);

  // 不传 runId 时也不能撞：默认是每个实例自己的随机短标识。
  const c1 = makeFakeClient();
  const c2 = makeFakeClient();
  const r1 = createK8sAdapter({ client: c1, template: INLINE_TEMPLATE });
  const r2 = createK8sAdapter({ client: c2, template: INLINE_TEMPLATE });
  await r1.start();
  await r2.start();
  await r1.turn("main", "x");
  await r2.turn("main", "x");
  assert.notEqual(c1.calls.createJob[0].metadata.name, c2.calls.createJob[0].metadata.name);
});

test("1.2 在飞的 turn 被 stop：删的是那一个 Job，turn 仍按客户端给的结局收尾", async () => {
  let release = () => {};
  const client = makeFakeClient({
    waitFor: () => new Promise((resolve) => {
      release = () => resolve({ status: "succeeded", stdout: "late", exitCode: 0 });
    }),
  });
  const adapter = createK8sAdapter({ client, template: INLINE_TEMPLATE });
  await adapter.start();

  const pending = adapter.turn("s", "hi");
  await until(() => client.calls.createJob.length === 1);
  const jobName = client.calls.createJob[0].metadata.name;
  assert.equal(adapter.pid(), jobName, "在飞时 pid 指认的就是那个 Job");

  await adapter.stop();
  assert.deepEqual(client.calls.deleteJob, [jobName], "stop 删的是在飞的那一个");

  release();
  const settled = await pending;
  assert.equal(settled.text, "late");
  assert.equal(settled.jobName, jobName);
});

// ── 1.3 能力词表与宿主侧拒注册 ──────────────────────────────────────────────

test("1.3 capabilities 只含词表内的键：空表不声称任何能力", async () => {
  const adapter = createK8sAdapter({ client: makeFakeClient(), template: INLINE_TEMPLATE });
  const caps = adapter.capabilities();
  assert.doesNotThrow(() => assertAdapter(adapter), "assertAdapter 对未知能力键会抛——这里必须过");
  for (const key of Object.keys(caps)) {
    assert.ok(ADAPTER_CAPABILITIES.includes(key), `capability '${key}' 不在 kernel 词表里（${ADAPTER_CAPABILITIES.join(", ")}）`);
  }
  // Job 是异步的，但 "background" 不是能力键；proposal 的 { background: true }
  // 会让 assertAdapter 在 create() 时抛。词表优先，空表是诚实的答案。
  assert.deepEqual(caps, {});
  assert.equal(ADAPTER_CAPABILITIES.includes("background"), false);
});

test("1.3 未声明 kind 拒注册：声明 local 却注册 k8s → 激活失败并指名", async () => {
  const root = tmpRoot();
  const harness = createHarnessRegistry({});
  const host = createPluginHost({ root, coreVersion: "0.6.1", operator, harness });
  host.install({
    source: writePack(root, {
      id: "exec-k8s-mismatch",
      declaration: { id: "exec-k8s-mismatch", provides: { exec: ["local"] }, contributes: ["service"] },
      entrySource: `export const plugin = { id: "exec-k8s-mismatch", routes: [], registerAdapter({ register }) { register("k8s", () => (${STUB_FACTORY})); } };\n`,
    }),
  });
  await host.sync({ force: true });

  const listed = host.list().find((plugin) => plugin.id === "exec-k8s-mismatch");
  assert.equal(listed.active, false);
  assert.match(listed.error, /adapter 'k8s' is not declared in provides\.exec \(local\)/);
  assert.deepEqual(host.harnessNames(), [], "半注册被摘掉：不能留下一个可用的工厂");
});

test("1.3 声明了 kind 却没注册适配器 → 激活失败并指名（声明即义务）", async () => {
  const root = tmpRoot();
  const harness = createHarnessRegistry({});
  const host = createPluginHost({ root, coreVersion: "0.6.1", operator, harness });
  host.install({
    source: writePack(root, {
      id: "exec-k8s-lazy",
      declaration: { id: "exec-k8s-lazy", provides: { exec: ["k8s"] }, contributes: ["service"] },
      entrySource: 'export const plugin = { id: "exec-k8s-lazy", routes: [] };\n',
    }),
  });
  await host.sync({ force: true });

  const listed = host.list().find((plugin) => plugin.id === "exec-k8s-lazy");
  assert.equal(listed.active, false);
  assert.match(listed.error, /no registerAdapter/);
  assert.deepEqual(host.harnessNames(), []);
});

// ── 纯逻辑：(名字 / 模板 / 结局) 各自有判据 ──────────────────────────────────

test("job 名是 DNS-1123 label：小写、折叠、去首尾、截断，且永远非空", () => {
  const dnsLabel = /^[a-z0-9]([-a-z0-9]*[a-z0-9])?$/;
  const cases = [
    "facet-turn-My/Session 42",
    "--Already-Dashed--",
    "ümlaut-会话",
    "",
    `${"x".repeat(120)}`,
  ];
  for (const raw of cases) {
    const name = sanitizeJobName(raw);
    assert.match(name, dnsLabel, `'${raw}' → '${name}' 不是合法 label`);
    assert.ok(name.length <= JOB_NAME_MAX, `'${name}' 超过 ${JOB_NAME_MAX}`);
  }
  assert.equal(sanitizeJobName("facet-turn-My/Session 42"), "facet-turn-my-session-42");
  assert.equal(sanitizeJobName("--Already-Dashed--"), "already-dashed");
  assert.equal(sanitizeJobName(""), "facet-turn", "空输入落到前缀，不是空字符串");
  assert.equal(sanitizeJobName(`${"x".repeat(120)}`).length, JOB_NAME_MAX);

  // 超长截断后不能以 '-' 结尾（那正是 63 字符边界最容易漏的一种坏名字）。
  const cut = sanitizeJobName(`a${"-".repeat(1)}${"b".repeat(80)}`);
  assert.equal(cut.endsWith("-"), false);
});

test("模板：保留 env 被拒（正文与会话 id 由适配器写），configMap 挂载进 pod", () => {
  assert.throws(
    () => normalizeJobTemplate({ ...INLINE_TEMPLATE, env: [{ name: TURN_ENV_TEXT, value: "hijack" }] }),
    (err) => err.code === ADAPTER_CODES.BAD_TEMPLATE && /reserved/.test(err.message),
  );
  assert.throws(
    () => normalizeJobTemplate({ ...INLINE_TEMPLATE, env: [{ name: "OK", value: 42 }] }),
    (err) => err.code === ADAPTER_CODES.BAD_TEMPLATE && /env\[0\]/.test(err.message),
  );

  const template = normalizeJobTemplate({
    ...INLINE_TEMPLATE,
    command: ["/bin/sh", "-c"],
    args: ["cat $FACET_TURN_TEXT"],
    serviceAccountName: "facet-runner",
    configMap: { name: "facet-turn-script", key: "turn.sh" },
  });
  assert.equal(template.source, "configMap");
  const spec = buildJobSpec({ name: "facet-turn-s", sessionId: "s", text: "hi", template, timeoutMs: 1000, namespace: "tide" });
  const pod = spec.spec.template.spec;
  assert.equal(spec.metadata.namespace, "tide");
  assert.equal(pod.serviceAccountName, "facet-runner");
  assert.deepEqual(pod.containers[0].command, ["/bin/sh", "-c"]);
  assert.deepEqual(pod.containers[0].args, ["cat $FACET_TURN_TEXT"]);
  assert.deepEqual(pod.containers[0].volumeMounts, [{ name: "turn-config", mountPath: "/facet/turn", readOnly: true }]);
  assert.deepEqual(pod.volumes, [{ name: "turn-config", configMap: { name: "facet-turn-script", items: [{ key: "turn.sh", path: "turn.sh" }] } }]);
  assert.equal(spec.spec.activeDeadlineSeconds, 1);
  assert.equal(KUBE_CLIENT_METHODS.join(","), "createJob,waitFor,deleteJob");
});

test("结局映射：未知 status 直接拒，不猜成功", () => {
  assert.throws(
    () => normalizeJobResult({ status: "weird" }),
    (err) => err.code === ADAPTER_CODES.BAD_RESULT && /unknown status 'weird'/.test(err.message),
  );
  assert.throws(() => normalizeJobResult(null), (err) => err.code === ADAPTER_CODES.BAD_RESULT);
  assert.equal(normalizeJobResult({ status: "succeeded" }).exitCode, 0);
  assert.equal(normalizeJobResult({ status: "succeeded" }).stopReason, "complete");
  assert.equal(normalizeJobResult({ status: "failed" }).exitCode, 1);
  assert.equal(normalizeJobResult({ status: "failed", exitCode: 137 }).exitCode, 137);
});
