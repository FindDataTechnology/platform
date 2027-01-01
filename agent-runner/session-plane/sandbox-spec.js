// 沙箱规格：把设计 v2 的 §5.2 契约与 §6 安全模型编码成「生成 + 断言」一对纯函数。
//
// 这个模块存在的意义：沙箱的边界不能靠 review 记性，要靠 spec 时刻的断言。assertSandboxSpec
// 把不变式 1（一会话一沙箱）、2/7（凭证不进沙箱）、5（隔离下沉 RuntimeClass）变成可跑的检查。

export const RESOURCE_PROFILES = {
  small: { cpu: "500m", memory: "1Gi", ephemeral: "2Gi" },
  standard: { cpu: "1", memory: "2Gi", ephemeral: "8Gi" },
  heavy: { cpu: "2", memory: "4Gi", ephemeral: "16Gi" },
};

export const SIDECARS = {
  browser: { name: "tool-browser", cmd: null, profile: "standard" },
  "doc-parse": { name: "tool-doc-parse", cmd: null, profile: "small" },
};

export const SENSITIVE_ENV = /(TOKEN|SECRET|PASSWORD|PASSWD|CREDENTIAL|PRIVATE_KEY|_KEY$|API_KEY)/i;
export const SENSITIVE_VALUE = /^(ghp_|gho_|github_pat_|sk-[A-Za-z0-9]|xoxb-|AKIA[0-9A-Z]{16})/;

const requireDigest = (ref, what) => {
  if (!/@sha256:[0-9a-f]{64}$/.test(String(ref))) {
    throw new Error(`${what} 必须按 digest 钉住（@sha256:...）：${ref}`);
  }
  return ref;
};

const sandboxName = (sessionId) => `sess-${String(sessionId).toLowerCase().replace(/[^a-z0-9]+/g, "-").slice(0, 48)}`;

