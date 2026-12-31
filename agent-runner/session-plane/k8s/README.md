# 会话沙箱底座（gVisor RuntimeClass）安装与验收

顺序不能颠倒：先节点装 runsc，再 apply RuntimeClass，最后才有 pod 能起来。

## 1. 节点安装 runsc（每台要承载会话的工作节点）

一条命令即可，幂等，脚本已入库：`install-gvisor-node.sh`。

```sh
ssh root@<node> bash -s < agent-runner/session-plane/k8s/install-gvisor-node.sh
kubectl --context cheap label node <node> facet.io/gvisor=true
```

脚本做四件事：下载 **整包** `gvisor.tar.bz2`（+ sha512 校验）→ 安装 `runsc`、`containerd-shim-runsc-v1`
（并软链到 `/usr/bin`）→ 把 7 个辅助二进制装进 **`/usr/local/bin/gvisor-bin/`** → 写 k3s 的
`config.toml.tmpl` 并 `systemctl restart k3s`。

> 2026 起 gVisor 不再发布单文件 `runsc`（旧 URL 404），只有整包 `gvisor.tar.bz2`；包里除了 `runsc` 还有
> `containerd-shim-runsc-v1` 和 `gvisor-bin/{gvisor_sentry, gvisor-sentry-prewarmer, checkpointgofer,
> runsc-fd-parking, runsc-metric-server, runsc-netgofer, gvisor-proc-umounter}`。

### 三个踩过的坑（改配置前先读）

1. **`runtime_type` 必须是 `io.containerd.runsc.v1`**。写成 `io.containerd.runtime.v2.runsc` 会让 containerd 去找
   `containerd-shim-v2-runsc`（不存在），报 `failed to create shim task: no such file or directory`。
2. **辅助二进制必须落在 `runsc` 同级的 `gvisor-bin/` 目录**。平铺到 `/usr/local/bin` 会报
   `sidecar "gvisor_sentry" not usable: stat /usr/local/bin/gvisor-bin/gvisor_sentry: no such file or directory`。
3. **k3s 的 containerd 配置只能走 `config.toml.tmpl`**（`{{ template "base" . }}` + 追加段）。k3s 重启会用模板
   重新生成 `config.toml`，直接改生成物会丢。服务名是 **`k3s.service`**（没有 `k3s-agent.service`）。

装完 `crictl info` 的 `config.containerd.runtimes` 必须变成 `['runc', 'runsc']`。

## 2. apply 底座

```sh
kubectl --context cheap apply -f agent-runner/session-plane/k8s/runtimeclass-gvisor.yaml      # RuntimeClass gvisor（nodeSelector facet.io/gvisor=true）
kubectl --context cheap apply -f agent-runner/session-plane/k8s/egress-proxy.yaml             # 出口代理 + Service（供 DNS 名直连断言）
kubectl --context cheap apply -f agent-runner/session-plane/k8s/networkpolicy-session-sandbox.yaml  # 进站只放 gateway，出站只放 DNS+3128
```

`egress-proxy.yaml` 里的 Service 不是装饰：NetworkPolicy 用 podSelector 放通，但沙箱里 `nc egress-proxy 3128`
要能按名字解析，缺 Service 只会得到 `NXDOMAIN`。NetworkPolicy 生效需要 CNI 支持（k3s 默认 flannel 支持）。

## 3. 验收：一条命令

```sh
bash agent-runner/session-plane/k8s/conformance-sandbox.sh            # 全部 facet.io/gvisor=true 节点各起一个沙箱
NODES="<node-1> <node-2>" bash agent-runner/session-plane/k8s/conformance-sandbox.sh
```

脚本在每台节点起一个 `runtimeClassName: gvisor`、无 SA token、`runAsNonRoot 10001`、只读根文件系统、
drop ALL 的 Pod，然后逐项断言：内核指纹是 gVisor、直连公网被拦、走 `egress-proxy:3128` 通、Pod 内无 SA token。
退出码非 0 即有不通过项，Pod 默认自动清理（`KEEP=1` 保留排查）。

## 4. 当前状态（2026-12-31，实测）

集群里 4 台工作节点（node-1 / node-2 / node-3 / node-4）已装 runsc `release-20261231.0`、已打
`facet.io/gvisor=true`；RuntimeClass `gvisor`、NetworkPolicy `session-sandbox`、`egress-proxy` 均已 apply。
`conformance-sandbox.sh` 四节点全绿：

| Pod | 节点 | 内核指纹 | 直连公网 | 走代理 3128 | SA token |
| --- | --- | --- | --- | --- | --- |
| sess-conf-node-1 | node-1 | gVisor（`Linux version 4.19.0-gvisor`） | 拦住(exit=1) | 通(exit=0) | absent |
| sess-conf-node-2 | node-2 | gVisor | 拦住(exit=1) | 通(exit=0) | absent |
| sess-conf-node-3 | node-3 | gVisor | 拦住(exit=1) | 通(exit=0) | absent |
| sess-conf-node-4 | node-4 | gVisor | 拦住(exit=1) | 通(exit=0) | absent |

