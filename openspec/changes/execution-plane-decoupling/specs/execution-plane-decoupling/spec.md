# execution-plane-decoupling Specification

## Purpose

万星运行时执行面的前两刀重构（`us-wxr-exec-plane-decouple`）：运行时镜像按 harness 拆薄并有体积预算闸门（P0）；能力（skills/上下文/工具声明）按 digest 在会话边界挂到已在运转的 ACP 进程上，同一进程不重启即可服务挂不同 ability 的多个会话（P1）。

## ADDED Requirements

### Requirement: 同一常驻 ACP 进程内多会话各挂各的 ability

在 `AGENT_RUNNER_SESSION_ABILITY=1` 时，ACP 会话打开时 MUST 由 Overlay Loader 在会话级目录 `/data/sessions/<session_id>/` 组装该会话的 ability（skills 只读硬链自内容寻址缓存、`.facet-skills.json` 写 `{name,digest}`、`.mcp.json` 由 manifest 生成、`CLAUDE.md` 合成），并以该会话 cwd 调 `session/new`。同一 ACP 适配器进程（pid 不变）内先后打开挂 `ability digest A` 与 `ability digest B` 的两个会话时，两会话 MUST 各自看到对应 skills 且 digest 匹配；digest 不匹配或内容缺失 MUST 显式报错而非回落空 skills。会话关闭后 MUST 清理会话目录且保留共享缓存。开关关闭时 MUST 逐字节保持旧路径（cold-start 物化 `<key>/.claude/skills`）。

#### Scenario: A1 同 pid 两个会话挂两个 ability digest

- **WHEN** 在同一个常驻 ACP 适配器进程内依次 `open(session-1, digestA)` 与 `open(session-2, digestB)` 并各跑一个 turn
- **THEN** 进程 pid 两次相同；`/data/sessions/session-1/.facet-skills.json` 与 `/data/sessions/session-2/.facet-skills.json` 分别匹配 digestA / digestB，各自落盘的 SKILL.md 内容对应；`.facet-context-surface.json` skills 段 `status:"landed"`；关闭后两会话目录被清理、缓存仍在

### Requirement: 运行时镜像按 harness 拆薄并受体积预算约束

镜像构建 MUST 产出彼此独立的 `base-runtime`、`runtime-acp-claude-code`、`runtime-acp-opencode`、`runtime-dsh`、`tool-browser`、`tool-doc-parse`、`platform-api`；每个 harness 运行时镜像 MUST 只含本 harness 的依赖（不含其它 harness SDK、不含 Playwright/Chromium、不含 OCR/ASR 依赖）；`tool-browser` MUST 只含单份 Chromium。`scripts/image-size-budget.mjs` MUST 对照预算表（base ≤200MB、claude-code ≤450MB、opencode ≤350MB、dsh ≤550MB、browser ≤450MB、doc-parse ≤250MB、platform-api ≤350MB）判定，超阈或缺读数 MUST 非零退出并点名。

#### Scenario: A2 镜像拆薄与体积预算闸门

- **WHEN** 构建 harness 运行时镜像并运行体积预算闸门
- **THEN** 每个镜像压缩体积不超过对应预算；claude-code 运行时镜像内不含 `@google`/`@qwen-code`/`@oven`、不含 `ms-playwright`、不含 `tesseract.js-core`；闸门对超阈与缺读数均非零退出

### Requirement: 会话是执行面的调度单元（一会话一租约）

执行面 MUST 以会话为调度单元：一次会话一条租约，一条租约任一时刻至多占用一个沙箱 slot；`park → resume` MAY 换新 slot（沙箱可丢弃），但 `sessionId` MUST 不变；崩溃重调度 MUST 保留 `sessionId` 并递增 `attempts`；任一 slot MUST 只服务一个会话。warm pool MUST 按 harness 分池并记账 warm 命中与冷建次数，池空时冷建而不得让会话挂死。

