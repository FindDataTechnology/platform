# Proposal

## Why

tide 目前只能在壹座网页里当 fleet 跑；要"扫一个仓、找出缺口、立 change、建蓝图"必须先开网页、进 studio。你说的 `tide-init` 这类工具正是缺的：一个**命令行的 pack 工厂入口**，让"从仓库到一批可实施的 change/蓝图"不用离开终端。

蓝图格式和"编辑→校验→批准→铸造→上架→试跑"的产线**已经存在**（`fleet-blueprint-studio`），本 change 只补 CLI 侧的入口，复用既有校验链与产线，**不重造蓝图引擎**。

## What Changes

- **新增 `facet init`**：`npx facet init [--repo <dir>] [--goal "..."]` —— 扫目标仓（对远端 main，不信本地树），用既有构造师 pack 的编译能力产出一份**蓝图草稿** + 一批 **OpenSpec change 草稿**（proposal/specs/tasks），写到草稿池或指定输出，`openspec validate --strict` 未过不交付。
- **默认扫描策略复用 tide proposer 纪律**：远端 main 对账、连通分簇、WIP 闸、每条缺口带可执行 Scenario。
- **交给既有产线**：产出的蓝图草稿与 change 草稿直接进 `fleet-blueprint-studio` 的校验链/草稿池，**批准、铸造、上架、试跑仍走既有六段**，CLI 不越权落地。
- **tide 作为其中一种工厂档**：`facet init --factory tide` 用 tide 的提案→分簇→派发链路产出 change 草案（就是本会话手工跑的那套，产品化）。

## Capabilities

### New Capabilities

(none)

### Modified Capabilities

- `facet-editor-cli`: 补「`init` 子命令：扫仓产蓝图/change 草稿、复用既有校验链、不越权落地」的行为；现有 install/list/search/connect 等不变。

## Impact

- **代码**：`facet/cli/facet.js`（新增 `init` 子命令 + 扫仓 + 调构造师/提案岗）、复用 `fleet-blueprint-studio` 的蓝图格式与 `parseFleetTemplate`/`validatePackManifest`。
- **依赖**：C1 内核会话运行层（起构造师/提案岗会话）、既有构造师 pack。
- **数据**：草稿进既有草稿池（不新增存储）；CLI 不直接写库，落地走既有产线。
- **风险**：扫仓范围大可能超时——按目录/文件类型限界，复用 tide proposer 的 WIP 闸；不擅自扩大改动面。
- **验收**：对一个真实仓跑 `facet init`，产出一份过 `--strict` 的 change 草案 + 一份可被 `fleet-blueprint-studio` 校验链接受的蓝图草稿，且未越权落到市场/实例化路径。