补充事实：
- 沙箱内 `dmesg` 读到的是 gVisor 自己的合成内核日志（`Starting gVisor...`），不是宿主内核；
- 同一 NetworkPolicy 下连 `10.43.0.10:443`（DNS 之外的集群内目标）也被拦，说明不是只拦公网；
- 尚未装的其余 4 台（其中 1 台控制面、3 台工作节点）保持不带 `facet.io/gvisor` 标签，调度不会把会话送过去。

## 5. 模型出口网关（model-egress，凭证注入）

沙箱的 NetworkPolicy 只放 DNS + `egress-proxy:3128`，所以在沙箱 Pod 里起 sidecar 也出不了网 ——
凭证注入放在**平台侧独立 Pod**：

```sh
# 1) 网关源码 ConfigMap（每次改了 egress-sidecar.js 都要重来一次）
kubectl --context cheap -n fd-prod create configmap model-egress-src \
  --from-file egress-sidecar.js=agent-runner/session-plane/egress-sidecar.js \
  --dry-run=client -o yaml | kubectl --context cheap apply -f -
# 2) 真凭证 Secret（不要写进 yaml；key 名与 Deployment 里的 secretKeyRef 对齐）
#    api_key   = 真模型 key（只进网关 env）
#    grant_key = 会话授信签名 key（网关验签 + 调度层签发共用同一把；随机高熵串，例如 openssl rand -hex 32）
kubectl --context cheap -n fd-prod create secret generic model-egress-creds \
  --from-literal api_key=<真模型 key> --from-literal grant_key=<openssl rand -hex 32>
# 3) 网关 + Service
kubectl --context cheap apply -f agent-runner/session-plane/k8s/model-egress-gateway.yaml
# 4) **网关 Pod Ready 之后再**重放一次 netpol —— k3s 的 kube-router 要等这次 apply 才把新 Pod 编进 egress 白名单
kubectl --context cheap apply -f agent-runner/session-plane/k8s/networkpolicy-session-sandbox.yaml
```

顺序有讲究：本轮真集群实测，新建网关 Pod 后不重放 netpol，沙箱打 `:8899` 一律 `ECONNREFUSED`（直连 Pod IP 也是），
重放后立刻 200。冒烟 `scripts/model-egress-gateway-smoke.mjs`（11/11）把这条固化在脚本里。

沙箱侧需要三件事：入口执行体的 `turnEnv` 把 base URL 指到 `http://model-egress.fd-prod.svc.cluster.local:8899/llm`、
带一个占位 key 充门面（`AGENT_RUNNER_SESSION_PLANE_TURN_ENV`）、并带会话授信头 `x-facet-grant: ${grant}`
（`turnEnv` 里的值写 `"${grant}"`，由沙箱 runner 在每轮用**当前绑定会话**的 grant 填入；没有授信则该轮显式失败，
不会把字面量发出去）。真 key 与签名 key 都永远不进沙箱。

### 5.1 按会话授信（grant，2026-12-31）

- 签发在调度层：`agent-runner` 配 `AGENT_RUNNER_SESSION_PLANE_GATEWAY_GRANT_KEY=<与 secret grant_key 同值>` 后，
  `supervisor.admit` 给每个会话签 `facetg1.<b64url{sid,exp}>.<hmac-sha256>`（TTL `AGENT_RUNNER_SESSION_PLANE_GATEWAY_GRANT_TTL_MS`，默认 24h）；
  **冷建**写进沙箱 env `FACET_SESSION_GRANT`，**warm** 走 `/bind` body 的 `grant` 字段。`/unbind` 退回池时清空（不串会话）。
- 持有在沙箱 runner：`session-runner` 只存本会话的 grant，`/healthz` 只报 `granted: true|false`（绝不回显值）；
  `/turn` 时以 `envContext` 交给执行体，`exec-harness` 把 `env` 里值恰为 `${grant}` 的变量替换（缺则 `ENV_CONTEXT_MISSING` 硬失败）。
- 验签在网关：路由标 `"requireGrant":true`；客户端出示 `x-facet-grant`（或 authorization/x-api-key 直接给 `facetg1.` 串）。
  无授信 → `401 GRANT_REQUIRED`（占位 key 不算授信）；坏签/过期/格式错 → `401 GRANT_INVALID` + `reason`；授信头不向上游透传；
  日志只记 `grant_sid`、stats 只记 `grantUses/grantDenied` 与每会话次数，不落 token。路由要求授信而网关没配签名 key → 拒绝起服（`BAD_ROUTE`）。
- 网关无状态：签名 key 一把（Secret），轮换 = 同时更新网关与调度层两侧即可；不需要回查注册表。

真集群冒烟 `scripts/model-egress-gateway-smoke.mjs` 现为 **16/16**（新增：沙箱 env 无签名 key、无授信 401 GRANT_REQUIRED、
带调度层签发的 grant 200 且上游仍看到真 key、伪造授信 401 GRANT_INVALID、/healthz 报 requireGrant 且不含签名 key/授信原文）。
