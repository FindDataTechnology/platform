# FACET / 万星 执行面设计 v2 —— 按业界共识重做「云端怎么跑一个 agent」

日期：2026-12-31　状态：设计提案（待拍板 3 项）　对照 v1：`FACET-ACP执行层重构设计-v1.md`

---

## 0. 结论先行

**一句话**：业界在过去两年把「云端跑 agent」收敛成了一个相当稳定的形状，我们 v1 只做对了一半——**镜像拆薄做对了，但调度单元、状态归属、隔离边界、冷启动这四件事还停在「一个 pod 里塞很多会话」的宠物式做法**。这正是 Anthropic 自己复盘过的、必须拆掉的那个结构。

七条业界不变式（第 3 节逐条给证据）：

| # | 不变式 | 我们现状 |
|---|---|---|
| 1 | **会话（session）是调度单元**，不是进程、不是 pod、不是 pod 里的一个端口 | ❌ 一个 `agent-runner` pod 内多会话，每个会话一个端口（8891+） |
| 2 | **大脑（harness）不在沙箱里，或至少不持有凭证**；沙箱是「手」，可丢弃可重建 | ❌ harness 与凭证、用户数据同处一个 pod |
| 3 | **状态三分且外置**：事件日志（append-only）/ 工作区（COW+快照）/ 内存（可选快照） | ⚠️ 工作区做了内容寻址与硬链，但事件日志仍在 pod 内、内存无快照 |
| 4 | **镜像 = 运行时 + 单一 harness；能力 = 带 digest 的可挂载制品** | ✅ P0/P1 已完成（7 个镜像 117–350MB，能力走内容寻址 cache） |
| 5 | **隔离是 RuntimeClass 级的事**（gVisor / Kata / microVM），不是应用层 process-policy | ❌ 生产容器只有 process-policy，无 OS 级沙箱 |
| 6 | **冷启动靠 warm pool + 快照**，不靠「优化镜像拉取速度」 | ❌ 无 warm pool，冷启动 = 调度 + 拉镜像 |
| 7 | **凭证从沙箱外注入**（egress proxy / vault / init 期 wire），沙箱内永远拿不到明文 token | ❌ 无 |

**我们该长成什么样**（第 5 节完整展开）：

```
L4 大脑层    FACET Goal Loop / Work 账本 / 会话事件日志（已在 PG，需外置化到沙箱之外）
L3 适配层    harness 适配（镜像 digest + 入口 + ACP 握手）+ 能力制品（ability bundle，带 digest）
L2 调度层    会话租约 / warm pool / 配额与回压 / 快照存储        ← 现在几乎空白
L1 沙箱层    一会话一 pod（gVisor RuntimeClass）+ 工作区卷 + 按需工具 sidecar
L0 底座      K8s（cheap 集群）+ RuntimeClass + 默认拒绝的 NetworkPolicy + egress proxy
```

**关键判断（我的建议）**：

1. **不要自己写 microVM 运行时**。用 `k8s RuntimeClass` 把隔离下沉：先 gVisor（不需要 KVM、cheap 云主机就能跑），需要更强边界时换 Kata/microVM 而不改上层。这跟 `kubernetes-sigs/agent-sandbox` 的定位一致——它明确只做编排、把隔离委托给 RuntimeClass。
2. **调度内核仍然只有一个**：会话租约、warm pool 认领、配额都挂到 FACET 现有 Goal Loop/Work 账本上，不新造第二套状态机（沿用你定的单一内核原则）。
3. **10 个用户同时用不同 ACP** 的答案不是「一个巨 Pod 装 10 套」，而是「每 harness 一个 warm pool（N 个空槽）+ 会话认领 + 空闲即暂停」。算例见 §5.4。

---

## 1. 业界的隔离阶梯：谁在用哪一层

2026 年一篇系统综述（*Is Serverless a Misfit for Agentic AI?*，ACM）把 60 个 agent 系统按隔离底座做了分类，这张表基本就是行业现状：