#### Scenario: A3.1 租约与 warm pool 契约

- **WHEN** 运行 `node scripts/test-session-plane.mjs`
- **THEN** 租约状态机全绿（终态不可复活、同会话并行占两个 slot 抛 `ALREADY_ACTIVE`、重调度换 slot 保 sessionId、attempts+1）；warm pool 全绿（一 slot 一会话、重复认领 `session-already-claimed`、释放按 target 保留或丢弃、`plan` 夹取、容量到顶拒绝）

### Requirement: 沙箱规格与出口默认拒绝

沙箱 Pod 规格 MUST 通过 `assertSandboxSpec`：显式 `runtimeClassName`（gvisor/kata）、镜像按 digest 钉住、禁 `hostPort/hostNetwork/hostPID`、禁挂 ServiceAccount token、`harness-runner` 只读根文件系统、所有容器 `allowPrivilegeEscalation=false` 且 `drop: [ALL]`、环境变量 MUST NOT 含凭证。出口 MUST 默认拒绝，只放 DNS 与 egress-proxy。

#### Scenario: A3.2 沙箱边界断言

- **WHEN** 用合规参数构建沙箱 spec，再逐项破坏（去 RuntimeClass、加 hostPort、塞明文 token、清空 drop、去 digest、加 sidecar）
- **THEN** 合规 spec 的违反项为 0；破坏后分别命中 `NO_RUNTIME_CLASS/HOST_PORT/SECRET_ENV/SECRET_VALUE/CAPS/UNPINNED_IMAGE`；`buildNetworkPolicy` 的 egress 只含 53 与 3128，ingress 只含 gateway:8891

### Requirement: 会话日志外置与配额回压

会话事件日志 MUST 为 append-only 并带哈希链：`verify` MUST 能定位被篡改的条目，`wake` MUST 能重放出工具调用序列。配额超限 MUST 显式拒绝并给出可解释 reason（`concurrent-limit`/`cpu-seconds-exhausted`/`disk-limit`/`cluster-capacity`），MUST NOT 排队到超时。镜像回收 MUST 在存在 Pending pod 时跳过，且 `LEASE_MIN_AGE` MUST ≥ 最坏拉取时长 × 1.5。

#### Scenario: A3.3 日志、配额与回收护栏

- **WHEN** 追加事件后改写其中一条 payload，再跑一次配额与回收判定
- **THEN** `verify` 报 `content-tampered` 并给出 brokenAt；`replay` 与改写前一致；并发/CPU·秒/磁盘三种超限各自返回对应 reason；有 Pending 或租约最小年龄不足时回收被拒并给出 `minRequiredSec`

### Requirement: 会话接入按 sessionId 路由，一会话一沙箱 Pod

执行面 MUST 提供一个会话接入层：`admit({sessionId,userId,harness})` MUST 幂等（同一会话重复接入返回既有入口，不建第二个 Pod），MUST 在配额超限时显式拒绝且不建 Pod，MUST 在沙箱未就绪时把会话置失败态并释放 slot；`route(sessionId)` MUST 是唯一对外入口来源（MUST NOT 按端口号分配），未知会话 MUST 返回 null 而不是假入口；沙箱崩溃 `recover(sessionId)` MUST 保留 sessionId、换新 slot、递增 attempts、删掉旧 Pod；`release(sessionId)` MUST 删除 Pod 并按池 target 回 warm 或丢弃。进程重启后 MUST 能仅凭 append-only 会话日志重建会话表与路由，哈希链不通过时 MUST 拒绝重建。

#### Scenario: A4.1 接入与路由的离线契约

- **WHEN** 运行 `node scripts/test-session-supervisor.mjs`（假 k8s 端口）
- **THEN** 11 条判据全绿：两会话两 Pod/两 endpoint、重复接入幂等且 apply 只有一次、warm 与冷建各自记账、并发到顶拒绝且不建 Pod、沙箱起不来进 failed 且 slot 不泄漏、崩溃恢复换 slot 保 sessionId 且 attempts+1、释放删 Pod 并回 warm/丢弃、按日志重启重建路由、被篡改日志拒绝重建

