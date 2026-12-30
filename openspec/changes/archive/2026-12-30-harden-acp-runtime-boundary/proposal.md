---
lane: deep
stories: [us-collab-runtime-enforcement-closure, us-collab-capability-runtime]
domain: facet
flow_template: tide-simple
---

# Proposal：ACP 运行时边界的真实收窄与上下文落位的诚实闭环

## Why（推进哪条目标契约、哪个 milestone、为什么现在）

`us-collab-runtime-enforcement-closure` 已把 **写入面** 的沙箱从声明变成 `sandbox-exec` 真实强制（2026-12-26 落地，`harness_runtime_assemblies` 已有 123 条带 `backend: darwin:sandbox-exec` 的装配记录）。但真实使用面暴露三类缺口，使这条故事名不副实：

1. **写白名单把 agent 自己的配置和用户工作区放了进去**：`~/.claude`、`~/.codex`、`~/.config`、`~/Doubao`、`~/DoubaoWork` 都在可写根里（实测 `~/.claude/sbx-probe.json` 与 `~/Doubao/sbx-probe-escape.txt` 均写入成功）。agent 可改写自己的 harness 配置与 hooks，绕过权限、把后续会话变成任意代码执行；也可写用户工作目录，"task-cwd-only" 在事实上不成立。
2. **沙箱只覆盖 work/capset 一条车道**：`facet chat` 的 `openAcpSession` 调用点不传 `sandbox`（`facet/cli/facet.js:8853`），交互会话裸跑；卡没带 capabilitySet 时同样不传。
3. **上下文落位静默失败**：`agent-runner` 对 `doubao`/`kimi` 的部署只写回执 `instructions:unmapped / skills:unmapped`，进程照常起来、岗位人设与技能一个都没落进去，`MEMORY_DISCIPLINE` 也随 persona 文件一起丢失（实测四 harness 落位矩阵）。调用方看到"部署成功"，agent 实际是裸的。

这三条都属于同一条故事的"强制执行"语义缺口：**边界要么真强制执行，要么显式拒绝，不允许静默降级后照常对外声明成功**。修复它们不新增能力层，只让已有声明兑现。

世界级判据（benchmark）：前沿基线是"agent 沙箱默认拒绝写、只放行任务目录，且任何无法强制执行的能力装配在部署期 fail-closed"（同类产品中 Claude Code 的 sandbox 模式、Codex 的 workspace-write 默认）。当前 gap：写面 6 个越界根 + 2 条车道未覆盖 + 落位静默降级。lead_criterion：越界写全部拒（含 agent 自身配置与用户工作区）、chat 车道同样受沙箱、无法落位的 harness 部署直接失败并给出结构化错误码，三项均由探针在真实二进制上判红转绿。

## 范围

- `lib/runtime-sandbox.js`：写白名单收窄为「任务 cwd + tmp + harness 运行态必需目录」，对 harness 配置文件、用户工作区追加显式 deny；新增 `reads` / `network` 的诚实标注；新增 `requireOsSandbox` 选项与 `SANDBOX_UNAVAILABLE` 结构化拒绝。
- `facet/cli/facet.js`：`openAcpSession` 在未显式传 sandbox 时使用默认边界（chat 车道同样受沙箱）；默认边界由 `FACET_SANDBOX_DEFAULT` 控制，`FACET_SANDBOX_OS=0` 仍可显式关闭并如实标注 `policy-only`。
- `agent-runner/compose-acp.js` + `lib/harness-catalog.js`：`acpLandingFor` 区分"未声明落位"与"这不支持落位"；有 persona/skills 声明但无落位时 `fail-closed`（`CONTEXT_LANDING_UNSUPPORTED`），`FACET_CONTEXT_LANDING=degrade` 才允许旧行为并写回执。
- 探针 `scripts/probe-acp-boundary-closure.mjs`：用真实代码路径跑越界写、配置改写、chat 默认沙箱、落位拒绝四组断言。
- 测试 `test/runtime-boundary-closure.test.mjs`：纯策略断言（不依赖网络/模型）。

## 不在本 change 范围

- 不做读面与网络的 OS 级隔离（读/网络仍不在本层强制，但必须**如实标注**而不是沉默）。
- 不新增 Linux/容器内的 OS 沙箱后端（非 darwin 仍降级为 `policy-only`，但 `requireOsSandbox` 打开时显式失败）。
- 不改 runner 侧权限默认值（`AGENT_RUNNER_ACP_PERMISSION`）。
- 不补 doubao/kimi 的具体落位文件名（需真实二进制实证，另卡 env-gated 处理）；本 change 只保证"不落位就不许静默成功"。

## Stories

- `us-collab-runtime-enforcement-closure`
- `us-collab-capability-runtime`

## 验收目标

四组行为在真实代码路径上由红转绿：

1. 沙箱内写 `~/.claude/settings.json`、`~/.codex/config.toml`、`~/Doubao/**`、`$HOME/**` 全部拒绝；写 cwd 与 `$TMPDIR` 成功。
2. `facet chat` 不传 sandbox 时，spawn 规格仍带 `sandbox-exec` 包装（探针断言 `enforcement.backend`）。
3. `requireOsSandbox=1` 且平台无 `sandbox-exec` 时返回 `SANDBOX_UNAVAILABLE`，不起进程。
4. 部署 `doubao` 且声明 persona+skills 时抛 `CONTEXT_LANDING_UNSUPPORTED`；`degrade` 模式下回执仍如实写 unmapped。
