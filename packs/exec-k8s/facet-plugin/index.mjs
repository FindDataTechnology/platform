// ── exec-k8s 插件入口（openspec: packs-exec-k8s-adapter）─────────────────────
//
// facet-plugin-host 4.2 的验收对象。此前 `provides.exec` 的闭集里写着 `k8s`
// （lib/plugin-contribution-spec.js 的 FACET_EXEC_KINDS），宿主接线也完整
// （facet/plugin-host.js 的 registerAdapter 支路：未声明的名字拒注册、半注册
// 摘除），但 `packs/` 里没有任何插件注册过它——值是词表里的一个字符，不是一条
// 能跑的执行形态。这个文件是那条形态的第一个活体。
//
// 形状由三份契约夹住，不是自己发明：
//
//   1. **assertAdapter 的五方法**（packages/facet-kernel/src/harness.js）：
//      start / turn / stop / pid / capabilities()。`create(name, options)` 会
//      调 `assertAdapter(factory(options))`，所以工厂必须**无副作用、无 IO**——
//      client 的缺失在 `start()` 才报，不在构造时报（构造发生在读能力表时）。
//   2. **turn 协议**：`turn(sessionId, text, options)`（session.js 的判据）与
//      `turn(prompt)`（work.js 的 harness executor 实际这么调）。两种都接，
//      归一在 `normalizeTurnArgs`，因为「两个调用点差一个参数」不该由适配器
//      的实现者去猜——而拒绝一种更糟：work.js 那条调用会静默把 prompt 当 sessionId。
//   3. **kube 客户端的三方法**：`createJob(spec)` / `waitFor(spec, timeoutMs)` /
//      `deleteJob(name)`。**依赖注入，不是 SDK**：插件 import 不到
//      @kubernetes/client-node，也不该为它把仓库的依赖树撑起来。真集群轮由
//      部署侧把这三种方法装配到一个真客户端上；本仓 CI 用假客户端跑契约。
//
// 一次 turn = 一个 Job 的映射是诚实的，因为它不假装自己有进程语义：
//
//   · `start()` 只**记录** job 模板（内联镜像或 ConfigMap 挂载）并验客户端可用，
//     一个资源也不建——建资源是 turn 的事；
//   · `turn()` 建一个 `batch/v1` Job、等它结束、把 stdout 当作 assistant text
//     回传（失败时 exitCode/stderr 原样透传，stopReason 不是 "complete"）；
//   · `stop()` 删掉那个 Job（在飞的、或已结算还没清的），幂等；
//   · `pid()` 返回 **job 名**——这是集群里「这一轮跑在哪个运行时上」唯一诚实的
//     对应物。它不是整数，所以 kernel 的 assertTurnContract（要求整数 pid）对
//     集群适配器不适用；那是进程形态的判据，不是 turn 协议的判据。
//   · `capabilities()` 返回空表：Job 是异步的，但 kernel 的能力词表
//     （ADAPTER_CAPABILITIES）里没有 "background" 这个键，而 assertAdapter 会
//     对未知键直接抛。声称一个词表外的能力 = 让宿主在 create() 时炸掉。诚实
//     的做法是空表（调用方按 absence 降级），proposal 里 `{ background: true }`
//     与 harness 词表的冲突已按「词表优先」解决，并记在 notes 里。

import { randomBytes } from "node:crypto";

/** 执行形态（宿主闭集 `FACET_EXEC_KINDS` 里的集群值）。 */
export const EXEC_KIND = "k8s";
/** harness registry 里的适配器名（声明里的 exec 值必须能解释注册的名字）。 */
export const ADAPTER_NAME = EXEC_KIND;
/** 插件 id：它是**另一个**身份（适配器名是 `k8s`，插件是 `exec-k8s`）。
 *  两个都进 Job 标签：集群侧要能按「执行形态」筛，也要能按「哪个插件」清。 */
export const PLUGIN_ID = "exec-k8s";

