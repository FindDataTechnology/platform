# Proposal

## Why

2026-12-08 slice 10（镜像 `sha-5a541e3`）真机复验 `converge-mcp-child-tool-registry` 3.1 时，
三 cell 的六条承诺工具（`fd-commitment-registry::create_commitment / get_commitment /
get_verdict / mark_stale_verdicts / record_verdict / register_criterion`）全部不在 child
registry。三层定位后把 3fdc 的根因收敛到 **child wire 握手超时、`tools/list` 未完成注册**
（传输 hang 归 harness change `diagnose-mcp-streamable-http-ingress-hang`，不在本 change）。

同一轮取证暴露出另一条**独立缺口**：`1da519d4c1c0bf89` / `2b043ce050ca134c` 两个 cell
根本没有把承诺 pack 带进安装面——`installed_packs` 无承诺包、`extension_configs` 无对应行、
无承诺预设、tool-filter 面无 commitment 工具。这与 3fdc「配置齐全但传输没挂上」是两类问题，
不能用同一个修复或同一条验收口径。

逐层对照（证据 `notes/2026-12-08-slice10-install-layers.txt`，只读探针取自 pod
`platform-84459fd997-rfng9`，namespace `fd-prod`，context `cheap`）：

| 安装层 | `3fdc7b8e…` | `1da519d4…` | `2b043ce0…` |
|---|---|---|---|
| `extension_configs` 承诺行 | 有（`760954e3…`，enabled=1，url + `credentialRef=registry`，source=user） | 无（46 行，commitment=[]） | 无（28 行，commitment=[]） |
| `installed_packs` 承诺包 | `sZCzVC4Jg6NOdg5JfdPFdQ`「承诺市场 · 需求方」v3，manifest `mcpServers` 含 commitment + 六工具 allowTools | 未装（66 包清单无承诺包） | 未装（仅 knowledge/memory/zhiyu 3 基础包） |
| `user_presets` 承诺预设 | 「承诺市场·需求方（首试）」mcp_servers 含 commitment | 无 | 无 |
| `user_registry_credentials` 凭据行 | `platform-test@findmail.com`（source=paste） | `aloadtree@gmail.com`（v1 token，2026-12-13 过期） | **空** |
| tool-filter 工具暴露 | top `mcpTools` + 2 预设面含 commitment | 无 | 无 |
| `mcp.patch.yml` 承诺声明 | true | false | false |
| 镜像能力 | 同 pod 同镜像 `sha-5a541e3`，镜像层不缺 | 同 | 同 |

归类：

- **`1da519d4…`**：缺 pack 安装（`installed_packs` 无承诺包），连带 ext 行 / 预设 / filter
  面未生成；registry 凭据行已存在，属凭据层具备。
- **`2b043ce0…`**：缺 pack 安装，且 `user_registry_credentials` 为空（凭据层也缺），两层缺口。
- **镜像能力层排除**：三 cell 同镜像，不存在镜像裁剪掉能力的问题。

## What Changes

- **安装面一致性契约**：同一 pack 在其目标 cell 上安装后，各安装层必须一致落地——
  `installed_packs.manifest.mcpServers` 的 `allowTools` 名称集合、`extension_configs`
  对应行（url + credentialRef）、tool-filter 暴露面、`credentialRef=registry` 时的 registry
  凭据行，跨 cell 可比对且一致。
- **跨 cell 复验取证**：复验脚本（`scripts/verify-cellmcp-rollout.mjs`，paas 仓
  `integrate/cellmcp-deploy`）输出三层安装检查 + 三 cell installed_tools 数量与名称比对；
  判据是「同一 pack 在三个 cell 上 installed_tools 数量与名称一致」。
- **口径分离**：安装面不齐（本 change）与 child 传输握手未注册（harness change）分开验收；
  3fdc 现状作为正对照，1da/2b 作为负对照，证明判据能区分这两类问题。

## Capabilities

### New Capabilities

- `mcp-cell-pack-install-parity`: 同一 pack 的 MCP 工具面在目标 cell 之间安装一致——
  清单可比对、缺层可点名、安装面与运行时注册分开判定。

## Impact

- 取证脚本：`paas/scripts/verify-cellmcp-rollout.mjs`（新增 install-layer 快照与 parity 比对，
  只读；不写 patch / profile / DB）。
- 安装流锚点（本 change 只定契约，实现改动另走本 change 任务项）：
  - `paas/pack-store.js:288-345` `installMcpRef`：市场条目 → `:322-327` `addMcpServer`
    写 `extension_configs` 行；凭据门 `:309-317`；无市场条目且无本地行 →
    `awaiting-local-binding`，不写行。
  - `paas/db.js:4375` INSERT `extension_configs`；`db.js:4689` INSERT `installed_packs`。
  - `paas/pack-store.js:482-489` 遍历 `manifest.mcpServers` 逐 ref 安装。
- 验收：以承诺包 `sZCzVC4Jg6NOdg5JfdPFdQ` 为样本，三 cell 安装后六工具名集合一致；
  3fdc 传输握手问题不在本 change 勾选项内。
