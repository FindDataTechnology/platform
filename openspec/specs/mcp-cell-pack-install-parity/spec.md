# mcp-cell-pack-install-parity Specification

## Purpose
定义同一 pack 的 MCP 工具面在多个 cell 之间的安装一致性契约：安装层（pack 清单、
`extension_configs` 行、凭据行、filter 暴露面）必须可跨 cell 比对，缺哪一层点名到
server/tool；安装面不齐与运行时握手未注册是两类问题，验收口径必须分开。

## Requirements

### Requirement: 同一 pack 的 installed_tools 跨 cell 一致

同一 pack 在目标 cell 上安装后，各 cell 的 `installed_packs.manifest.mcpServers` 中该
server 的 `allowTools` 名称集合 MUST 一致；`extension_configs` MUST 存在对应行（携带 url
与 `credentialRef`）；当 `credentialRef=registry` 时，`user_registry_credentials`
MUST 有对应该用户的 registry 凭据行；tool-filter 暴露面 MUST 含同名工具。

#### Scenario: 三 cell 同包安装后工具名一致

- **WHEN** 承诺包在 `1da519d4…` / `2b043ce0…` / `3fdc7b8e…` 三 cell 完成安装，且复验脚本
  读取三 cell 的 `installed_packs` manifest、`extension_configs`、凭据行与 tool-filter
- **THEN** 三 cell 的 `fd-commitment-registry` allowTools 集合均为六条
  `create_commitment / get_commitment / get_verdict / mark_stale_verdicts /
  record_verdict / register_criterion`，parity 比对 `match=true`，缺层逐 cell 点名到
  server 与 tool

#### Scenario: 安装面缺失必须被点名而非汇总计数

- **WHEN** 某 cell 无 `extension_configs` 承诺行、无承诺 `installed_packs` 包、无承诺预设、
  filter 面无 commitment 工具（slice10 的 1da/2b 现状）
- **THEN** 复验报告逐项列出缺失层（config 行 / pack 清单 / 凭据行 / 工具暴露）与对应
  server 名，不得只给「缺 N 个工具」的汇总数

### Requirement: 安装面与运行时注册分开判定

安装一致性验收 MUST 只判定安装层是否落地；child 握手 / `tools/list` 注册失败属运行时
传输层，MUST NOT 计入安装面不齐的缺项，也不得在安装面齐全时误判为安装失败。

#### Scenario: 配置齐全但传输未注册不计入安装缺口

- **WHEN** 某 cell 的 ext 行、manifest allowTools、filter 面均齐全，但 child registry 因
  wire 握手超时未注册工具（slice10 的 3fdc 现状，`lastError="MCP operation timed out"`）
- **THEN** 安装层 parity 判定为齐全；传输握手问题归入独立的传输 change 跟进，本 capability
  不为其挂缺项

### Requirement: 反向自证对照

验收判据 MUST 能用现状样本区分两类问题：配置齐全的 cell 作为正对照，安装面缺失的 cell
作为负对照；负对照 MUST 被 parity 检查标出，正对照 MUST NOT 因运行时传输问题被误标为
安装缺口。

#### Scenario: 正对照不误标、负对照能标出

- **WHEN** 以 slice10 的 3fdc（ext 行 + manifest 六工具 + filter 面齐全）为正对照，
  1da/2b（manifest 无 commitment allowTools）为负对照运行 parity 检查
- **THEN** 正对照安装层 `match` 不被标红（传输状态另列），负对照在 pack 清单 / config 行 /
  工具暴露层被标出
