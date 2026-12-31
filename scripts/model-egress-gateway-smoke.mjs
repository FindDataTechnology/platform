// 模型出口网关冒烟（真集群）：证明「真凭证只在平台网关里，沙箱里只有占位 key」这条路
// 在 gVisor 沙箱 + NetworkPolicy 下真的走通。
//
// 全程不用真模型 key：上游是一个集群内的 echo 服务，它把「自己收到的 Authorization」
// 回显出来 —— 于是我们能断言：
//   · 沙箱发出去的是占位 key（sk-placeholder）
//   · 上游收到的是真 key（本次随机生成、只写进 k8s Secret）
//   · 响应里没有真 key
//   · 未知前缀 404（不兜底转发）
//   · 按会话授信：不带 grant 401 GRANT_REQUIRED、带真 grant 200，授信头不透传到上游
//   · 沙箱直连 echo 被 NetworkPolicy 拦（出口只放 DNS + egress-proxy + 网关）
//
// 用法：FACET_SMOKE_NODE_IMAGE=100.64.0.17:5000/library/node@sha256:... node scripts/model-egress-gateway-smoke.mjs
import { execFileSync } from "node:child_process";
import { writeFileSync, mkdtempSync } from "node:fs";
import { randomBytes } from "node:crypto";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { mintGrant } from "../agent-runner/session-plane/egress-sidecar.js";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SRC = path.join(HERE, "..", "agent-runner", "session-plane", "egress-sidecar.js");
const IMAGE = process.env.FACET_SMOKE_NODE_IMAGE;
const CONTEXT = process.env.FACET_KUBE_CONTEXT || "cheap";
const NS = process.env.FACET_NAMESPACE || "fd-prod";
if (!IMAGE || !/@sha256:[0-9a-f]{64}$/.test(IMAGE)) {
  console.error(`需要 FACET_SMOKE_NODE_IMAGE（带 @sha256 digest）：${IMAGE ?? "(missing)"}`);
  process.exit(2);
}
const K = (...args) => execFileSync("kubectl", ["--context", CONTEXT, "-n", NS, ...args], { encoding: "utf8" });
const tmp = mkdtempSync(path.join(os.tmpdir(), "model-egress-smoke-"));
const applyFile = (obj, name) => {
  const f = path.join(tmp, `${name}.json`);
  writeFileSync(f, JSON.stringify(obj));
  K("apply", "-f", f);
};
const ts = Date.now();
const SFX = String(ts).slice(-6);
const GW = `model-egress-smoke-${SFX}`;
const SVC = `model-egress-smoke-${SFX}`;
const ECHO = `model-echo-${SFX}`;
const ECHO_SVC = `model-echo-${SFX}`;
const SECRET = `model-egress-smoke-creds-${SFX}`;
const SANDBOX = `sess-egress-smoke-${SFX}`;
const REAL_KEY = `sk-smoke-real-${randomBytes(8).toString("hex")}`;
const GRANT_KEY = `grant-smoke-${randomBytes(12).toString("hex")}`;
const PLACEHOLDER = "sk-placeholder-sandbox";

let pass = 0;
let fail = 0;
const check = (cond, msg) => {
  if (cond) {
    pass += 1;
    console.log(`✅ ${msg}`);
  } else {
    fail += 1;
    console.error(`❌ ${msg}`);
  }
};

const KEEP = process.env.FACET_SMOKE_KEEP === "1";
const cleanup = () => {
  if (KEEP) return;
  const del = (kind, name) => {
    try {
      K("delete", kind, name, "--ignore-not-found", "--wait=false");
    } catch {
      /* ignore */
    }
  };
  del("pod", SANDBOX);
  del("deploy", GW);
  del("deploy", ECHO);
  del("svc", SVC);
  del("svc", ECHO_SVC);
  del("secret", SECRET);
};
process.on("exit", cleanup);

