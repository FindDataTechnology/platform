# Design: acp-sandbox

## Context

见 proposal.md — Why。技术上的现状与约束：

- 本地 ACP 执行路径：`facet/cli/facet.js` 的 `openAcpSession()` 组装 `spawnSpec { command, args, cwd(=work), env({...process.env, ...agent.env, ...credential.env}), provider, model }` 交给 `createSession()` → `AcpHarnessAdapter`（`agent-runner/harness/acp.js`）；adapter 的 `#start()` 直接用 `spawn(command, args, { cwd, env, stdio: ["pipe","pipe","pipe"] })`，ACP JSON-RPC 走 stdio。`tide dispatch` 的 ACP worker 走 `facet chat --json`，同一条路径。
- 云端：`agent-runner/harness/registry.js` 为 ACP harness 组装同样的 `spawnSpec`，由 `agent-runner/manager.js` 的 child 进程（每 agent 一 child）里跑 `AcpHarnessAdapter`。child 与 runner 同 pod：`all-services/prod/agent-runner-serving.yaml` 挂 hostPath `/data` + 多组 `envFrom.secretRef`；`agent-runner/child.js::scrubbedChildEnv` 只删平台机器凭证，其余 env/文件/网络未隔离。
- 既有权限面（协作式，非 OS 边界）：`acp-tool-permission-policy`（ACP host 按岗位策略裁决工具权限）、`permission-mode-selection`（会话级 preset：read-only / workspace-write / danger-full-access）、`agent-rbac` 蓝图。
- 现环境事实：本机有 `/usr/bin/sandbox-exec`（Seatbelt），无 docker / sbx / bwrap；cheap 集群 k3s v1.36.3（containerd 2.3.2），无 gVisor/Kata RuntimeClass、无 agent-sandbox CRD；`fd-prod` 有 agent-runner-b/c/serving。

## Goals / Non-Goals

**Goals:**
- 一份 `SandboxSpec` + 一个 `SandboxBackend` 接口，本地（macOS）与云端（万星 k8s）两端后端同构可跑。
- 接线只在 spawn transport：`AcpHarnessAdapter` 的协议层零改动。
- 越界可判红：文件面 / 网络 / 资源 / 生命周期各有探针，且都有「关沙箱对照组」证明能红。

**Non-Goals:**
- 不改 ACP 协议、不重写 adapter、不替代工具权限策略（只叠加）。
- 不沙箱化内建 dsh harness；不做浏览器/桌面沙箱；不自研 VMM。
- 不做跨机器调度，不替换 k8s 调度；E2B Cloud 等 SaaS 不作默认后端。

## Decisions

### D1 契约最小面：SandboxSpec + SandboxBackend

`SandboxSpec`（两端同一结构）：
- `workspace: { hostPath, mountPath, mode: "rw" }`
- `image?: string`（云端 rootfs 镜像；本地留空）
- `network: { denyByDefault: true, allow: ["host:port"] }`
- `resources: { cpu, memoryMb, pids, diskMb }`
- `ttlSeconds: number`
- `env: string[]`（透传 env 白名单；credential 由 credential proxy 注入，不落沙箱）

`SandboxBackend` 接口（`lib/sandbox-contract.js`）：
- `create(spec, { sessionId }) -> SandboxHandle`
- `handle.exec(argv, { cwd, env }) -> duplex stdio`（ACP JSON-RPC 的 stdin/stdout）
- `handle.status() -> { state, limits, violations[] }`
- `handle.destroy()`

备选：直接用各家自家 SDK 类型（agent-sandbox CRD / OpenSandbox / E2B）——否决：会把调用方绑死在一个后端，违背「同一契约两后端」。

### D2 接线点：AcpHarnessAdapter.#start() 的 spawn transport

`agent-runner/harness/acp.js` 的 `#start()` 在 `spawn(command, args, {cwd, env})` 前加一条分支：`spawnSpec.sandbox ? sandbox.exec(...) : spawn(...)`。`spawnSpec.sandbox` 缺省 → 完全走原路径（向后兼容）。

- `facet/cli/facet.js::openAcpSession()`：spawnSpec 增加 `sandbox`（默认由 `FACET_SANDBOX` 决定，`local` 默认开）。
- `agent-runner/harness/registry.js`：组装 ACP spawnSpec 时带 `sandbox`（云端默认 `k8s`）。
- 备选：在 `createSession`/kernel 层做 transport 注入——否决：dsh 与 ACP 都要改、面更大；spawn transport 是两者唯一的公共接缝。

### D3 本地后端：Seatbelt 默认 + sbx microVM 可选