| 隔离层 | 边界强度 | 代表产品 | 冷启动量级 |
|---|---|---|---|
| 进程（无隔离） | 无 | Claude Code CLI、Codex CLI、Cursor | 0 |
| OS 沙箱（Seatbelt / bubblewrap / WFP） | 内核策略 | Claude Code 执行沙箱、Codex Cloud(legacy)、Daytona（部分）、Gemini CLI | 毫秒级 |
| 容器（namespace + cgroup） | 共享内核 | GKE Agent Sandbox、k8s agent-sandbox、Modal | 百毫秒–秒 |
| gVisor（用户态内核） | 拦截 syscall | Cloud Run gen1、Copilot agent、Devin、Jules、Manus、Runloop、claude.ai 代码执行 | 百毫秒级 |
| microVM（Firecracker/Kata/Cloud Hypervisor） | 硬件虚拟化 | E2B、AWS AgentCore、Lambda MicroVMs、Vercel Sandbox、Daytona、Fly Sprites、LangSmith Sandboxes、Cloudflare Sandbox(部分) | 60–200ms（从快照） |
| V8 isolate / Wasm | 运行时 | Cloudflare Workers、Nimbus | 微秒–毫秒 |

三条读数：

- **执行 shell 的 coding agent 必须给「完整 OS 沙箱」**，不能给函数沙箱——一条命令可以改任意文件、起任意进程。
- **容器不够**：容器逃逸 = 内核逃逸，宿主与其他租户一起完蛋。多租户 + 模型生成代码的场景，业界要么 gVisor 要么 microVM。
- **OS 沙箱（bubblewrap 那层）是「本地/单用户」的答案，不是「云端多租户」的答案**。Anthropic 自己在 Claude Code 用 srt，在 claude.ai 用 gVisor 容器，在 Claude Cowork 用 sealed VM——**同一家公司按信任边界分了三档**，这是我们最该抄的一张表。

---

## 2. 五个可以直接抄的骨架

### 2.1 E2B / Daytona：一会话一台机器 + 从快照启动 + fork

- E2B：一次会话一个 Firecracker microVM，**从快照启动**（不是冷启动），`pause()` 保留内存与文件，`fork` 可复制运行中的机器；出口默认封死，走 **egress proxy 按策略放行，密钥在代理侧注入**；runtime Apache-2.0，宣称跑过 3B+ 沙箱。
- Daytona：宣称 <90ms 创建；做法是**把配置好的机器快照预先分发到物理机本地盘**，需要时接上 CPU/内存恢复；支持把运行中的机器 fork 成两份并行试；默认三个计时器（空闲 15 分钟停、停 7 天归档、不自动删）。
- 密度直觉：CryoVM（自研 gVisor 方案）实测 6 核机器上 **500 个空闲沙箱**、16 份 fork 共 1.08s、从 S3 恢复 86ms。

**我们取**：快照/warm pool 的思路 + fork（用于并行试错、RL、评测）；**不取**：自建 hypervisor 层。

### 2.2 Cloudflare：Durable Object 当「监督者」，Container 当「手」

- 每个容器绑定一个 Durable Object：**状态、身份、策略、生命周期在 DO 里，Linux 能力在容器里**。容器可以睡，DO 醒着；DO 负责出口请求拦截、运行时选镜像/机型、文件系统快照。
- 重新设计后 median 启动从 4s+ 降到 **648ms**（第三方 benchmark），支持文件系统快照。
- 明确推广 Anthropic 的「**decoupling the brain from the hands**」：agent 循环跑在 DO，容器按需起床。
- 另有一个更激进的实验 `@cloudflare/computer`：文件系统放 SQLite VFS，`exec()` 有两个后端（Worker isolate / 容器），**同一个工具接口跨运行时**。

**我们取**：**「监督者在外、执行者在内」的责任划分**——我们的「监督者」就是 FACET 的 Work 账本 + 事件日志；**不取**：把文件系统搬进 SQLite（我们已经有 PG + 卷）。

### 2.3 Anthropic Managed Agents：三个接口（session / harness / sandbox）

