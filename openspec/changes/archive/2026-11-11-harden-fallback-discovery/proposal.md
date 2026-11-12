## Why

`memory-distiller` 的兜底扫描契约只覆盖了人根：「兜底扫描对无观测的**人根** SHALL 经页索引发现 project」。
包根（`d-`）的 project 发现此前只来自观测流，于是「材料全在 note/handoff、观测为 0」的包根 project
**既不进扫描视野、也排不上队**——不是排在后面，是根本看不见。

2026-11-11 生产实测（`d-fleet_1793411839219_jv6bm9` / `m_1793411839219_ld494z`）：该 project 有
**174 条 note、0 条观测**，被截断扣住后 **162 分钟零重试**，54 条未游标过的 note 一直滞留。
同一缺陷的另一半是排队门限：包根只看观测 lag（`max(rowid) - obs_cursor >= 200`），观测为 0 时恒不成立。

代码已在 `fd-memory` `802eb42` 修好（发现面并入页索引、排队面与 u-根对称），并有单测
`d-root: a held batch is attempted again within 30 minutes` 钉住。但**契约层没有对应句子**：
今天的 spec 只约束人根，把这条行为删除也不会违反任何 requirement。本变更补上这一条。

## What Changes

- **发现面从「人根」扩到「所有根」**：兜底扫描 MUST 经页索引发现 project，不依赖观测流是否存在。
- **排队门限对称**：包根不得只看观测 lag；note/handoff 未游标化同样是可蒸馏的据。
- **扣住后的重试有来源**：被截断扣住的批次 MUST 能在有限轮次内被再次调度，不得只在人工介入后才动。
- 不改变任何阈值、预算或去抖参数；这是把已实现的行为写进契约，不是新功能。

## Capabilities

### New Capabilities

（无。）

### Modified Capabilities

- `memory-distiller`: 兜底扫描的发现面从人根扩展到全部根族；包根排队门限与 u-根对称；新增两个场景把
  「只有 note/handoff 的包根必须被发现」与「扣住后必须有后续重试」钉成契约。

## Impact

- **fd-memory**：`src/distill-scheduler.ts`（`fallbackScan()` 的发现与排队）——代码已落（`802eb42`），
  本变更只补契约与验收指向；`src/test/distill.test.ts` 已有对应用例。
- **不影响**：去抖时长、日预算、截断判定、L2 写入纪律、读面。