export function buildSandboxPodSpec({
  sessionId,
  userId,
  harness,
  image,
  abilityDigest = null,
  abilityVolume = null,
  profile = "standard",
  runtimeClass = "gvisor",
  sidecars = [],
  sidecarImages = {},
  proxy = { host: "egress-proxy.fd-prod.svc.cluster.local", port: 3128 },
  workspaceSizeLimit,
  port = 8891,
  command = null,
  args = null,
  warm = false,
  runnerConfigMap = null,
  // 沙箱内执行体：turnCmd 是 JSON argv（如 ["claude","-p"]），turnEnv 是它的补充环境。
  // 两者都只来自部署配置（supervisor 传入），永远不从请求体取。
  turnCmd = null,
  turnEnv = null,
  // 会话授信（能力令牌，不是模型凭证）：给模型出口网关验签用，warm 沙箱为空、等 /bind。
  sessionGrant = null,
}) {
  const res = RESOURCE_PROFILES[profile];
  if (!res) throw new Error(`未知资源档：${profile}`);
  requireDigest(image, "harness 镜像");
  const runnerCommand = command ?? (runnerConfigMap ? ["node", "/opt/facet/runner/session-runner.js"] : null);
  const containers = [
    {
      name: "harness-runner",
      image,
      // 会话沙箱的入口默认由镜像 ENTRYPOINT 决定；一致性验收/冒烟可以显式覆盖（不要靠镜像猜）。
      ...(runnerCommand ? { command: runnerCommand } : {}),
      ...(args ? { args } : {}),
      ports: [{ containerPort: port, protocol: "TCP" }],
      env: [
        // warm 沙箱出生时没有会话身份：env 留空，等调度层 /bind（有值 = 冷建后直接绑定）。
        { name: "FACET_SESSION_ID", value: warm ? "" : String(sessionId) },
        { name: "FACET_USER_ID", value: warm ? "" : String(userId) },
        { name: "FACET_HARNESS", value: String(harness) },
        { name: "FACET_ABILITY_DIGEST", value: abilityDigest ?? "" },
        ...(sessionGrant && !warm ? [{ name: "FACET_SESSION_GRANT", value: String(sessionGrant) }] : []),
        { name: "AGENT_RUNNER_PORT", value: String(port) },
        // 出口只走代理：凭证在代理侧注入，沙箱内没有任何 token 变量。
        { name: "HTTP_PROXY", value: `http://${proxy.host}:${proxy.port}` },
        { name: "HTTPS_PROXY", value: `http://${proxy.host}:${proxy.port}` },
        { name: "FACET_EGRESS_PROXY", value: `${proxy.host}:${proxy.port}` },
        ...(Array.isArray(turnCmd) && turnCmd.length ? [{ name: "FACET_SESSION_TURN_CMD", value: JSON.stringify(turnCmd) }] : []),
        ...(turnEnv && Object.keys(turnEnv).length ? [{ name: "FACET_SESSION_TURN_ENV", value: JSON.stringify(turnEnv) }] : []),
      ],
      resources: {
        requests: { cpu: res.cpu, memory: res.memory },
        limits: { cpu: res.cpu, memory: res.memory, "ephemeral-storage": res.ephemeral },
      },
      securityContext: {
        allowPrivilegeEscalation: false,
        readOnlyRootFilesystem: true,
        runAsNonRoot: true,
        runAsUser: 10001,
        capabilities: { drop: ["ALL"] },
        seccompProfile: { type: "RuntimeDefault" },
      },
      volumeMounts: [
        { name: "workspace", mountPath: "/data/ws" },
        { name: "tmp", mountPath: "/tmp" },
        ...(abilityVolume ? [{ name: "ability", mountPath: "/data/ability", readOnly: true }] : []),
        ...(runnerConfigMap ? [{ name: "runner-src", mountPath: "/opt/facet/runner", readOnly: true }] : []),
      ],
      readinessProbe: { tcpSocket: { port }, periodSeconds: 2, failureThreshold: 30 },
    },
  ];
  for (const kind of sidecars) {
    const sc = SIDECARS[kind];
    if (!sc) throw new Error(`未知 sidecar：${kind}`);
    containers.push({
      name: sc.name,
      image: requireDigest(sidecarImages[kind] ?? image, `${sc.name} 镜像`),
      resources: {
        requests: { cpu: RESOURCE_PROFILES[sc.profile].cpu, memory: RESOURCE_PROFILES[sc.profile].memory },
        limits: { cpu: RESOURCE_PROFILES[sc.profile].cpu, memory: RESOURCE_PROFILES[sc.profile].memory },
      },
      securityContext: {
        allowPrivilegeEscalation: false,
        readOnlyRootFilesystem: true,
        runAsNonRoot: true,
        runAsUser: 10001,
        capabilities: { drop: ["ALL"] },
      },
      volumeMounts: [{ name: "tmp", mountPath: "/tmp" }],
    });
  }
  return {
    apiVersion: "v1",
    kind: "Pod",
    metadata: {
      name: warm ? `warm-${String(harness).toLowerCase().replace(/[^a-z0-9]+/g, "-")}-${String(sessionId).toLowerCase().replace(/[^a-z0-9]+/g, "-").slice(0, 32)}` : sandboxName(sessionId),
      labels: {
        // warm 池里的沙箱出生时不属于任何会话（/bind 之后才拿到身份），所以没有 session/user 标签。
        ...(warm ? { "facet.io/warm": "true" } : { "facet.io/session": String(sessionId), "facet.io/user": String(userId) }),
        "facet.io/harness": String(harness),
        "facet.io/ability": abilityDigest ?? "none",
        "facet.io/plane": "session-sandbox",
      },
    },
    spec: {
      runtimeClassName: runtimeClass,
      restartPolicy: "Never",
      automountServiceAccountToken: false,
      shareProcessNamespace: false,
      hostNetwork: false,
      hostPID: false,
      hostIPC: false,
      terminationGracePeriodSeconds: 20,
      initContainers: [
        {
          name: "fetch-workspace",
          image: requireDigest(image, "init 镜像"),
          command: ["/bin/sh", "-c", "echo init-ok"],
          // runAsNonRoot 必须配 runAsUser：镜像若是 root 用户，kubelet 直接拒起
          // （2026-12-31 实测：CreateContainerConfigError: container has runAsNonRoot and image will run as root）。
          securityContext: {
            allowPrivilegeEscalation: false,
            runAsNonRoot: true,
            runAsUser: 10001,
            readOnlyRootFilesystem: true,
            capabilities: { drop: ["ALL"] },
          },
          volumeMounts: [{ name: "workspace", mountPath: "/data/ws" }],
        },
      ],
      containers,
      volumes: [
        { name: "workspace", emptyDir: { sizeLimit: workspaceSizeLimit ?? res.ephemeral } },
        { name: "tmp", emptyDir: { sizeLimit: "1Gi" } },
        ...(abilityVolume ? [{ name: "ability", persistentVolumeClaim: { claimName: abilityVolume, readOnly: true } }] : []),
        ...(runnerConfigMap ? [{ name: "runner-src", configMap: { name: runnerConfigMap } }] : []),
      ],
    },
  };
}