这是目前最值得逐字读的一篇。他们的复盘是：**一开始所有东西都在一个容器里，于是那个容器变成了「宠物」**——死了会话就没了，卡了要人工救，还不能 debug（唯一窗口是 WebSocket 事件流）。拆开后三个接口：

```
hands:    execute(name, input) -> string      // 容器是「牛」，死了当工具调用失败，重试换新的
          provision({resources})              // 标准配方重建
brain:    wake(sessionId) / getSession(id) / emitEvent(id, event)
session:  getEvents(切片)                       // 事件日志在 harness 之外，可回看任意位置
```

四个直接后果：

1. **容器可丢弃**：harness 把容器当工具，失败即重试。
2. **harness 可丢弃**：日志在外部，崩了 `wake()` 重放即可。
3. **凭证与沙箱分离**：Git token 在**沙箱初始化时** clone 并 wire 进 local remote，agent 全程拿不到 token；MCP OAuth 放 vault，走代理。
4. **延迟反而降了**：原来必须先起容器才能推理，拆开后容器按需起，TTFT p50 降约 60%、p95 降 90%+。

**我们取**：这个三接口，**几乎可以照抄成我们的 ACP 契约**（我们已经有 ACP 的 session/new + 事件流，缺的是「容器当牛」和「日志在外」）。

### 2.4 k8s agent-sandbox：把「会话沙箱」变成 K8s 一等公民

- CRD：`Sandbox`（有稳定身份、持久存储、可 pause/resume 的单容器长驻 Pod）+ `SandboxTemplate` + `SandboxWarmPool` + `SandboxClaim`。
- **隔离委托给 RuntimeClass**（gVisor / Kata），自身只是编排器。
- 快照走 GKE Pod Snapshots（内存 + 进程树 + tmpfs），warm pool + 快照 ⇒ 亚秒级拿到新沙箱。
- 一个很实用的机制：`operatingMode` 的 pause/resume **不保留进程与内存、只保留卷**——「turn 边界挂起」把 CPU/内存预留还给调度器（agent 大部分时间在等模型推理）。
- Ray 集成里给出了实测：从 warm pool 认领 0.2s；内存快照 suspend 5.6s / resume 4.3s。

**我们取**：CRD 形态的会话沙箱 + warm pool + 「turn 边界挂起」。**如果我们不想引第三方 CRD，就在 FACET 里用同样语义自建（会话租约表 + Pod 模板 + 认领 API），语义照抄。**

### 2.5 OpenHands：从单体到四包，官方复盘和我们一模一样

- 旧版（V0）：agent 逻辑、评测、应用在一个单体里，**「mandatory sandboxing model」** 成了刚性假设，CLI 本地执行只能特例处理、MCP 与工具重复实现。
- V1 拆四包：`sdk`（Agent/Conversation/LLM/Tool/事件/Workspace 基类）、`tools`、`workspace`（Docker/Remote 实现）、`agent_server`（REST/WS）。**同一份 agent 代码在 Local / Docker / Remote 之间只换 workspace 类型。**
- 企业版架构：`runtime-api` 维护 **warm runtime 池**，**一次会话一个 pod**，会话记录与产物落**对象存储 conversation bucket**，模型调用统一走 LiteLLM proxy。

**我们取**：`workspace` 这个抽象点——我们的「ACP harness 适配层」就是它的 workspace；**要避免**：把「必须沙箱」写成刚性假设，导致本地/单机模式要特例。

---

## 3. 七条不变式（逐条证据）

