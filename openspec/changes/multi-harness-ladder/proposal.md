---
stories: [us-tide-card-harness-routing]
---

## Stories

- us-tide-card-harness-routing — 卡级 harness/model 路由=数据不是代码：不同情况派不同实现者

# Proposal: multi-harness-ladder — 换人/批默认/各级缺省一律从配置阶梯派生，不写死 harness 名

> 用户 2026-12-19 点破（反复出现的老账）：「这个地方设计有问题啊，怎么能够写死啊，
> 之前也有其他的会话发现了，这里要改啊。之前好像有改过一点，应该要实现 harness 的
> 可配置化啊，怎么能写死？应该是查询的吧，比如写到数据库里」。

## Why（实测缺口清单）

盘面实测：派发热路径里有 **11 处把 harness 名当字面量**，换个主力 harness 要改 7 个
文件、发版；第三家 harness（codex/qwen/kimi）根本进不来：

| 位置 | 字面量 | 后果 |
|---|---|---|
| `scripts/tide-run-backlog.mjs` 换手表 | `{doubao:[claude], claude:[doubao]}` | 换人硬绑两家，第三家到不了 |
| `scripts/tide-run-backlog.mjs` 默认 | `arg("harness","doubao")` | 缺省写死 doubao |
| `scripts/tide-drive.mjs` `roundHarnessChoice` | `primary="doubao"` | 轮级缺省写死 |
| `scripts/tide-drive.mjs` `planDispatchBatches` | `defaultBatchHarness="doubao"` | 批缺省写死 |
| `scripts/tide-slot-worker.mjs` | `FACET_HARNESS \|\| "doubao"` | pull 槽位缺省写死 |
| `scripts/tide-slot-runner.mjs` | `val("harness","doubao")` | slot runner 缺省写死 |
| `scripts/tide.mjs` | `harness="doubao"` | CLI 缺省写死 |
| `lib/batch-plan.js` | `defaultHarness="doubao"` | 批级缺省写死 |
| `lib/dispatch-policy.js` 内置规则 | `big-card/big-files/escalate → "claude"` | 规则表默认写死 claude |
| `lib/no-deliverable-escalation.js` | `ESCALATE_TO="claude"` | 换人终点写死 |
| `lib/harness-health.js` | `BUSY_HARNESS/FAST_HARNESS` | 忙时偏置写死两家 |

**第二缺口：tiered 决定「谁跑」而不是「跑多久」。** `tierHarnessForCard` 按卡体量
（acc≥3||files≥4）把卡直接派到 catalog 标 `tierCapacity:"long"` 的那家——体量本该只
决定**回合死线**（大卡给长钟），不该决定由哪家 harness 执行。后果：大卡永远回 claude，
即使 `rolePrefs` 全改豆包也没用（2026-12-19 实测待派 6 张 tiered 卡被拽回 claude）。

**第三缺口：multi-agent 没有同一套派生。** agent 级声明（pack manifest 的
`agents[].harness`）与 rolePrefs 各走一条链，没有统一的优先级，也没有共用阶梯。

## What（三件，全部数据驱动）

### A. `lib/harness-ladder.js`——阶梯是唯一真源（已落地）

纯函数从 `harness.json` 的 `priority` 派生：
- `harnessOrder({priority,fallback})`：去重保序，fallback 补末位；
- `primaryHarness`：阶梯首个可用 = 主力；
- `nextHarness/escalationTarget(current)`：换人目标 = 阶梯下一个（不 wrap，到头 → null）；
- `ladderEnd/isLadderEnd`：阶梯终点 = 换人到底 = 耗尽；
- `alternateHarness`：忙时偏到下一档。

**换 priority 一行就到另一家**（`["doubao","claude"]` → doubao 主、claude 备；
`["codex","qwen","claude"]` → 三家阶梯），代码零改动。

### B. 全量接线：11 处字面量 → 从阶梯派生

- 换手表：`alternateHarnessesOf(harness, ladder)` 取代 `{doubao:[claude],...}`；
- 各级缺省：`arg("harness", null)` → 缺省取 `primaryHarness(ladder)`；
- 批默认 / 轮级 / slot / CLI：同一份 `primaryHarness(ladder)`；
- 内置规则表：`BUILTIN_DEFAULT_RULES` 的 claude 字面量改 `$ladderPrimary`/`$ladderEnd` 变量引用，
  加载期从配置解析（无配置退回内建默认阶梯，向后兼容）；
- 换人终点 / 忙时偏置：`ESCALATE_TO`/`BUSY_HARNESS`/`FAST_HARNESS` 改为派生（旧常量保留 deprecated）。

### C. tiered 只管死线，不再决定 harness；multi-agent 共用阶梯

- `tierHarnessForCard` 保留（决定卡型 big/small → 死线），但 `resolveCardHarness` 不再
  把它当 harness 决策层：harness 由 `卡声明 > agent 声明 > rolePref > 阶梯主力` 决定；
- agent 层（`resolveAgentHarness`）与 rolePref 共用同一份派生；agent 声明压过 rolePref，
  两者都落到阶梯里的名字；
- 大卡需要的长死线由 `dynamicDeadlineMsFor`（卡型 big）给，不再靠「换 harness 拿长钟」。

## Impact

- 行为：缺省 priority 下与今天逐值等价（doubao 主、claude 备、claude 终点）；
  改 priority 立刻改全部缺省。tiered 由「改 harness」变「改死线」——这是有意的语义
  收窄，判据见 tasks.yaml 的 `tiered-no-longer-picks-harness`。
- 测试：`lib/harness-ladder.test.js` 新增；`no-deliverable-escalation`/`harness-health`/
  `batch-plan`/`batch-dispatch`/`dispatch-policy` 对拍更新。
- 规格：`openspec/specs/dispatch-policy`、`tide-harness-tiering` delta。
