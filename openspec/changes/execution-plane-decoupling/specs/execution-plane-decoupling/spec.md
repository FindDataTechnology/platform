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
- **THEN** 9 条判据全绿：两会话两 Pod/两 endpoint、重复接入幂等且 apply 只有一次、warm 与冷建各自记账、并发到顶拒绝且不建 Pod、沙箱起不来进 failed 且 slot 不泄漏、崩溃恢复换 slot 保 sessionId 且 attempts+1、释放删 Pod 并回 warm/丢弃、按日志重启重建路由、被篡改日志拒绝重建

### Requirement: 集群侧沙箱底座 MUST 实测生效

gVisor RuntimeClass MUST 在实际工作节点上装好并验证：沙箱内 `/proc/version` MUST 显示 gVisor、直连公网 MUST 被 NetworkPolicy 拦、只 MUST 能经 egress-proxy:3128 出网、Pod 内 MUST 无 ServiceAccount token。节点安装 MUST 可重复执行（幂等脚本），`runtime_type` MUST 为 `io.containerd.runsc.v1`，runsc 辅助二进制 MUST 落在 `gvisor-bin/` 子目录。

#### Scenario: A4.2 集群侧一致性验收

- **WHEN** 在每台 `facet.io/gvisor=true` 节点上运行 `bash agent-runner/session-plane/k8s/conformance-sandbox.sh`
- **THEN** 每个节点上的沙箱 Pod 内核指纹都是 gVisor，直连公网 exit=1、走代理 exit=0、SA token absent；退出码 0