1. **会话是调度单元。** E2B「一 session 一 microVM」；OpenHands「一 conversation 一 pod」；Cloudflare「一 session 一 DO + 一容器」；k8s agent-sandbox「Sandbox = 单容器长驻 Pod」。
2. **大脑与手分离，手可丢弃。** Anthropic 原文：harness 调容器像调任何工具；容器死了当 tool error 重试。
3. **状态三分外置。** Anthropic：session 不是 context window，是外部 append-only 日志；k8s：卷 + 可选内存快照；OpenHands：conversation bucket。
4. **镜像是运行时载体，能力是可挂载制品。** E2B/Daytona 用 snapshot 组合环境；我们已用内容寻址技能 cache 走对方向，需要把同一机制推广到 ability/MCP/工具。
5. **隔离下沉到 RuntimeClass。** agent-sandbox 明确「只做编排，隔离交给 gVisor/Kata」；ACM 综述的分类表就是这条的行业证据。
6. **冷启动靠 warm pool + 快照。** k8s warm pool 认领 0.2s；Daytona 预分发快照 <90ms；Cloudflare 648ms；对照「冷启动 = 调度 + 拉 5.6GB 镜像」是数量级差距。
7. **凭证不在沙箱里。** Anthropic（init 期 wire + vault 代理）、E2B（egress proxy 注入 secrets）、Cloudflare（Outbound Request Handler 注入凭证）。且都不约而同提到：**沙箱里也必须默认禁网**，否则前面全白做。

外加一条**反面教训**：**宠物式容器是万恶之源**。Anthropic 明说单体容器带来「不能 debug / harness 假设工作住在容器里 / 没有安全边界」三宗罪，并且 harness 里编码的假设会随模型升级过期（他们为 Sonnet 4.5 的 context anxiety 加的 reset，到 Opus 4.5 就成了死重）。

---

## 4. 我们现状 vs 不变式

事实基础（本轮已实测，不粉饰）：

- 旧单体镜像：CI 5.58GB / registry 压缩 1.16GB / pod rootfs ≈4.0GiB；曾因 cheap-5 磁盘不足导致 `agent-runner-serving` **ErrImagePull 38 分钟 0 副本**。
- 拆薄后（本轮 CI 真跑）：base 117.2MB、claude-code 203.2MB、gemini 170.5MB、qwen 347.1MB、opencode 313.7MB（预算 350）、dsh/browser/doc-parse 刚接进矩阵待出数。
- 会话级能力挂载（P1）+ 技能内容寻址 cache（2.5，硬链 + 0444 冻结 + 原子 rename）已上 main；生产 pod 内实测 6/6。
- **生产形态**：一个 `agent-runner-c-*` pod 里多会话，每会话一个端口（`AGENT_RUNNER_PORT_BASE=8891`），home 在 `/data`；`agent-runner-serving` 负责对外。
- **沙箱**：Linux 生产容器上只有 process-policy，**无 OS 级沙箱**。
- `platform` deployment 在同一 pod 里跑 `platform` + `browser-lane`，且 cells 用 dsh。

逐条差距：

| 不变式 | 差距 | 后果（可观察） |
|---|---|---|
| 1 会话是调度单元 | pod 内多会话 + 端口分配 | 一个会话炸掉/占满 CPU 影响同 pod 其他会话；无法按会话限资源；`image-gc` 与 `LEASE_MIN_AGE` 互相打架（拉 5.6GB 的时间 > 租约最小年龄） |
| 2 大脑/手分离 | harness 在 pod 内，凭证与用户数据同处 | 一次 prompt injection 即可读环境；pod 卡住只能人工救（就是 38 分钟 0 副本那类事故） |
| 3 状态三分 | 事件日志在 pod 内 | pod 重建=会话上下文丢失；无法回放/审计 |
| 4 镜像/制品 | ✅ 已达成，但只覆盖 skill，未覆盖 ability/MCP/工具 | 下一步把同一 cache 机制推广 |
| 5 隔离下沉 | 只有 process-policy | 多租户下等于没有边界 |
| 6 warm pool | 无 | 冷启动 = 调度 + 镜像拉取；一旦扩副本就撞磁盘 |
| 7 凭证外置 | 无 | 与 2 同因 |

**所以 v1 的诊断是对的，但只治了「镜像胖」这一个症状；病根是「调度单元错了」。**

---

## 5. FACET 执行面 v2

### 5.1 分层与责任