### Requirement: warm 池预建真沙箱与沙箱内单会话 runner

warm 槽位 MUST 是已跑起来的沙箱 Pod（不是池账逻辑槽）：沙箱内运行只依赖 node 标准库的 `session-runner`，出生 MUST 未绑定（`/healthz` 报 `bound=false`、`FACET_SESSION_ID` 为空、无 `facet.io/session`/`facet.io/user` 标签；`assertSandboxSpec` 对预先挂会话标签的 warm 沙箱报 `WARM_HAS_SESSION`）。绑定走 `POST /bind {sessionId,userId,harness}`：同会话 MUST 幂等、异会话 MUST `409 ALREADY_BOUND` 且不改原绑定、harness 不符 MUST `409 HARNESS_MISMATCH`。`POST /turn` 未绑 MUST `409 NOT_BOUND`，未接 harness MUST `501 NO_HARNESS`（MUST NOT 伪造成功）。

#### Scenario: A5.1 warm 池认领与回收直连真沙箱

- **WHEN** 运行 `node scripts/test-session-runner.mjs` 与 `node scripts/test-session-supervisor.mjs`
- **THEN** runner 8 条全绿（warm 出生未绑且 `/turn` 409、`/bind` 幂等与异会话 409、harness 不符拒、`/unbind` 轮转、无 harness 501 与接 turnImpl 后 200、冷建出生即绑、真进程入口、ConfigMap 符号链接入口）；接入层 11 条全绿（warm 认领不新建 Pod、release 退回 warm 且真解绑、下一会话命中同一 Pod、坏 warm 沙箱被删并回落冷建）

### Requirement: warm 认领与回收的调度语义

`admit` MUST 优先认领 warm 沙箱，且 MUST 由沙箱自己 `/bind` 回 200 才算命中；认领失败的沙箱 MUST 被删除并回落冷建，MUST NOT 当作 warm 命中。池按 target 仍需 warm 槽位时，`release` MUST `POST /unbind` 并把沙箱退回 warm 池（不删 Pod），下一次 `admit` MUST 命中同一个 Pod 且零冷启；`route(sessionId)` MUST 在释放后立即失效。冷建沙箱 MUST 出生即绑定真 sessionId（不是 Pod 名）。

#### Scenario: A5.2 真集群 warm 池冒烟

- **WHEN** 在 cheap 集群运行 `node scripts/session-warm-pool-smoke.mjs`
- **THEN** 预建 warm 沙箱在 gVisor 上就绪且 `/healthz bound=false`；会话 A 命中该 Pod（`warmHit=true`、`coldStart=false`、`/healthz sessionId=A`、标签改为 A）；会话 B 冷建且出生即绑真 sessionId；释放 A 后 `kept=warm-pod`、`/healthz` 回到 `bound=false`；会话 C 命中同一个 Pod（零冷启）

### Requirement: 集群侧沙箱底座 MUST 实测生效

gVisor RuntimeClass MUST 在实际工作节点上装好并验证：沙箱内 `/proc/version` MUST 显示 gVisor、直连公网 MUST 被 NetworkPolicy 拦、只 MUST 能经 egress-proxy:3128 出网、Pod 内 MUST 无 ServiceAccount token。节点安装 MUST 可重复执行（幂等脚本），`runtime_type` MUST 为 `io.containerd.runsc.v1`，runsc 辅助二进制 MUST 落在 `gvisor-bin/` 子目录。

#### Scenario: A4.2 集群侧一致性验收

- **WHEN** 在每台 `facet.io/gvisor=true` 节点上运行 `bash agent-runner/session-plane/k8s/conformance-sandbox.sh`
- **THEN** 每个节点上的沙箱 Pod 内核指纹都是 gVisor，直连公网 exit=1、走代理 exit=0、SA token absent；退出码 0

