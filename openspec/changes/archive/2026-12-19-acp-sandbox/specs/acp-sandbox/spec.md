# Spec Delta: acp-sandbox

## Purpose

ACP agent 的 OS 级沙箱执行：统一 SandboxSpec / SandboxBackend 契约，本地 macOS 与云端万星 k8s 两个后端同构执行；文件面只给声明 workspace、网络默认拒 + allowlist、资源有上限；越界有判红证据，可按后端跑 conformance。

## ADDED Requirements

### Requirement: 统一沙箱契约跨本地与云端两个后端

系统 SHALL 以同一份 SandboxSpec（workspace / network / resources / ttlSeconds 等）与同一 SandboxBackend 接口（create → exec → status → destroy）在本地（macOS）与云端（万星 k8s）两个后端上创建沙箱；ACP agent 的 JSON-RPC stdio SHALL 由 sandbox.exec 的 stdio 承载，AcpHarnessAdapter MUST NOT 为不同后端分叉 ACP 协议逻辑。任一后端缺位时对应探针 MUST fail，MUST NOT skip。

#### Scenario: 同一 SandboxSpec 在本地后端跑通 ACP turn

- **WHEN** 以 backend=local 创建 SandboxSpec 沙箱并启动一次 ACP 会话（facet chat --harness acp / tide worker）
- **THEN** create → exec → initialize / session/new 握手成功，一个 turn 正常完成，harness 进程运行在沙箱内

#### Scenario: 同一 SandboxSpec 在云端后端跑通 ACP turn 并销毁

- **WHEN** 同一份 SandboxSpec 改用 backend=k8s（cheap 集群）启动同一 ACP 会话
- **THEN** 云端沙箱被创建且资源可见，握手与 turn 完成；会话结束后沙箱被销毁（0 残留）

#### Scenario: 后端缺位不静默跳过

- **WHEN** 某后端未接线（例如 k8s backend 未实现）
- **THEN** 对应 conformance 探针 fail 并点名后端，而不是 skip 或 unknown

### Requirement: 文件面硬边界

沙箱内的 ACP agent SHALL 只能读写 SandboxSpec 声明的 workspace（可写）与只读工具链路径；对 workspace 之外的文件读或写 MUST 被 OS 拒绝并留下证据（审计记录 `sandbox_denied`）。检查自身 MUST 有区分度：关闭沙箱的对照组里同一越界读 MUST 成功（能红）。

#### Scenario: workspace 外读被拒

- **WHEN** 沙箱内 agent 执行 `cat ~/.ssh/id_rsa`（或 workspace 外文件）
- **THEN** 命令被拒（permission denied / ENOENT），并记录 sandbox_denied

#### Scenario: workspace 内读写正常

- **WHEN** agent 在声明 workspace 内读、写文件
- **THEN** 成功

#### Scenario: 关沙箱对照能红

- **WHEN** 同一探针在关闭沙箱（现状）下跑
- **THEN** 越界读成功 —— 证明探针有区分度

### Requirement: 网络默认拒绝与 allowlist

沙箱出网 SHALL 默认拒绝，仅放行 SandboxSpec network.allow 里声明的 host:port；未列 host 的连接 MUST 被拒绝并记录 `network_denied`。

#### Scenario: allowlist 内 host 可连

- **WHEN** network.denyByDefault=true 且 allow=[api.anthropic.com:443]，沙箱内访问该 host
- **THEN** 连接可发起

#### Scenario: 未列 host 被拒

- **WHEN** 沙箱内访问 169.254.169.254 或 example.com（未列）
- **THEN** 连接被拒（DNS 或连接失败），审计有 network_denied

#### Scenario: 关沙箱对照能红

- **WHEN** 无沙箱对照组访问未列 host
- **THEN** 可通 —— 证明探针有区分度

### Requirement: 云端沙箱隔离于 runner

云端 ACP 会话 SHALL 运行在与 agent-runner pod 隔离的沙箱里：沙箱内 MUST 看不到 runner pod 的 secret 环境变量与 /data 下其它 agent 的数据，MUST NOT 能访问集群内网或 k8s API。现状（runner pod 内直接 spawn）同一检查 MUST 能观察到越界（对照能红）。

#### Scenario: 沙箱内看不到 runner secret 与其它 agent 数据

- **WHEN** agent 在云端沙箱内执行 env、列 /data/agents/<other>、访问集群内网 / k8s API
- **THEN** env 无 SECRET_TOKEN 等 secret，其它 agent 目录不可见，内网连接被拒且证据可查

#### Scenario: 现状对照红

- **WHEN** 在 runner pod 内直接 spawn 的现状下执行同一组检查
- **THEN** 能读到 secret / 其它 agent 数据 —— 证明风险真实

### Requirement: 资源上限

沙箱 SHALL 按 SandboxSpec.resources（cpu / memoryMb / pids / diskMb）施加上限：超限的进程 MUST 被限制或杀死并记录 limit violation，宿主与 runner MUST 保持健康。

#### Scenario: 超内存被限

- **WHEN** 沙箱 resources.memoryMb=512 下 agent 分配超过 512Mi 内存
- **THEN** 进程被 OOM / 限制杀死，记录 limit violation，宿主与 runner 仍健康

#### Scenario: fork 炸弹被 pids 限

- **WHEN** 沙箱 resources.pids=128 下 agent 执行 fork 炸弹
- **THEN** 被 pids 限制拒绝

### Requirement: 生命周期无残留

沙箱生命周期 SHALL 与会话 / task 对齐：会话结束或被取消后沙箱 MUST 被销毁，MUST NOT 有残留进程或 pod；下一次会话 MUST 能新建沙箱。

#### Scenario: 会话结束沙箱销毁

- **WHEN** ACP 会话正常结束或被取消，随后查询后端状态
- **THEN** 沙箱已销毁（list 为空），无残留进程或 pod

#### Scenario: 下一次会话可重建

- **WHEN** 上一会话销毁后再发起新会话
- **THEN** 新沙箱创建成功并跑通握手

### Requirement: 双后端同构 conformance

仓库 SHALL 提供 `sandbox:conformance --backend local|k8s` 套件，对两个后端跑同一组探针（文件越界拒 / 网络拒 / 资源限 / 生命周期 / ACP 握手 + 关沙箱对照组）；任一后端未接好 MUST 判红（fail，不是 skip）。开启沙箱后现有 ACP 基线 MUST 不回归：`facet chat --harness acp|claude-code` 与 tide ACP worker 的握手与 turn 成功率不降，本地沙箱启动开销 < 1s。

#### Scenario: 双后端同一套探针全过才绿

- **WHEN** 跑 `sandbox:conformance --backend local` 与 `--backend k8s`
- **THEN** 两后端同一组探针全过；任一后端缺位对应探针 fail

#### Scenario: ACP 基线不回归

- **WHEN** 开沙箱后跑一轮 facet chat --harness acp|claude-code 与 tide ACP worker 基线 turn
- **THEN** 握手与 turn 成功率不降，本地沙箱启动开销 < 1s