```
┌──────────────────────────────────────────────────────────────┐
│ L4 大脑 / 账本（FACET 内核，Pod 外）                            │
│  Goal Loop · Work 账本 · 会话事件日志(append-only, PG/对象存储)  │
│  能力解析：ability → bundle(digest) → mount spec                │
├──────────────────────────────────────────────────────────────┤
│ L2 调度层（新增，唯一状态机，挂在 Goal Loop 上）                 │
│  SessionLease（会话租约）· WarmPool（每 harness 一组空槽）       │
│  Quota/Backpressure（per-user CPU·s、并发、磁盘）· Snapshot 索引  │
├──────────────────────────────────────────────────────────────┤
│ L3 适配层（进程内，薄）                                         │
│  HarnessAdapter: image digest + entrypoint + ACP handshake      │
│  AbilityMount: bundle 落到 workspace，内容寻址、只读冻结          │
├──────────────────────────────────────────────────────────────┤
│ L1 沙箱层（一会话一 Pod）                                       │
│  container: harness-runner   (ACP 进程，无凭证)                  │
│  sidecar(按需): tool-browser / tool-doc-parse / dsh             │
│  volume: workspace (COW) + exports(技能/ability cache, 只读)     │
├──────────────────────────────────────────────────────────────┤
│ L0 底座                                                        │
│  K8s(cheap) · RuntimeClass=gvisor · NetworkPolicy 默认拒绝       │
│  egress-proxy（域名白名单 + 凭证注入）· 镜像预热(DaemonSet)       │
└──────────────────────────────────────────────────────────────┘
```

对照现有一句话：**把「一个 agent-runner pod 内多会话」改成「一会话一 pod」，把「会话状态」从 pod 搬到 L4，把「隔离」从应用层搬到 L0 的 RuntimeClass，中间补一层 L2 调度。**

### 5.2 三个契约（照抄 Anthropic/agent-sandbox 的形状）

```js
// 手：容器当牛
sandbox.provision({ harness, abilityBundle, workspaceRef, limits }) -> { sandboxId, endpoint }
sandbox.exec(sandboxId, { name, input }) -> string          // 失败即 tool error，可重试换新沙箱
sandbox.suspend(sandboxId, { snapshotMemory: false })       // turn 边界挂起，归还 CPU/内存
sandbox.release(sandboxId)

// 大脑：可重启
session.wake(sessionId) -> { events, lastSeq }
session.emit(sessionId, event)
session.events(sessionId, { from, to })                      // 位置切片，压缩只在视图层做

// 能力：制品而不是镜像层
ability.resolve(abilityId, version) -> { digest, files, entrypoints, policy }
```

三条硬约束：

- **沙箱内不出现明文凭证**。Git 走 init 期 clone + wire remote；模型与 MCP 调用走 egress-proxy（代理侧注入 token）。沙箱默认 `NetworkPolicy` 拒全部出站，只放代理端口。
- **能力制品只读挂载**（0444 + 内容寻址，已实现），同一 digest 跨会话共享 inode，写时复制到会话私有层。
- **事件日志是唯一真相**。沙箱里的 workspace 是「可丢弃的物料」，会话恢复只依赖 L4 日志 + workspace 快照。

### 5.3 会话生命周期状态机

```
created ──claim(warm slot)──▶ running ──idle>N 秒──▶ parked(卷保留, 内存可选快照)
   │                            │                        │
   │                            ├─turn 边界 suspend ─────▶ parked(turn)
   │                            ├─crash ──▶ reschedule（同一 sessionId，新沙箱）
   └─cancel ──▶ released        └─done ──▶ released（保留产物到对象存储）
```

- `parked` 是省钱的关键位：agent 大部分墙钟时间在等模型，把 CPU/内存预留还给调度器（这正是 agent-sandbox 用 `operatingMode` 做的事）。
- `crash → reschedule` 不是「救容器」，而是「换容器 + 重放日志」——宠物变牛。

### 5.4 10 个用户同时用不同 ACP 怎么办（算例）

用户 A 用 claude-code、B 用 gemini、C 用 qwen、D 用 opencode、E 用 dsh……如果按「每 harness 一个常驻 runner」做，槽位会是 `harness 数 × 每 harness 并发`，浪费巨大。正确做法：