/** kube 客户端契约：三个方法，不多不少。缺一个就不叫「能建 Job 的客户端」。 */
export const KUBE_CLIENT_METHODS = Object.freeze(["createJob", "waitFor", "deleteJob"]);

/** 一次 turn 的等待上限。集群排队比本机 spawn 慢一个量级，默认给足十分钟。 */
export const DEFAULT_TURN_TIMEOUT_MS = 10 * 60 * 1000;

/** Job 名的前缀。DNS-1123 label，所以全是小写字母、数字与 `-`。 */
export const JOB_NAME_PREFIX = "facet-turn";
/** Job 名上限（Kubernetes 对 label/name 的硬约束）。 */
export const JOB_NAME_MAX = 63;
/** 每个适配器实例的短标识长度。名字必须跨进程唯一，不能只靠 seq。 */
export const RUN_ID_MAX = 16;
/** Job 结束后由集群自己回收的秒数（stop() 会先删；这只是兜底，免得僵尸 Job 堆着）。 */
export const TTL_SECONDS_AFTER_FINISHED = 600;
/** 没有 sessionId 时的默认上下文名（与 kernel session.js 的默认一致）。 */
export const DEFAULT_SESSION_ID = "main";

/** turn 正文与会话 id 走这两个环境变量进 Job，模板不得自己再声明它们。 */
export const TURN_ENV_TEXT = "FACET_TURN_TEXT";
export const TURN_ENV_SESSION = "FACET_SESSION_ID";
const RESERVED_TURN_ENV = Object.freeze([TURN_ENV_TEXT, TURN_ENV_SESSION]);

/** 结构化错误码：调用方据此区分「没装配客户端」与「客户端装配错了」。 */
export const ADAPTER_CODES = Object.freeze({
  NO_CLIENT: "EXEC_K8S_NO_CLIENT",
  BAD_CLIENT: "EXEC_K8S_BAD_CLIENT",
  NOT_STARTED: "EXEC_K8S_NOT_STARTED",
  BAD_TEMPLATE: "EXEC_K8S_BAD_TEMPLATE",
  BAD_TURN_ARGS: "EXEC_K8S_BAD_TURN_ARGS",
  BAD_RESULT: "EXEC_K8S_BAD_RESULT",
});

function fail(code, message, extra = {}) {
  return Object.assign(new Error(message), { code, ...extra });
}

