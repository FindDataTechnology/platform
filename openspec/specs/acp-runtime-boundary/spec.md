# acp-runtime-boundary Specification

## Purpose
TBD - created by archiving change harden-acp-runtime-boundary. Update Purpose after archive.

## Requirements

### Requirement: 沙箱写面只放行任务目录与 harness 运行态

ACP 子进程在 macOS/Linux/Windows 上由 `@anthropic-ai/sandbox-runtime`（srt 0.0.84）包裹时，写操作 SHALL 只允许落在任务 cwd、临时目录与 harness 运行态必需目录；harness 配置文件与用户工作区 SHALL 被显式拒绝，即使其父目录在放行列表内。

#### Scenario: 改写 harness 配置被拒绝

- **GIVEN** 一次带默认边界的 ACP 会话（cwd 为任务工作区）
- **WHEN** agent 尝试写入 `~/.claude/settings.json` 或 `~/.codex/config.toml`
- **THEN** 写入以 `Operation not permitted` 失败，进程不退出、回合可继续

#### Scenario: 写用户工作区被拒绝

- **WHEN** agent 尝试写入 `~/Doubao/**` 或 `$HOME/<任意非放行文件>`
- **THEN** 写入失败；写任务 cwd 与 `$TMPDIR` 仍成功

### Requirement: 交互车道与工作车道使用同一边界语义

`facet chat` 打开的 ACP 会话 SHALL 与 `facet work` 一样受沙箱约束；只有显式 `FACET_SANDBOX_DEFAULT=off` 或 `FACET_SANDBOX_OS=0` 才降级，且降级 SHALL 在回执中标注 `policy-only`。

#### Scenario: chat 未显式传参仍有沙箱

- **GIVEN** 调用方未向 `openAcpSession` 传 `sandbox`
- **WHEN** 会话在 macOS 上建立
- **THEN** spawn 规格的 `enforcement.backend` 为 `darwin:srt`（Linux `linux:srt`、Windows `win32:srt`），命令经 srt CLI 或 macOS direct-network launcher 包装；macOS doubao 会话的 `enforcement.network` 如实标为 `srt-filesystem-only-unrestricted-network`

### Requirement: 无法强制时显式失败

当 `FACET_SANDBOX_REQUIRE=1` 且平台无 OS 级后端时，SHALL 返回 `SANDBOX_UNAVAILABLE` 并不启动子进程；不得以 `process-policy` 冒充强制。

#### Scenario: Linux 上要求 OS 沙箱即失败

- **GIVEN** `platform=linux` 且 `FACET_SANDBOX_REQUIRE=1`
- **WHEN** 构造 spawn 规格
- **THEN** 抛出 `SANDBOX_UNAVAILABLE`，`code` 为该值，消息含 platform 与 backend

### Requirement: 上下文落位不得静默成功

当部署声明了 persona 或 skills 而目标 harness 无原生落位时，materializer SHALL 默认拒绝（`CONTEXT_LANDING_UNSUPPORTED`）；只有 `FACET_CONTEXT_LANDING=degrade` 才允许降级，且回执 MUST 记录 `contextLanding: degraded` 与逐项 unmapped 原因。

#### Scenario: doubao 部署声明岗位人设被拒绝

- **GIVEN** 部署描述含 persona 与两个 skills，harness 为 `doubao`
- **WHEN** `materializeAcpWorkspace` 执行
- **THEN** 抛出 `CONTEXT_LANDING_UNSUPPORTED`，错误体列出缺失部分与降级开关