```
WarmPool(claude-code) = 2    WarmPool(gemini) = 1
WarmPool(qwen)        = 1    WarmPool(opencode) = 1
WarmPool(dsh)         = 1    (+ 溢出：冷建，代价 = 调度 + 首拉镜像)
```

- 一次 claim 命中空槽 ⇒ 亚秒级；池空 ⇒ 冷建（此时才付镜像拉取），并把这次冷建的耗时记进指标，用来调池大小。
- 池大小不是拍脑袋：`poolSize = max(0, P95 并发 − 可接受冷建比例的余量)`，用实测的 claim/冷建耗时与拒绝率回归调整。
- 关键点：**10 个用户 ≠ 10 个进程/10 个 pod 常驻**，也**不是 1 个 pod 装 10 套**；是「按 harness 分池 + 按会话认领 + 按空闲挂起」。

### 5.5 资源与成本模型（必须写进设计的三条护栏）

1. **镜像拉取与磁盘**：`image-gc` 必须感知「有 Pending pod 就跳过回收」，否则会重演 ErrImagePull 38 分钟；`LEASE_MIN_AGE` 必须 ≥ 单镜像最坏拉取时长（现在 5.6GB 时代这个不等式是反的，拆薄后单个 350MB 才有机会成立）。
2. **单会话资源档**：至少三档 `small(0.5C/1G) / standard(1C/2G) / heavy(2C/4G + browser sidecar)`，按 harness 与任务类型选，写进 `SandboxTemplate`。
3. **per-user 配额与回压**：并发会话数、CPU·秒/日、磁盘 GiB。超限返回可解释错误，不排队到超时——这是多租户下唯一能防「一个用户拖垮所有人」的手段。

---

## 6. 安全模型（三层，缺一即失效）

| 层 | 机制 | 我们落地 |
|---|---|---|
| 内核边界 | RuntimeClass = gVisor（后续可换 Kata/microVM） | L0，需在 cheap 集群装 runsc 并建 RuntimeClass |
| 网络边界 | 默认拒绝 + egress-proxy 白名单 + 凭证注入 | L0 + proxy 服务；沙箱只允许出到代理 |
| 数据边界 | 凭证不进沙箱；能力制品只读；workspace 私有 | L3/L4；已在技能 cache 上做过 0444 冻结与硬链隔离 |

反例对齐：Anthropic 在 claude.ai 用 gVisor、Claude Code 用 OS 沙箱、Claude Cowork 用 sealed VM；**我们云端多租户起点必须≥ gVisor**，否则 §4 的第 5 条永远补不上。

---

## 7. 迁移路线（按 Tide 车道切，不一次性大爆炸）

| 阶段 | 内容 | 验收（必须真跑） |
|---|---|---|
| **P2′ 沙箱底座** | cheap 集群装 gVisor + RuntimeClass；`NetworkPolicy` 默认拒绝；egress-proxy MVP；一会话一 pod 的 `SandboxTemplate` | 在集群里跑一个真实 ACP 会话，`runsc` 生效（`/proc/version` 与 dmesg 可证），出站只有代理可达 |
| **P3′ 会话调度** | SessionLease + WarmPool + claim API（可先用自建 CRD/表，语义照抄 agent-sandbox）；turn 边界 suspend | 10 并发 × 3 种 harness：claim p95 < 1.5s，冷建 p95 记录在案；无端口冲突（不再需要 8891+ 端口段） |
| **P4′ 状态外置** | 事件日志移出 pod（PG append-only）+ workspace 卷 + 产物入对象存储；`wake(session)` 重放 | 杀掉沙箱 mid-turn，新沙箱 `wake()` 后事件连续、工具状态一致 |
| **P5′ 配额与护栏** | per-user 配额/回压；image-gc Pending 保护；lease 与拉取时长不等式 | 故意打满配额与磁盘，验证「可解释拒绝」而不是雪崩 |