function isPlainObject(value) {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function isStringList(value) {
  return Array.isArray(value) && value.every((item) => typeof item === "string");
}

/**
 * 验证注入的 kube 客户端。缺失与残缺分开报：前者是「部署侧还没装配」，后者是
 * 「装配了一个不认识契约的对象」——两种现场要查的地方不一样。
 */
export function assertKubeClient(client) {
  if (client === null || client === undefined) {
    throw fail(
      ADAPTER_CODES.NO_CLIENT,
      "exec-k8s adapter needs an injected kube client ({ createJob, waitFor, deleteJob }) — pass options.client; " +
        "the deploy side assembles @kubernetes/client-node or a kubectl wrapper, the plugin never imports an SDK",
    );
  }
  if (!isPlainObject(client)) {
    throw fail(ADAPTER_CODES.BAD_CLIENT, `exec-k8s kube client must be an object with ${KUBE_CLIENT_METHODS.join(", ")} (got ${typeof client})`);
  }
  const missing = KUBE_CLIENT_METHODS.filter((method) => typeof client[method] !== "function");
  if (missing.length > 0) {
    throw fail(
      ADAPTER_CODES.BAD_CLIENT,
      `exec-k8s kube client is missing ${missing.join(", ")} (contract: createJob(spec), waitFor(spec, timeoutMs), deleteJob(name))`,
      { missing },
    );
  }
  return client;
}

/**
 * DNS-1123 label 化：小写、非 [a-z0-9-] 一律变 `-`、折叠连字符、去掉首尾 `-`、
 * 截到 63。不做这一步的后果不是「名字不好看」，是集群直接拒收。
 */
export function sanitizeJobName(raw, { prefix = JOB_NAME_PREFIX, max = JOB_NAME_MAX } = {}) {
  const text = typeof raw === "string" ? raw.toLowerCase() : "";
  const cleaned = text
    .replace(/[^a-z0-9-]+/g, "-")
    .replace(/-+/g, "-")
    .replace(/^-+|-+$/g, "");
  const base = cleaned || prefix;
  const cut = base.slice(0, Math.max(1, max)).replace(/-+$/, "");
  return cut || prefix;
}

/**
 * 每个适配器实例的短标识：Job 名必须**跨进程**唯一，`seq` 只在实例内唯一。
 * 默认随机（6 个十六进制字符）；部署侧可以传 `runId`（例如 pod 名）以便按日志
 * 反查是哪台宿主建的 Job。
 */
function defaultRunId() {
  return randomBytes(3).toString("hex");
}

/**
 * 两种调用形状归一成一件事：谁在哪个上下文里说了什么。
 *
 *   turn(sessionId, text, options)   ← kernel session.js（文档化的适配器契约）
 *   turn(text)                       ← kernel work.js 的 harness executor（少一个参数）
 *
 * 少参数那条不报错而是按默认上下文收下：报错会让 work 路整条哑掉，而它送来的
 * 正文本身没有问题。多出来的 options 原样保留，供将来透传（今天适配器只认超时）。
 */
export function normalizeTurnArgs(sessionIdOrText, text, options = {}) {
  if (typeof sessionIdOrText === "string" && (text === undefined || text === null)) {
    return { sessionId: DEFAULT_SESSION_ID, text: sessionIdOrText, options: isPlainObject(options) ? options : {} };
  }
  if (typeof sessionIdOrText === "string" && typeof text === "string") {
    const sessionId = sessionIdOrText.trim() ? sessionIdOrText : DEFAULT_SESSION_ID;
    return { sessionId, text, options: isPlainObject(options) ? options : {} };
  }
  throw fail(
    ADAPTER_CODES.BAD_TURN_ARGS,
    "exec-k8s adapter.turn() takes (sessionId, text, options?) or (text) — got " +
      `(${typeof sessionIdOrText}, ${typeof text})`,
  );
}

/**
 * job 模板：start() 记录它，turn() 用它建 Job。**不建资源**是 start 的语义，
 * 所以这里只做形状归一与就地拒绝——模板坏了要在 start 就报，不是等到第一轮
 * 跑到一半才发现没有镜像。
 *
 * 两种来源（task 1.1 的「ConfigMap 或内联」）：
 *   · inline    —— `image` 自己就是运行时，turn 正文走环境变量；
 *   · configMap —— 除 `image` 外把一份 ConfigMap 挂进容器（默认 `/facet/turn`，
 *                  readOnly），入口脚本/提示词由集群里的配置提供。
 */
export function normalizeJobTemplate(template) {
  if (!isPlainObject(template)) {
    throw fail(
      ADAPTER_CODES.BAD_TEMPLATE,
      "exec-k8s start() needs a job template object ({ image, command?, args?, env?, serviceAccountName?, configMap? }) — " +
        "start records it and creates nothing; turn builds the Job from it",
    );
  }
  const image = typeof template.image === "string" ? template.image.trim() : "";
  if (!image) {
    throw fail(ADAPTER_CODES.BAD_TEMPLATE, "exec-k8s job template needs a container image ('image') — without one there is no pod to run");
  }
  if (template.command !== undefined && !isStringList(template.command)) {
    throw fail(ADAPTER_CODES.BAD_TEMPLATE, "exec-k8s job template 'command' must be an array of strings");
  }
  if (template.args !== undefined && !isStringList(template.args)) {
    throw fail(ADAPTER_CODES.BAD_TEMPLATE, "exec-k8s job template 'args' must be an array of strings");
  }
  if (template.serviceAccountName !== undefined && (typeof template.serviceAccountName !== "string" || !template.serviceAccountName.trim())) {
    throw fail(ADAPTER_CODES.BAD_TEMPLATE, "exec-k8s job template 'serviceAccountName' must be a non-empty string");
  }

  const env = template.env ?? [];
  if (!Array.isArray(env)) {
    throw fail(ADAPTER_CODES.BAD_TEMPLATE, "exec-k8s job template 'env' must be an array of { name, value }");
  }
  const normalizedEnv = env.map((entry, index) => {
    if (!isPlainObject(entry) || typeof entry.name !== "string" || !entry.name.trim() || typeof entry.value !== "string") {
      throw fail(ADAPTER_CODES.BAD_TEMPLATE, `exec-k8s job template env[${index}] must be { name: string, value: string }`);
    }
    if (RESERVED_TURN_ENV.includes(entry.name)) {
      throw fail(
        ADAPTER_CODES.BAD_TEMPLATE,
        `exec-k8s job template env[${index}] '${entry.name}' is reserved — the adapter writes the turn text and session id there`,
      );
    }
    return { name: entry.name, value: entry.value };
  });

  let configMap = null;
  if (template.configMap !== undefined && template.configMap !== null) {
    const cm = template.configMap;
    if (!isPlainObject(cm) || typeof cm.name !== "string" || !cm.name.trim()) {
      throw fail(ADAPTER_CODES.BAD_TEMPLATE, "exec-k8s job template 'configMap' must be { name, key?, mountPath? } with a non-empty name");
    }
    if (cm.key !== undefined && (typeof cm.key !== "string" || !cm.key.trim())) {
      throw fail(ADAPTER_CODES.BAD_TEMPLATE, "exec-k8s job template 'configMap.key' must be a non-empty string when present");
    }
    if (cm.mountPath !== undefined && (typeof cm.mountPath !== "string" || !cm.mountPath.startsWith("/"))) {
      throw fail(ADAPTER_CODES.BAD_TEMPLATE, "exec-k8s job template 'configMap.mountPath' must be an absolute path when present");
    }
    configMap = {
      name: cm.name.trim(),
      key: cm.key?.trim() ?? null,
      mountPath: cm.mountPath ?? "/facet/turn",
    };
  }

  return {
    source: configMap ? "configMap" : "inline",
    image,
    command: template.command ?? null,
    args: template.args ?? null,
    env: normalizedEnv,
    serviceAccountName: template.serviceAccountName ?? null,
    configMap,
  };
}

/** Job 的公共标签：谁建的、哪种执行形态、哪个适配器/插件。集群侧据此筛选与清理。 */
function execLabels() {
  return {
    "app.kubernetes.io/managed-by": "facet-plugin-host",
    "facet.exec.kind": EXEC_KIND,
    "facet.exec.adapter": ADAPTER_NAME,
    "facet.exec.plugin": PLUGIN_ID,
  };
}

/**
 * 把一轮 turn 摊成 `batch/v1` Job 的 spec（纯函数，不碰网络）。
 *
 * 三个决定值得写下来：
 *   · `backoffLimit: 0` —— 一轮 turn 只跑一次。重试是编排层（supervisor）的判
 *     断，不是集群替我们决定的：k8s 重试三次会把同一句 prompt 说三遍。
 *   · `ttlSecondsAfterFinished` —— 兜底回收。stop() 会主动删，这一条只保证
 *     「宿主没来得及 stop」时不至于堆一地的 Completed。
 *   · turn 正文进环境变量而不是命令行参数：命令行会出现在 `ps` 与 Job 的
 *     `spec` 里（可被有 pods 读权限的人看到），环境变量同样可读但不进进程表。
 */
export function buildJobSpec({ name, sessionId, text, template, timeoutMs, namespace } = {}) {
  const container = {
    name: "turn",
    image: template.image,
    env: [
      { name: TURN_ENV_TEXT, value: String(text ?? "") },
      { name: TURN_ENV_SESSION, value: String(sessionId ?? DEFAULT_SESSION_ID) },
      ...template.env.map((entry) => ({ name: entry.name, value: entry.value })),
    ],
  };
  if (template.command) container.command = [...template.command];
  if (template.args) container.args = [...template.args];

  const podSpec = { restartPolicy: "Never", containers: [container] };
  if (template.serviceAccountName) podSpec.serviceAccountName = template.serviceAccountName;
  if (template.configMap) {
    container.volumeMounts = [{ name: "turn-config", mountPath: template.configMap.mountPath, readOnly: true }];
    podSpec.volumes = [
      {
        name: "turn-config",
        configMap: {
          name: template.configMap.name,
          ...(template.configMap.key ? { items: [{ key: template.configMap.key, path: template.configMap.key }] } : {}),
        },
      },
    ];
  }

  const spec = {
    backoffLimit: 0,
    ttlSecondsAfterFinished: TTL_SECONDS_AFTER_FINISHED,
    template: { metadata: { labels: execLabels() }, spec: podSpec },
  };
  if (Number.isFinite(timeoutMs) && timeoutMs > 0) {
    // activeDeadlineSeconds 是整数的秒：向上取整，宁可多等一秒也不让 0。
    spec.activeDeadlineSeconds = Math.max(1, Math.ceil(timeoutMs / 1000));
  }

  return {
    apiVersion: "batch/v1",
    kind: "Job",
    metadata: {
      name,
      labels: execLabels(),
      ...(namespace ? { namespace } : {}),
    },
    spec,
  };
}

/**
 * 客户端 `waitFor()` 的结局 → turn 协议的结果。
 *
 * 未知 status 直接拒：把它当成成功是「把一次失败读成一句话」，比报错难查得多。
 */
export function normalizeJobResult(waited, { jobName = null } = {}) {
  if (!isPlainObject(waited)) {
    throw fail(
      ADAPTER_CODES.BAD_RESULT,
      "exec-k8s kube client waitFor() must resolve { status: 'succeeded'|'failed'|'timeout', stdout, stderr, exitCode }",
    );
  }
  const status = waited.status;
  if (!["succeeded", "failed", "timeout"].includes(status)) {
    throw fail(
      ADAPTER_CODES.BAD_RESULT,
      `exec-k8s waitFor() returned unknown status '${status}' (known: succeeded, failed, timeout)`,
    );
  }
  const exitCode = Number.isInteger(waited.exitCode) ? waited.exitCode : status === "succeeded" ? 0 : 1;
  const stopReason = status === "succeeded" ? "complete" : status === "timeout" ? "timeout" : "error";
  return {
    text: typeof waited.stdout === "string" ? waited.stdout : "",
    stderr: typeof waited.stderr === "string" ? waited.stderr : "",
    exitCode,
    stopReason,
    status,
    jobName: jobName ?? waited.jobName ?? null,
  };
}

/**
 * 工厂：返回形状合法（assertAdapter 过）的集群适配器。
 *
 * **构造期零 IO、零副作用**：session.js 在启动前就会 `harness.create(key, …)`
 * 读静态能力表，工厂若在这时连集群，等于装个插件就把宿主拖慢/拖死。client 与
 * 模板都在 start() 验。
 */
export function createK8sAdapter(options = {}) {
  const name = typeof options.name === "string" && options.name ? options.name : ADAPTER_NAME;
  let client = null;
  let template = null;
  let namespace = typeof options.namespace === "string" && options.namespace ? options.namespace : "default";
  let timeoutMs = Number.isFinite(options.timeoutMs) && options.timeoutMs > 0 ? options.timeoutMs : DEFAULT_TURN_TIMEOUT_MS;
  // 跨进程唯一性：两个宿主都用默认 sessionId "main" 时，只靠 seq 会撞出同一个
  // Job 名，集群以 AlreadyExists 拒收——那是真集群轮才会撞上的坑，在这里先堵掉。
  const runId = sanitizeJobName(
    typeof options.runId === "string" && options.runId.trim() ? options.runId : defaultRunId(),
    { prefix: "run", max: RUN_ID_MAX },
  );

  let started = false;
  let seq = 0;
  let activeJob = null;
  let lastJob = null;

  return {
    name,
    mode: "kubernetes-job",

    async start(startOptions = {}) {
      // client 与模板都可以来自适配器选项（宿主装配时给）或 start 的入参（调用方
      // 给）；start 的入参更具体，优先。两者都没有/不合法就带着原因拒绝。
      client = assertKubeClient(startOptions.client ?? options.client ?? null);
      template = normalizeJobTemplate(startOptions.template ?? startOptions.job ?? options.template ?? options.job);
      if (typeof startOptions.namespace === "string" && startOptions.namespace) namespace = startOptions.namespace;
      if (Number.isFinite(startOptions.timeoutMs) && startOptions.timeoutMs > 0) timeoutMs = startOptions.timeoutMs;
      started = true;
      // 只记录，不建资源：建一个 Job 是 turn 的事，start 只证明「能建」。
      return { mode: "kubernetes-job", source: template.source, namespace, created: false };
    },

    async turn(sessionIdOrText, text, turnOptions = {}) {
      if (!started) {
        throw fail(
          ADAPTER_CODES.NOT_STARTED,
          "exec-k8s adapter.turn() before start() — start() is what records the job template and proves the kube client",
        );
      }
      const args = normalizeTurnArgs(sessionIdOrText, text, turnOptions);
      seq += 1;
      const jobName = sanitizeJobName(`${JOB_NAME_PREFIX}-${runId}-${args.sessionId}-${seq}`);
      const spec = buildJobSpec({ name: jobName, sessionId: args.sessionId, text: args.text, template, timeoutMs, namespace });
      activeJob = jobName;
      lastJob = jobName;
      try {
        await client.createJob(spec);
        const waited = await client.waitFor(spec, timeoutMs);
        return normalizeJobResult(waited, { jobName });
      } finally {
        // 无论结局如何，这一轮都不再「在飞」；Job 名留在 lastJob，等 stop() 清。
        activeJob = null;
      }
    },

    async stop() {
      // 幂等：kernel 会连调两次 stop()。删的是「这一份适配器当前对应的 Job」——
      // 在飞的那一个，或已结算但还没清的那一个（ttl 只是兜底，不是主路径）。
      const targets = [...new Set([activeJob, lastJob].filter(Boolean))];
      activeJob = null;
      lastJob = null;
      started = false;
      if (client) {
        for (const job of targets) await client.deleteJob(job);
      }
    },

    pid() {
      return activeJob ?? lastJob ?? null;
    },

    capabilities() {
      // 空表 = 不声称任何能力。Job 的异步性不在 kernel 词表（ADAPTER_CAPABILITIES）
      // 里；声称词表外的键会让 assertAdapter 在 create() 时抛（顶层注释第 3 段）。
      return {};
    },
  };
}

export const plugin = {
  id: PLUGIN_ID,

  // 没有 HTTP 面：这个插件贡献的是执行适配器，不是路由（provides 里也没有 routes）。
  routes: [],

  /**
   * 宿主在激活 exec 插件时调用。`register` 由宿主注入，且只接受声明里列出的名字
   * （`kinds.includes(name)`）——声明与实现不一致会在激活期直接抛，不留给运行期。
   */
  registerAdapter({ register } = {}) {
    if (typeof register !== "function") {
      throw new TypeError("exec-k8s registerAdapter needs { register(name, factory) } from the host");
    }
    register(ADAPTER_NAME, (factoryOptions) => createK8sAdapter(factoryOptions));
  },
};
