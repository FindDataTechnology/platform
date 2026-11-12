# add-invest-trading-seed-en-overlay

## Why

`test-official-locale-gate.mjs:93` 是全量对账里唯一一条红（4520 条 / 1 红）：

```
docs/fleet-templates/invest-trading-fleet.seed.json: i18n.en overlay missing
```

该闸的口径（文件头写明）：官方资产是"橱窗"，英文访客落到官方包上不该掉回中文。所以
`en` overlay 必须覆盖 zh 主轨声明的**每一个展示字段**。

## 覆盖口径（以已通过的 seed 为 golden，不自己发明）

同族 golden = `docs/fleet-templates/invest-morning-fleet.seed.json`（同目录 6 个 seed 中 5 个已通过）：

| 字段 | golden 是否覆盖 | 依据 |
|---|---|---|
| `i18n.en.name` | ✅ | 闸的硬断言 |
| `i18n.en.description` | ✅ | 闸的硬断言 |
| `i18n.en.agents.<id>.name` | ✅ | 闸遍历 `manifest.agents` 逐个断言 |
| `i18n.en.notes` | —（golden 无 `notes`） | 闸只在 zh 声明了 `notes` 时才要求 |
| `i18n.en.guide.steps` | —（golden 无 `guide`） | 闸只在 zh 有 3 步 guide 时才要求，且"整份或不要" |
| `i18n.en.skills` | —（golden 无 `skills`） | 闸只在 zh 声明了 `skills` 时才要求 |
| `fleet.i18n.en` | ✅（本文件**已有**） | 闸另行断言 name + 每个成员 title + 每个 KPI label |

**目标文件的实测差异清单**（对比 golden）：

| 需要 | 目标现状 |
|---|---|
| `i18n.en` 块 | **整块缺失**（`i18n: null`） |
| `i18n.en.name` | 缺 |
| `i18n.en.description` | 缺 |
| `i18n.en.agents.{trade-research,trade-portfolio,trade-execute,trade-review}.name` | 4 个全缺 |
| `notes` / `guide` / `skills` | zh 未声明 ⇒ **不要求**（照 golden，不无中生有） |
| `fleet.i18n.en.*` | 已完整（name + 5 成员 title + KPI label）⇒ 不动 |

## 决定记录（约束③：口径有歧义时选可验证更严的一侧）

1. **键形状取 golden，不自己扩**：golden 只有 `name`/`description`/`agents`，本单就只补这三项。
   理由：闸是"覆盖 zh 已声明的字段"，多补 golden 没有的键等于**自定口径**，下一轮没人能验证。
2. **英译名沿用本文件已有的 `fleet.i18n.en` 口径**，不另起一套：
   `research→Research`、`portfolio→Portfolio construction`、`execute→Execution (paper)`、
   `review→Post-close review`、`risk→Risk control`。同一份文件里出现两套英译英名是人不一致，
   而闸查不出来——**更严的一侧是内部一致**。
3. **agent 名用岗位职能（role）而不是 flock 成员名**：golden 即如此
   （`invest-chief→Chief analyst`），本单照做。
4. **`description` 取 zh 全文的完整英译**，不截断、不省略"演示/铸造/paper-only"这些约束句：
   英文访客读到的必须是同等信息量（含"仅模拟盘、无真实资金"这条硬约束）。

## What Changes

只改 `docs/fleet-templates/invest-trading-fleet.seed.json` 一个文件，补两类 en overlay：
① 新增 manifest 级 `i18n.en`：`name` / `description`（zh 全文完整英译）/ `agents.*.name` ×4；
② 补 `fleet.i18n.en.members.*.kpiSlots.*.label` **12 条**（5 个成员的 KPI 标签此前一条都没有）。

## Capabilities

（无 —— 只补官方 seed 的展示层 en overlay，无行为变更。）

## 回滚点

只改 `docs/fleet-templates/invest-trading-fleet.seed.json` 的一个新增键；`git revert` 即还原，
无 schema 变更、无迁移、无共享计费/授权列受影响。

## 验证

- `node --test scripts/test-official-locale-gate.mjs` → 4/4 绿
- 全量对账（conc 2 / 180s）→ 期望 **4520 条 / 0 红**
- 反向验证：删掉 overlay 里任一 agent 的 en name → 该闸必须红
