---
stories: [US-SBX-001, US-SBX-002, US-SBX-003, US-SBX-004, US-SBX-005, US-SBX-006]
---

## Stories

- US-SBX-001
- US-SBX-002
- US-SBX-003
- US-SBX-004
- US-SBX-005
- US-SBX-006

# Proposal: acp-sandbox — ACP 沙箱执行

## Why

ACP agent 现在直接以宿主进程运行：本地 tide/facet worker（`facet chat --harness acp|claude-code`、tide dispatch 的 ACP worker）在 macOS 上以完整宿主 env 启动，可读写 `~/.ssh` 与其它仓；云端万星 agent-runner 的 ACP 子进程与 runner 同 pod（共享 hostPath `/data`、envFrom 注入的多组 secret、无边界网络）。现有只有协作式工具权限策略（acp-tool-permission-policy / permission-mode-selection），不是 OS 级硬边界：prompt injection 或工具失误即可越界，且没有能判红的证据。蓝图为 `product-blueprints/acp-sandbox.yaml`（6 故事 / 8 AC，用户 2026-12-19 拍板定稿）。

## What Changes

- 统一沙箱契约：`SandboxSpec`（workspace / image / network / resources / ttlSeconds / env 白名单）+ `SandboxBackend` 接口（create / exec / status / destroy）；ACP JSON-RPC 的 stdio 由 `handle.exec()` 承载。
- 本地后端（macOS）：默认 Seatbelt（`sandbox-exec`，可经 Anthropic sandbox-runtime 生成 profile 与网络代理）；可选加强 Docker Sandboxes `sbx` microVM。
- 云端后端（万星 k8s）：默认 k8s agent-sandbox CRD（Sandbox / SandboxTemplate / SandboxClaim / SandboxWarmPool）+ gVisor RuntimeClass；OpenSandbox 作同接口备选。
- 接线：`AcpHarnessAdapter` 的 spawn transport 从 `spawn(command, args, {cwd, env})` 改走 `sandbox.exec`（`spawnSpec.sandbox` 存在时）；`facet chat` 的 `openAcpSession()` 与 `agent-runner/harness/registry.js` 的 spawnSpec 增加 `sandbox` 字段。无 `sandbox` 字段走原路径（向后兼容）。
- conformance：`scripts/sandbox-conformance.mjs --backend local|k8s`，同一组越界探针 + 关沙箱对照组（必须能红）。
- **不做**：不改 ACP 协议、不重写 AcpHarnessAdapter；不替代 acp-tool-permission-policy / permission-mode-selection / agent-rbac；不碰万星门面/计费/部署契约；不做浏览器/桌面沙箱；不沙箱化内建 dsh harness；不自研 VMM；E2B Cloud 不作默认后端。

## Capabilities

### New Capabilities
- `acp-sandbox`: ACP agent 的 OS 级沙箱执行——统一 SandboxSpec / SandboxBackend 契约、本地 macOS 与云端万星 k8s 两个后端、越界判红与双后端同构 conformance。

### Modified Capabilities
（无）

## Impact

- 代码（paas-tide）：`agent-runner/harness/acp.js`（transport 接 sandbox）、`agent-runner/harness/registry.js`、`facet/cli/facet.js`（openAcpSession）；新增 `lib/sandbox-contract.js`、`lib/sandbox-local.js`、`lib/sandbox-k8s.js`、`scripts/sandbox-conformance.mjs` 及对应单测。
- 部署（fd-infra-deploy）：cheap 集群装 agent-sandbox controller 与 gVisor RuntimeClass（runsc）相关清单（env-gated，另卡）。
- 兼容：ACP 协议与现有 harness 不变；`spawnSpec.sandbox` 缺省时保持原路径。
- 数据源：`product-blueprints/acp-sandbox.yaml`（v1，6 故事 / 8 AC）。