---
lane: fix
stories:
  - us-mcd-agent-device-layer
---

# Change: mobile-cloud-dev-agent-device-evidence

## Why

`us-mcd-agent-device-layer`（agent 交互式设备层——开源 agent-device，Steel 同款形态）在蓝图 `product-blueprints/mobile-cloud-dev.yaml` 里已登记 `links.changes: [mobile-cloud-dev-agent-device-evidence]`，实现层（`lib/agent-device-device-layer.js`、`scripts/agent-device-device-layer.mjs`、`.github/workflows/agent-device.yml`）与 A1/A2 真跑回执已在 2026-12-28 落地；但该 change 目录缺少 `proposal.md`，实时缺口扫描按 `openspec/changes/<id>/proposal.md` 枚举 change，因此判成「links.changes 指向不存在的 change」；同时 A3 依赖的云端设备主机回执（`receipts/agent-device-proxy-ssh-l-android-cloud-2026-12-28.json`）当时从未落盘，A3 判据必红。

本 change 补齐故事证据载体：写 `proposal.md` / `tasks`，按 2026-12-29 的真跑补上 A3 云端设备主机（cheap4，KVM Android 11 模拟器，经 `ssh -L` + `agent-device proxy`）回执与 PNG，并让三条场景判据全部由可复跑探针给出真实读数。不改故事正文、acceptance 文本与 `status: draft`，不手改蓝图把故事标成 verified。

## Stories

- `us-mcd-agent-device-layer` — agent 交互式设备层（开源 agent-device，Steel 同款形态）：AI agent 通过 CLI/MCP 对云端模拟器按会话 open/snapshot/press/screenshot/close，探索、复现与取证不靠人肉点模拟器，也不占本机内存。A1 设备主机 doctor 全绿 + 五步往返 + PNG 证据 + close 后无残留 lease；A2 不存在的设备名报错 DEVICE_NOT_FOUND 并点名设备、不派发到别的设备；A3 云端设备主机（proxy + ssh -L 路径）真调用记录可复现，且不把未实测的 Windows 原生 host 写进宣称面。

## What Changes

- 新增 `openspec/changes/mobile-cloud-dev-agent-device-evidence/proposal.md`（本文件）与 `tasks.md` / `tasks.yaml`，使 change 可被 `check-product-blueprint.mjs changes` 与 `openspec validate --strict` 识别，闭合故事 `links.changes` 关系。
- 新增 A3 真跑回执与 PNG：
  - `openspec/changes/mobile-cloud-dev-agent-device-evidence/receipts/agent-device-proxy-ssh-l-android-cloud-2026-12-29.json`
  - `openspec/changes/mobile-cloud-dev-agent-device-evidence/receipts/agent-device-proxy-ssh-l-android-cloud-2026-12-29.png`
- `lib/agent-device-device-layer.js` 新增纯函数 `validateCloudProxyHost(receipt)`：校验 A3 主机侧口径——`host.transport=proxy+ssh-L`、`host.tunnel` 记有 `ssh -L` 隧道命令、`host.daemon_host` 点名云端 fleet 设备主机（`cheapN`）、`host.proxy_base_url` 为经隧道的 `127.0.0.1` 回环地址、`request.platform=android`；`lib/agent-device-device-layer.test.mjs` 补对应单测（含各负向分支）。
- `scripts/test-mobile-cloud-dev-stories.mjs` 的 `us-mcd-agent-device-layer.A3` 改读 2026-12-29 回执并复用 `validateCloudProxyHost`（不再硬编码 `cheap9`），其余字段（doctor、五步 argv/退出码、PNG 签名/尺寸/sha256、`disconnect` 与 `connection_connected_after=false`、workflow 无 Windows 宣称、proposal 边界声明）继续逐项校验。
- `openspec/changes/mobile-cloud-dev-agent-device-evidence/specs/mobile-cloud-dev-evidence/spec.md` 同步 A3 的云端设备主机口径（fleet `cheapN`，本次实测 `cheap4`）。