P0/P1（镜像拆薄、能力制品挂载）已完成，保持不动；**v1 的 5.6GB 问题由 P0 解决，v1 没解决的是 P2′–P5′。**

### 明确不做（防止过度设计）

- ❌ 不自己实现 Firecracker/Kata 编排（用 RuntimeClass 与现成 CRD）。
- ❌ 不把文件系统搬进 SQLite/用户态（我们有 PG + 卷，够用）。
- ❌ 不为「本地/单机」写第二套沙箱（照 OpenHands 的教训：workspace 抽象 + 可选沙箱，不把「必须沙箱」写成刚性假设）。
- ❌ 不追求「fork 运行中机器」这种高级能力，直到有并行试错/RL 的真实需求（Cloudflare/agent-sandbox 都还在 beta）。

---

## 8. 待你拍板的三件事

1. **隔离档位**：先 gVisor（便宜、cheap 集群可上、无需 KVM）还是直接 Kata/microVM（更强但要裸金属/嵌套虚拟化）？我建议 **gVisor 先行，RuntimeClass 留切换口**。
2. **沙箱编排**：直接引 `kubernetes-sigs/agent-sandbox` CRD，还是在 FACET 内自建同语义的租约+认领（我倾向自建，避免第三方 CRD 成为生产依赖，但语义照抄）。
3. **事件日志归属**：进 FACET 现有 PG（append-only 表 + 分区），还是走对象存储（对象存储更省，但查询/切片要多一层）。

---

## 参考来源

- Anthropic, *Scaling Managed Agents: Decoupling the brain from the hands* — https://www.anthropic.com/engineering/managed-agents
- Anthropic, *How we contain Claude across products*（三档隔离对照）— https://www.anthropic.com/engineering/how-we-contain-claude
- Anthropic, *Making Claude Code safer with sandboxing*；`anthropics/sandbox-runtime` — https://www.anthropic.com/research/claude-code-sandboxing ｜ https://github.com/anthropics/sandbox-runtime
- Cloudflare, *Containers, rebuilt to scale agent sandboxes* — https://blog.cloudflare.com/faster-agent-sandboxes
- Cloudflare, *@cloudflare/computer*（工作区 + 双运行时）— https://blog.cloudflare.com/zh-cn/cloudflare-computer/
- Cloudflare, Sandbox for Agents 文档 — https://developers.cloudflare.com/agents/tools/sandbox/
- kubernetes-sigs/agent-sandbox（Sandbox / Template / WarmPool / Claim，隔离委托 RuntimeClass）— https://github.com/kubernetes-sigs/agent-sandbox ｜ https://agent-sandbox.sigs.k8s.io/
- Agent Sandbox 快照与 suspend/resume — https://agent-sandbox.sigs.k8s.io/docs/sandbox/snapshots/ ｜ https://docs.ray.io/en/master/kuberay/examples/rayjob-agent-sandbox.html
- E2B（microVM per session、从快照启动、egress proxy）— https://e2b.dev/ ｜ https://github.com/e2b-dev/runtime
- Daytona（<90ms、预分发快照、fork）— https://www.daytona.com/linux ｜ https://fly.io/learn/fly-vs-daytona/
- OpenHands（runtime-api warm pool、一会话一 pod、四包重构）— https://docs.openhands.dev/enterprise/architecture ｜ https://arxiv.org/pdf/2511.03690
- *Is Serverless a Misfit for Agentic AI?*（60 个 agent 系统的隔离底座分类表）— https://dl.acm.org/doi/pdf/10.1145/3861043.3861050
- AgentENV（Moonshot）：state elasticity、增量分层内存/磁盘、8.2–42× 吞吐、6× 内存超售 — https://arxiv.org/pdf/2612.35218
- CryoVM：500 空闲沙箱/6 核、resume 86ms、fork 16 份 1.08s — https://byte-the-code.hashnode.dev/cryovm-building-a-computer-for-ai-agents-that-sleeps-wakes-and-forks
- *Filesystems for AI Agents*（COW / delta / tombstone 的存储共识）— https://arxiv.org/pdf/2612.31379