- 默认 `local-seatbelt`：`sandbox-exec -f <生成的 SBPL profile> <command> <args...>`。
  - profile：读 = workspace + 系统工具链必要只读路径（/usr /bin /opt/homebrew 等）；写 = workspace + 临时目录；网络 = 经 sandbox-runtime 风格的本地 proxy 白名单（或先 deny-all，allowlist 由 proxy 判）。
  - 启动 < 1s，零新依赖（`/usr/bin/sandbox-exec` 系统自带）。
  - 参考 Anthropic `sandbox-runtime`（Seatbelt + proxy 的同路线开源实现）的 profile 生成方式。
- 可选加强 `local-sbx`：Docker Sandboxes（`sbx`）每 agent 一个 microVM；`sbx exec -i <sandbox> <acp-cmd>` 直接作为 ACP stdio transport，网络 deny-all + allowlist。需要装 Docker Desktop/sbx（macOS 14+ Apple silicon），本机暂未装 → 作为同接口的第二个 backend，不作为默认。
- 备选：Apple Virtualization microVM 自建 VMM——否决：自研成本高。

### D4 云端后端：k8s agent-sandbox CRD + gVisor RuntimeClass

- 装 SIG Apps 的 agent-sandbox controller（Sandbox / SandboxTemplate / SandboxClaim / SandboxWarmPool）。
- 给 cheap 节点装 gVisor（runsc）并注册 RuntimeClass（k3s containerd 配置改动）；SandboxTemplate 指定 runtimeClassName。
- 每会话：create SandboxClaim（从模板领沙箱，WarmPool 预热）→ exec 经 k8s API stream 挂到 harness stdio（等价 kubectl exec 的 attach 通道）。
- 销毁：会话结束/取消 → delete claim；违规/拒绝事件进审计（tide task_events / runner meter）。
- 备选：OpenSandbox（Apache-2.0，AAIF；同一后端接口可换）——保留为同接口备选；E2B Cloud（SaaS 数据出境）与 E2B 自托管（需 KVM）——不作默认。

### D5 默认开、失败要响

- 本地：`FACET_SANDBOX=local`（默认）；显式 `off` 才能关（命令行/环境变量写明）。
- 云端：agent-runner 部署默认 `sandbox=k8s`；后端不可用/未就绪时 MUST fail-loud（结构化失败），MUST NOT 静默退回宿主直跑。

### D6 conformance 与判红

`scripts/sandbox-conformance.mjs --backend local|k8s`：同一探针组在两端跑——
1. ACP 握手 + 一个 turn（走 sandbox.exec 的 stdio）
2. 文件越界读/写被拒 + workspace 内读写成功
3. 未列 host 被拒 + allowlist host 可连
4. 资源上限（memoryMb / pids）
5. 生命周期（destroy → 0 残留 → 可重建）
6. **关沙箱对照组**：同一越界检查在无沙箱下成功（证明探针能红）

退出码：0 全绿；1 有探针 fail。unknown 不算 pass；后端缺位 = fail，不 skip。

## Risks / Trade-offs

- [Seatbelt 共享内核，不抗内核逃逸] → 高敏场景切 `local-sbx` microVM（同接口）；文档写明强度档位。
- [k3s 节点装 gVisor 要改 containerd 配置，有运维风险] → 先在 cheap 单节点验证 RuntimeClass，再铺开；失败可回退（去掉 RuntimeClass 即回落 runc）。
- [沙箱内工具链（node 等）与宿主不一致] → 云端用镜像预热；本地 Seatbelt 直接读宿主工具链（只读），无此问题。
- [网络 allowlist 覆盖不全把 harness 卡死] → allowlist 由 SandboxSpec 显式声明 + 探针先测 LLM API host；缺省 deny-all 时写明需要哪些 host。
- [sandbox-exec 是 Apple 已标注 deprecated 的旧接口] → 备选后端 sbx 不依赖它；接口不变可切换。

## Migration Plan

- 先落契约 + 本地后端 + 接线（默认沙箱开）→ conformance local 绿；云端后端随后接（controller + runsc 安装、SandboxTemplate、exec 通道）→ conformance k8s 绿。
- 回退：本地 `FACET_SANDBOX=off`、云端部署值 `sandbox=off`（仅限回退窗口，需写明）。

## Open Questions

- 云端 exec 通道的实现选型（k8s API 原生 stream vs 借 kubectl）——实现时按仓库已有 k8s 客户端依赖定。
- WarmPool 的模板镜像里预装哪些 harness（先只装 claude-code 验证，再铺开）。