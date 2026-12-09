# Design

## Context

See proposal.md — Why。现状：`fleet-blueprint-studio` 定义蓝图格式（v2：boundary/dataSources/board/acceptance）+ 六段产线 + 校验链复用（`parseFleetTemplate` → `validatePackManifest` → 发布门）。CLI（`facet/cli/facet.js`）有 install/list/search/connect，无 `init`。tide 的提案→分簇→派发链路已在 paas（本会话手工跑通过）。

## Goals / Non-Goals

- **Goal**：`facet init` 命令行扫仓产草稿，复用既有校验链与蓝图格式。
- **Non-Goal**：不重造蓝图引擎、不新立校验器、不新立上架通道（全部复用 `fleet-blueprint-studio`）。
- **Non-Goal**：不做批准/铸造/上架/试跑（那是既有产线，CLI 只产草稿）。

## Decisions

### D1：init = 构造师/提案岗会话的 CLI 外壳

`facet init` 用 C1 内核会话运行层起一个构造师/提案岗会话，喂"扫这个仓、按纪律立草稿"的提示，收集产出写盘。不自己实现扫描/编译。

### D2：对远端 main 判定，不信本地树

扫仓前先取远端 main 基线；缺口判定基于远端，避免本地落后导致的假结论（tide proposer 纪律原文）。

### D3：输出格式 = 既有蓝图 v2 + OpenSpec 四件套

蓝图草稿遵循 `fleet-blueprint-studio` 的 v2 方言；change 草稿 = proposal/specs/tasks。产物直接可被既有校验链与草稿池接收，零翻译层。

## Risks / Trade-offs

- [扫仓超时/范围失控] → 按目录/文件类型限界 + WIP 闸，复用 tide proposer 的限流。
- [CLI 越权落地] → spec 明确只产草稿；落地必走六段产线。
- [依赖构造师 pack 就绪] → 缺失时明确报"未安装构造师 pack"，不静默降级。

## Migration Plan

1. 加 `init` 子命令 + 扫仓。
2. 接构造师/提案岗会话 + 输出写草稿池。
3. 回滚：CLI 增量子命令，删除即回到现状。

## Open Questions

- 草稿落"既有草稿池"还是本地目录——先支持本地目录输出（`--out`），接草稿池作为后续，取决于是否在远端执行。