## A3 回执如何复现

1. 云端设备主机 `cheap4`（`100.64.0.8`，fleet 节点，KVM 开 Android 11 x86_64 模拟器 `adtest`）安装 `agent-device@0.22.17` 并启动代理：
   `agent-device proxy --port 4310 --daemon-auth-token <token>`
   设备主机上跑 doctor 并把 JSON 输出带回客户端：`agent-device doctor --platform android --json`。
2. 客户端（macOS，`agent-device@0.22.17`）建 `ssh -N -L 14310:127.0.0.1:4310 root@100.64.0.8` 隧道，再
   `agent-device connect proxy --daemon-base-url http://127.0.0.1:14310/agent-device --daemon-auth-token <token> --session ad-mcd-a3-android-cheap4 --json`。
3. 用驱动脚本跑一轮并把主机侧事实如实标注进回执（`<token>` 只走 `AGENT_DEVICE_DAEMON_AUTH_TOKEN` 环境变量，不入库）：
   `node scripts/agent-device-device-layer.mjs roundtrip --platform android --target com.android.settings --session ad-mcd-a3-android-cheap4 --doctor-json <doctor.json> --scenario A3 --transport proxy+ssh-L --daemon-host "cheap4-cloud-linux-kvm (100.64.0.8) Android 11 emulator adtest" --tunnel "ssh -N -L 14310:127.0.0.1:4310 root@100.64.0.8" --proxy-base-url http://127.0.0.1:14310/agent-device --disconnect --screenshot <png> --out <json>`
4. 2026-12-29 连续两次真跑均 `ok:true`（`open/snapshot/press/screenshot/close` 全部退出 0，PNG 1080×1920，close 后 `sessions_after=[]`、`residual_lease=false`，`disconnect` 后 `connection_connected_after=false`），入库的是第二次（`captured_at=2026-12-29T01:43:49.353Z`）。

## 宣称面边界

- 本 change 的宣称面只覆盖：本机 macOS 设备主机（A1/A2，`agent-device 0.22.17`，`--platform web`）与云端 fleet 设备主机 `cheap4` 经 `ssh -L` + `agent-device proxy` 的 Android 11 模拟器（A3）。
- **未实测 Windows 原生 host 前不得写进宣称面**：`.github/workflows/agent-device.yml` 不出现 Windows host 字样（`untestedWindowsHostClaimErrors` 守着）；后续若实测 Windows 原生 host，需另附真跑回执后再改宣称面。
- `.github/workflows/agent-device.yml` 的 macOS runner（iOS Simulator）与 ubuntu KVM（Android 模拟器）两条设备主机接线是手工 dispatch 的 CI 配方，尚未在 CI 实跑；它们不作为已实测的宣称面，故事 `status` 保持 `draft`。

## Non-goals

- 不改 `product-blueprints/mobile-cloud-dev.yaml` 的故事正文、acceptance 文本与 `status: draft`，不把故事手改成 `verified`；
- 不改 `scripts/agent-device-device-layer.mjs` 驱动逻辑、不改 `.github/workflows/agent-device.yml` 接线；
- 不改既有 A1/A2 回执与 PNG；
- 不改历史归档台账。

## Impact

- 文档/证据：`openspec/changes/mobile-cloud-dev-agent-device-evidence/{proposal.md,tasks.md,tasks.yaml,specs/mobile-cloud-dev-evidence/spec.md,receipts/agent-device-proxy-ssh-l-android-cloud-2026-12-29.json,receipts/agent-device-proxy-ssh-l-android-cloud-2026-12-29.png}`、`docs/tide/sprints/sprint-20261229-092128/pkt-019-change-summary/instance.json`。
- 代码/测试：`lib/agent-device-device-layer.js`（新增 `validateCloudProxyHost`）、`lib/agent-device-device-layer.test.mjs`（新增 1 条单测）、`scripts/test-mobile-cloud-dev-stories.mjs`（A3 判据）。