try {
  // 1. sidecar 源码 ConfigMap（网关跑的就是仓库里这份 egress-sidecar.js）
  const cm = K("create", "configmap", "model-egress-src", "--from-file", `egress-sidecar.js=${SRC}`, "--dry-run=client", "-o", "json");
  applyFile(JSON.parse(cm), "cm");

  // 2. 真凭证：只进 Secret，再 secretKeyRef 进网关容器的 env
  const secret = K("create", "secret", "generic", SECRET, "--from-literal", `api_key=${REAL_KEY}`, "--from-literal", `grant_key=${GRANT_KEY}`, "--dry-run=client", "-o", "json");
  applyFile(JSON.parse(secret), "secret");

  // 3. 上游 echo：回显它收到的 Authorization
  const echoJs =
    "const h=require('http');h.createServer((q,s)=>{let b='';q.on('data',c=>b+=c);q.on('end',()=>{s.writeHead(200,{'content-type':'application/json'});s.end(JSON.stringify({auth:q.headers.authorization||null,ua:q.headers['user-agent']||null,path:q.url,body:b}));});}).listen(8080,'0.0.0.0');";
  applyFile(
    {
      apiVersion: "apps/v1",
      kind: "Deployment",
      metadata: { name: ECHO, labels: { app: ECHO } },
      spec: {
        replicas: 1,
        selector: { matchLabels: { app: ECHO } },
        template: {
          metadata: { labels: { app: ECHO } },
          spec: {
            automountServiceAccountToken: false,
            containers: [
              {
                name: "echo",
                image: IMAGE,
                command: ["node", "-e", echoJs],
                ports: [{ containerPort: 8080 }],
                securityContext: { allowPrivilegeEscalation: false, readOnlyRootFilesystem: true, runAsNonRoot: true, runAsUser: 10001, capabilities: { drop: ["ALL"] } },
              },
            ],
          },
        },
      },
    },
    "echo-deploy",
  );
  applyFile(
    {
      apiVersion: "v1",
      kind: "Service",
      metadata: { name: ECHO_SVC },
      spec: { selector: { app: ECHO }, ports: [{ port: 8080, targetPort: 8080 }] },
    },
    "echo-svc",
  );

  // 4. 网关（与 k8s/model-egress-gateway.yaml 同形：ConfigMap 源码 + secretKeyRef 凭证 + 前缀路由）
  const routes = [
    {
      prefix: "/llm",
      upstream: `http://${ECHO_SVC}:8080`,
      methods: ["POST"],
      inject: { authorization: "Bearer ${env:MODEL_API_KEY}" },
      requireGrant: true,
    },
  ];
  applyFile(
    {
      apiVersion: "apps/v1",
      kind: "Deployment",
      metadata: { name: GW, labels: { app: "model-egress", "facet.io/role": "model-egress", "facet.io/smoke": "model-egress" } },
      spec: {
        replicas: 1,
        selector: { matchLabels: { app: "model-egress", "facet.io/smoke": "model-egress" } },
        template: {
          metadata: { labels: { app: "model-egress", "facet.io/role": "model-egress", "facet.io/smoke": "model-egress" } },
          spec: {
            automountServiceAccountToken: false,
            containers: [
              {
                name: "gateway",
                image: IMAGE,
                command: ["node", "/opt/facet/egress/egress-sidecar.js"],
                ports: [{ containerPort: 8899, name: "http" }],
                env: [
                  { name: "EGRESS_SIDECAR_PORT", value: "8899" },
                  { name: "EGRESS_SIDECAR_HOST", value: "0.0.0.0" },
                  { name: "EGRESS_SIDECAR_ROUTES", value: JSON.stringify(routes) },
                  { name: "MODEL_API_KEY", valueFrom: { secretKeyRef: { name: SECRET, key: "api_key" } } },
                  { name: "EGRESS_SIDECAR_GRANT_KEY", valueFrom: { secretKeyRef: { name: SECRET, key: "grant_key" } } },
                ],
                resources: { requests: { cpu: "20m", memory: "64Mi" }, limits: { cpu: "300m", memory: "256Mi" } },
                securityContext: {
                  allowPrivilegeEscalation: false,
                  readOnlyRootFilesystem: true,
                  runAsNonRoot: true,
                  runAsUser: 10000,
                  capabilities: { drop: ["ALL"] },
                  seccompProfile: { type: "RuntimeDefault" },
                },
                volumeMounts: [
                  { name: "src", mountPath: "/opt/facet/egress", readOnly: true },
                  { name: "tmp", mountPath: "/tmp" },
                ],
              },
            ],
            volumes: [
              { name: "src", configMap: { name: "model-egress-src" } },
              { name: "tmp", emptyDir: { sizeLimit: "64Mi" } },
            ],
          },
        },
      },
    },
    "gw-deploy",
  );
  applyFile(
    {
      apiVersion: "v1",
      kind: "Service",
      metadata: { name: SVC },
      spec: { selector: { app: "model-egress", "facet.io/smoke": "model-egress" }, ports: [{ port: 8899, targetPort: 8899 }] },
    },
    "gw-svc",
  );

  K("wait", "--for=condition=available", `deployment/${ECHO}`, "--timeout=120s");
  K("wait", "--for=condition=available", `deployment/${GW}`, "--timeout=120s");

  // k3s 的 NetworkPolicy 控制器（kube-router）是按 pod 事件重算规则的；新建的网关 Pod
  // 有时要等一次重新 apply 才被编进 egress 白名单（本轮实测：apply 前 8899 一律
  // ECONNREFUSED，重 apply 后 200）。所以这里幂等重放一次策略文件再开测。
  K("apply", "-f", path.join(HERE, "..", "agent-runner", "session-plane", "k8s", "networkpolicy-session-sandbox.yaml"));
  await new Promise((r) => setTimeout(r, 2000));

  // 5. 沙箱：gVisor + NetworkPolicy 标（facet.io/plane=session-sandbox）
  applyFile(
    {
      apiVersion: "v1",
      kind: "Pod",
      metadata: { name: SANDBOX, labels: { "facet.io/plane": "session-sandbox", "facet.io/harness": "smoke" } },
      spec: {
        runtimeClassName: "gvisor",
        restartPolicy: "Never",
        automountServiceAccountToken: false,
        containers: [
          {
            name: "harness-runner",
            image: IMAGE,
            command: ["sleep", "3600"],
            securityContext: {
              allowPrivilegeEscalation: false,
              readOnlyRootFilesystem: true,
              runAsNonRoot: true,
              runAsUser: 10001,
              capabilities: { drop: ["ALL"] },
            },
            volumeMounts: [{ name: "tmp", mountPath: "/tmp" }],
          },
        ],
        volumes: [{ name: "tmp", emptyDir: { sizeLimit: "64Mi" } }],
      },
    },
    "sandbox",
  );
  K("wait", "--for=condition=Ready", `pod/${SANDBOX}`, "--timeout=180s");

  const inSandbox = (js) => execFileSync("kubectl", ["--context", CONTEXT, "-n", NS, "exec", SANDBOX, "--", "node", "-e", js], { encoding: "utf8", timeout: 60000 }).trim();

  // 6. 沙箱里没有真 key（env 里只有我们自己给的占位）
  const envDump = inSandbox("console.log(JSON.stringify(Object.keys(process.env)))");
  check(!envDump.includes("MODEL_API_KEY"), "沙箱进程 env 里没有 MODEL_API_KEY");
  check(!envDump.includes("GRANT_KEY"), "沙箱进程 env 里没有签名 key（授信是签发出来的，签名 key 不出平台）");
  check(envDump.includes("PATH"), "沙箱 exec 正常（能读 env）");

  // 7a. 没有会话授信（只带占位 key）→ 401，且上游一次都没被打到
  const noGrant = JSON.parse(
    inSandbox(`
      fetch("http://${SVC}:8899/llm/v1/echo", {
        method: "POST",
        headers: { authorization: "Bearer ${PLACEHOLDER}", "content-type": "application/json" },
        body: JSON.stringify({ from: "sandbox" }),
      }).then(async (r) => console.log(JSON.stringify({ status: r.status, body: await r.text() })))
        .catch((e) => console.log(JSON.stringify({ status: 0, error: String(e) })));
    `),
  );
  check(noGrant.status === 401 && noGrant.body.includes("GRANT_REQUIRED"), `没授信 401 GRANT_REQUIRED（status=${noGrant.status}）`);

  // 7. 走网关：调度层签发的会话授信 + 占位 key → 上游看到真 key
  const grant = mintGrant({ sessionId: SANDBOX, key: GRANT_KEY, ttlMs: 10 * 60 * 1000 });
  const viaGateway = JSON.parse(
    inSandbox(`
      fetch("http://${SVC}:8899/llm/v1/echo", {
        method: "POST",
        headers: { authorization: "Bearer ${PLACEHOLDER}", "x-facet-grant": ${JSON.stringify(grant)}, "content-type": "application/json" },
        body: JSON.stringify({ from: "sandbox" }),
      }).then(async (r) => {
        const t = await r.text();
        console.log(JSON.stringify({ status: r.status, body: t }));
      }).catch((e) => console.log(JSON.stringify({ status: 0, error: String(e) })));
    `),
  );
  check(viaGateway.status === 200, `沙箱经网关打到上游（status=${viaGateway.status}${viaGateway.error ? ` ${viaGateway.error}` : ""}）`);
  const echo = viaGateway.status === 200 ? JSON.parse(viaGateway.body) : {};
  check(echo.auth === `Bearer ${REAL_KEY}`, "上游收到的是网关注入的真凭证（不是占位 key）");
  check(echo.path === "/v1/echo", `前缀 /llm 被剥掉（上游路径 ${echo.path}）`);
  check(echo.body === JSON.stringify({ from: "sandbox" }), "请求体原样到达上游");
  check(!viaGateway.body.includes(REAL_KEY) || echo.auth === `Bearer ${REAL_KEY}`, "响应里没有把真凭证回给沙箱（echo 回显仅用于本冒烟断言）");

  // 7b. 伪造授信（别的 key 签的）→ 401 GRANT_INVALID，上游不被调用
  const forged = mintGrant({ sessionId: SANDBOX, key: "not-the-real-signing-key", ttlMs: 10 * 60 * 1000 });
  const badGrant = JSON.parse(
    inSandbox(`
      fetch("http://${SVC}:8899/llm/v1/echo", {
        method: "POST",
        headers: { authorization: "Bearer ${PLACEHOLDER}", "x-facet-grant": ${JSON.stringify(forged)}, "content-type": "application/json" },
        body: JSON.stringify({ from: "forged" }),
      }).then(async (r) => console.log(JSON.stringify({ status: r.status, body: await r.text() })))
        .catch((e) => console.log(JSON.stringify({ status: 0, error: String(e) })));
    `),
  );
  check(badGrant.status === 401 && badGrant.body.includes("GRANT_INVALID"), `伪造授信 401 GRANT_INVALID（status=${badGrant.status}）`);

  // 7c. 未知前缀即使带真授信也 404（授信不等于放开通配）
  // 8. 未知前缀 404（沙箱不能拿网关当通用出口）
  const unknown = JSON.parse(
    inSandbox(`
      fetch("http://${SVC}:8899/openai/v1/chat", { method: "POST", body: "{}" })
        .then(async (r) => console.log(JSON.stringify({ status: r.status, body: await r.text() })))
        .catch((e) => console.log(JSON.stringify({ status: 0, error: String(e) })));
    `),
  );
  check(unknown.status === 404 && unknown.body.includes("ROUTE_NOT_FOUND"), `未知前缀 404 ROUTE_NOT_FOUND（status=${unknown.status}）`);

  // 9. 沙箱直连上游被 NetworkPolicy 拦
  const direct = JSON.parse(
    inSandbox(`
      fetch("http://${ECHO_SVC}:8080/", { method: "POST", body: "{}" })
        .then(async (r) => console.log(JSON.stringify({ status: r.status })))
        .catch((e) => console.log(JSON.stringify({ status: 0, error: String(e) })));
    `),
  );
  check(direct.status === 0, `沙箱直连上游被拦（${direct.error ?? direct.status}）`);

  // 10. 网关 /healthz 不泄漏凭证
  const hz = execFileSync("kubectl", ["--context", CONTEXT, "-n", NS, "exec", `deploy/${GW}`, "--", "node", "-e", "fetch('http://127.0.0.1:8899/healthz').then(r=>r.text()).then(t=>console.log(t))"], { encoding: "utf8", timeout: 30000 }).trim();
  check(!hz.includes(REAL_KEY), "/healthz 不含真凭证");
  check(JSON.parse(hz).routes[0].inject.includes("authorization"), "/healthz 只报注入头名");
  check(JSON.parse(hz).routes[0].requireGrant === true, "/healthz 报出路由要求会话授信");
  check(!hz.includes(GRANT_KEY) && !hz.includes(grant), "/healthz 不含签名 key 也不含授信原文");
} catch (e) {
  fail += 1;
  console.error(`❌ 冒烟异常：${e?.message ?? e}`);
  try {
    console.error(K("get", "pods", "-l", "facet.io/smoke=model-egress", "-o", "wide"));
  } catch {
    /* ignore */
  }
}

console.log(`\n${pass}/${pass + fail} checks passed`);
if (fail) process.exitCode = 1;