// 返回违反项数组；空数组 = 这份 spec 可以进集群。
export function assertSandboxSpec(spec) {
  const v = [];
  const push = (code, detail) => v.push({ code, detail });
  const hello = spec?.spec ?? {};
  const labels = spec?.metadata?.labels ?? {};
  const containers = hello.containers ?? [];

  if (!hello.runtimeClassName) push("NO_RUNTIME_CLASS", "沙箱必须显式 RuntimeClass（gvisor/kata），不允许落默认 runc");
  if (hello.hostNetwork) push("HOST_NETWORK", "沙箱不得用 hostNetwork");
  if (hello.hostPID || hello.hostIPC) push("HOST_NS", "沙箱不得共享宿主 PID/IPC 命名空间");
  if (hello.automountServiceAccountToken !== false) push("SA_TOKEN", "不许挂 ServiceAccount token（沙箱内拿到 k8s 凭证即等于逃逸）");
  const isWarm = labels["facet.io/warm"] === "true";
  // warm 沙箱还没有会话身份：只要 harness 标签在、session/user 不得先占上（绑定时才写）。
  for (const key of isWarm ? ["facet.io/harness"] : ["facet.io/session", "facet.io/user", "facet.io/harness"]) {
    if (!labels[key]) push("NO_LABEL", `缺标签 ${key}（调度、配额、审计都靠它）`);
  }
  if (isWarm && labels["facet.io/session"]) push("WARM_HAS_SESSION", "warm 沙箱出生时不得先挂会话标签（会被路由层当成已占用的会话）");
  // init 容器也必须过同一套检查：它同样跑在沙箱里，一个 root init 就能把边界打穿。
  const inits = hello.initContainers ?? [];
  const runners = containers.filter((c) => c.name === "harness-runner");
  if (runners.length !== 1) push("RUNNER_COUNT", `必须有且只有一个 harness-runner，实际 ${runners.length}`);
  for (const c of [...inits, ...containers]) {
    if (!/@sha256:[0-9a-f]{64}$/.test(String(c.image))) push("UNPINNED_IMAGE", `${c.name} 镜像未按 digest 钉住：${c.image}`);
    for (const p of c.ports ?? []) if (p.hostPort) push("HOST_PORT", `${c.name} 用了 hostPort ${p.hostPort}（一会话一沙箱，不许抢宿主端口）`);
    const sc = c.securityContext ?? {};
    if (sc.allowPrivilegeEscalation !== false) push("PRIV_ESC", `${c.name} 未禁 allowPrivilegeEscalation`);
    if (!(sc.capabilities?.drop ?? []).includes("ALL")) push("CAPS", `${c.name} 未 drop ALL capabilities`);
    // runAsNonRoot 不写 runAsUser 时，能否起来取决于镜像默认用户；集群侧会直接
    // CreateContainerConfigError（init 容器尤其容易被忽略）。
    if (sc.runAsNonRoot === true && sc.runAsUser == null) push("RNO_ROOT_USER", `${c.name} 声明 runAsNonRoot 但没写 runAsUser（镜像若是 root 直接起不来）`);
    if (c.name === "harness-runner" && sc.readOnlyRootFilesystem !== true) push("RO_RF", "harness-runner 必须只读根文件系统（要写就挂卷）");
    for (const e of c.env ?? []) {
      if (SENSITIVE_ENV.test(e.name ?? "")) push("SECRET_ENV", `${c.name} 出现疑似凭证变量 ${e.name}`);
      if (SENSITIVE_VALUE.test(String(e.value ?? ""))) push("SECRET_VALUE", `${c.name} 的 ${e.name} 里像是有明文凭证`);
    }
  }
  if (containers.length > 1) {
    const names = containers.map((c) => c.name).sort();
    if (new Set(names).size !== names.length) push("DUP_CONTAINER", "容器名重复");
  }
  const volumes = (hello.volumes ?? []).map((x) => x.name);
  for (const need of ["workspace", "tmp"]) if (!volumes.includes(need)) push("NO_VOLUME", `缺卷 ${need}`);
  return v;
}

// 出口默认拒绝：只放 DNS、egress-proxy 与平台侧模型出口网关（model-egress，凭证注入在那里）。没有这条，RuntimeClass 的隔离会被网络侧绕过。
export function buildNetworkPolicy({ name = "session-sandbox", namespace = "fd-prod", podLabel = "facet.io/plane", proxy = { podLabel: "app=egress-proxy", port: 3128 } }) {
  return {
    apiVersion: "networking.k8s.io/v1",
    kind: "NetworkPolicy",
    metadata: { name, namespace },
    spec: {
      podSelector: { matchLabels: { [podLabel]: "session-sandbox" } },
      policyTypes: ["Ingress", "Egress"],
      ingress: [{ from: [{ podSelector: { matchLabels: { "facet.io/role": "gateway" } } }], ports: [{ protocol: "TCP", port: 8891 }] }],
      egress: [
        { to: [{ namespaceSelector: {} }], ports: [{ protocol: "UDP", port: 53 }, { protocol: "TCP", port: 53 }] },
        { to: [{ podSelector: { matchLabels: { [proxy.podLabel.split("=")[0]]: proxy.podLabel.split("=")[1] } } }], ports: [{ protocol: "TCP", port: proxy.port }] },
        { to: [{ podSelector: { matchLabels: { app: "model-egress" } } }], ports: [{ protocol: "TCP", port: 8899 }] },
      ],
    },
  };
}