### Requirement: 沙箱内执行体真跑一轮

沙箱内 MUST 有能真跑一轮的执行体：配置了 `FACET_SESSION_TURN_CMD`（JSON argv，只来自镜像/部署环境，MUST NOT 来自请求体）时 `execReady=true`，`POST /turn` MUST 把 prompt 交给该命令并以其 stdout 文本作答；命令不报 token 时 `usage` MUST 为 `null`（MUST NOT 记 0）。没配执行体 MUST `501 NO_HARNESS`，未绑定 MUST `409 NOT_BOUND`。

#### Scenario: A6.1 执行体真跑一轮与失败面

- **WHEN** 运行 `node scripts/test-session-runner.mjs`
- **THEN** 全绿：执行体真起进程跑完一轮（输出即答案、`usage:null`、轮次计数落回沙箱）；空输出/非零退出/超预算各自对应状态码与错误码且带 stderr；`FACET_SESSION_TURN_CMD` 真进程入口出生即 `execReady`

### Requirement: 沙箱的单轮与中止纪律

同一沙箱同时 MUST 只跑一轮：并发第二轮 MUST `409 TURN_IN_PROGRESS`（MUST NOT 偷偷排队把延迟藏起来）。失败面 MUST 可判因：空输出 `502 HARNESS_EMPTY`、非零退出 `502 HARNESS_FAILED`（带 stderr 尾巴）、超预算 `504 HARNESS_TIMEOUT`。`POST /cancel` MUST 中止进行中的一轮并回 `stopped: cancelled|not-running`，被中止的一轮 MUST 以 `200 {cancelled:true}` 收尾且不增加 `turns`。

#### Scenario: A6.2 并发与中止

- **WHEN** 对同一沙箱并发两轮，再对它 `/cancel`
- **THEN** 第二轮 `409 TURN_IN_PROGRESS`、第一轮照常 200；`/cancel` 后该轮 `cancelled:true`、`output` 为 null、`/healthz turning=false` 且 `turns` 不增加

### Requirement: manager 按 sessionId 把轮次交给会话沙箱

`manager.turn` MUST 在 `config.sessionPlane` 命中（`AGENT_RUNNER_SESSION_PLANE=1` + harness 名单 + digest 镜像三样齐备）时把该轮交给这个 `sessionId` 的沙箱，MUST NOT 再为它 spawn 本地 child；composition、凭证、披露闸、计量与事件 MUST 仍在本进程发生。开关关闭或 harness 不在名单时 MUST 逐字节保持旧路径。

#### Scenario: A6.3 manager 级接线

- **WHEN** 运行 `node scripts/test-session-serving-bridge.mjs`
- **THEN** 命中名单时 manager 的 turn 由沙箱作答且本地 `spawn` 次数为 0、健康面标 `plane: session-sandbox`；不在名单时仍走本地路径

### Requirement: 会话面的复用、重建与硬失败纪律

会话面 MUST 只凭沙箱自己的 `/healthz`（`bound=true` 且 `sessionId` 相符）复用沙箱，MUST NOT 凭池账推断；沙箱把会话丢了（`409 NOT_BOUND`）MUST 重建一次再跑，MUST NOT 无限重试；`501 NO_HARNESS` MUST 作为硬失败上报（`-32003`），MUST NOT 落回本地 child 伪装成功；同一会话并发轮次 MUST 串行（不同会话互不影响）；进程退出 MUST `releaseAll` 交回名下沙箱。

#### Scenario: A6.4 复用、重建与交回

- **WHEN** 运行 `node scripts/test-session-serving-bridge.mjs`
- **THEN** 全绿：同会话只 admit 一次、不同会话各有沙箱；沙箱作证不符则重新 admit；`501` → `-32003`；同会话两轮串行；`releaseAll` 交回全部会话
