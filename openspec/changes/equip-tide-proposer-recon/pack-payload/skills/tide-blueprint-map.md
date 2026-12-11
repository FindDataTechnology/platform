---
name: tide-blueprint-map
description: 蓝图读法：blueprints 下 blueprint.json 与 pack manifest 的 boundary / fleet / agents / board / monitoring / acceptance 结构与读法，以及如何把产品上下文抽出来喂给立账判断。
---

# 蓝图读法

蓝图是「这个产品要长成什么样」的单一文档；manifest 是它铸造后的产物。立账前先读蓝图，
再读目标仓代码——否则你只能看见代码里已有的东西，看不见它缺的方向。

## 一、真实路径与稳定字段

- 蓝图：`blueprints/<vertical>/blueprint.json`（例：`blueprints/ontology-builder/blueprint.json`）
- 格式权威：`blueprints/schema.md`（v2）
- 铸造产物：`<pack>/manifest.json`（由 `template.json` 铸出；蓝图的 `fleet` 段与模板逐字段同源）

蓝图 v2 的字段（读到这些就够用，不要去猜不存在的键）：

| 键 | 读什么 |
|---|---|
| `boundary` | 产品名、一句话用途、**明确不做**（`outOfScope`）——立账的边界就来自这里 |
| `dataSources[]` | 数据来源名单（`ref`）：已吃什么数据、还缺哪类 |
| `fleet.members[]` | 岗位编制：`ref` / `title` / `kpiSlots` / `cadence.promptTemplate` |
| `fleet.orchestration` | `mode` 与 `edges`——谁是唯一合并门、谁敢 handoff |
| `agents[]` | 岗位正文：`ref` / `skills` / `mcpServers` / `persona`（纪律真源在 persona 文本） |
| `board[]` | 产物骨架：`artifact` 四型（doc/dashboard/form/record-view）与 `discipline` |
| `monitoring` | `anomaly_criteria` / `escalate` / `notify`——异常判据与升级通道 |
| `acceptance[]` | 结构化验收条目（`id` / `kind` / `target`） |
| `mcpServers[]` | 工具面：`registryName` + `allowTools`（只写册内名，不写端点） |

兼容提示：`kind: agent` 的岗位文档型蓝图只有 `agents[0]`，没有六段编制——此时 `fleet`
只是承载位，别按团队蓝图去要求它齐全。字段名以 `schema.md` 为准；不存在的键（例如
非 v2 的旧名）读出来是 undefined，不要据此断言「蓝图缺段」。

## 二、从蓝图抽「产品上下文」喂给立账

按这四问各抄一句原文（带字段路径，形如 `boundary.outOfScope`），写进 proposal 的 Why：

1. **它是谁**：`boundary.name` + `boundary.oneLine`。
2. **它不做什么**：`boundary.outOfScope`——立账踩到这里的，直接砍。
3. **它靠什么活**：`dataSources[].ref` + `mcpServers[].registryName`——缺口常是「声明了但没通道」。
4. **它怎么被判好坏**：`acceptance[]` + `monitoring.anomaly_criteria`——缺口优先立在这里。

## 三、读法纪律

- 只读，不写：蓝图草案的保存与校验是构造间主人的手势，不在本岗工具面内。
- 引用带路径：写「`boundary.outOfScope` 说……」而不是「蓝图里好像说……」。
- 路径按仓根相对写，不写本机绝对路径。
- 蓝图与 manifest 冲突时，以蓝图 + `schema.md` 为真源，把冲突写进 proposal 的 Impact。
