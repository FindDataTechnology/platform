## Why

现有规格 `agent-fleet-core` 的「成员回合产出回合结果事件」已经写明：**降级重试 SHALL 在 `detail` 记 `degradedTo`（实际接棒的模型档）**。实现没有做到——它只在两种情况下盖章：

```js
const stamp = { degradedTo: nextModel, retryReason: retryWhy };
if (result.ok && !result.detail) result.detail = stamp;
else if (result.detail) result.detail = { ...result.detail, ...stamp };
```

**重试之后仍然失败、且原本没有 `detail` 时，两个分支都不进**，徽记凭空消失。于是「降级重试发生过了」这件事在生产上只剩下一行 `console.warn`，而那一行**不落在平台 pod 的 stdout**（2026-11-12 实测：10 小时 12148 行日志里 `[fleets]` 0 条）。结果是这条行为**在任何可查的账上都不可验证**。

**红→绿已实测（本变更随附代码与用例，尚未出片）**：在 `release/cell-session-persona` 底座上先加用例、后改代码——

- 改前：`AssertionError: 重试发生过，就必须留下降级到的档位 / actual: undefined / expected: 'model-b'`，17 例 16 过 1 败；**同例里 `ctx.switches.includes("model-b")` 通过**，证明重试真的走到了下一跳，不是「压根没重试」的假红
- 改后：17/17 绿；同族 88 个测试文件 804 例 803 过（唯一红 `test-trading-fleet-consistency.mjs` 把仓路径写死成 `/private/tmp/paas/…`，收走本改动后同样红）


2026-11-12 生产实测（只读核查）：

- 本轮「上游账号排队满（429）」类失败中，**13 条**经自动重试处理过的回合，`member_turn_events` 里 `detail` 全为 `null`、`usage_input/usage_output` 全空、`model` 全空；
- 引擎里那道门确实在镜像内（`shouldRetryZeroOutput` 在位、`retryReason` 两处），所以「查不到痕迹」不能归因于门没挂载。

**同时必须钉住一个更常见的假归因**：这些回合里 **12 个岗位一行模型都没声明、1 个只声明一档**，解析链长度为 1（岗位模型 → 岗位备胎 → 舰队默认 → cell 默认 四档去重）。链长 1 时门**结构上恒不开**，不重试是正确行为。所以「上线后上游失败依旧裸败」**不等于**门坏了；把它读成缺陷会带偏下一次定位。

本变更只补「重试发生了就要留下痕迹」，不改变何时重试、不改阈值、不新增降级档位。

## What Changes

- **失败分支也落徽记**：重试后的结局无论是 ok 还是 failed，`detail` 都 SHALL 带 `degradedTo` 与 `retryReason`；原有 `detail` 非空时合并不覆盖既有键，为空时新建对象承载。
- **把「重试仍败」写进场景**：现有条款只说「降级重试 SHALL 记 `degradedTo`」，没说「重试失败时也算」——这个缺口正是实现漏掉它的原因。新增场景把这一档钉死。
- **明确「链上没有下一跳就不重试、也不落徽记」是合法态**，避免把「没开过门」误判成「门坏了」。
- 不改判定条件（`shouldRetryZeroOutput` 的四项）、不改 `errorKind` 归类、不改 usage 口径、不回填历史行。

## Capabilities

### New Capabilities

（无）

### Modified Capabilities

- `agent-fleet-core`: 降级重试的结局必留降级徽记——重试仍败时 `detail` 不得丢失 `degradedTo`/`retryReason`；链上无未试跳时不重试且无徽记。

## Impact

- 代码：`server/cron-runner.js` 的盖章分支（一行条件展开）；`server/cron-decisions.js` 不动。
- 数据：无迁移、无新列。旧行**不回填**——「当时没留痕」是历史事实，改写会伪造观测。
- 测试：`scripts/test-fleet-turn-attribution.mjs` 增一例「重试仍败必须仍有 degradedTo」；**先让它红**（现有实现下必然拿不到徽记），再改代码转绿。
- 验证面：修复上线后，`detail LIKE '%retryReason%'` 才第一次可能为非零；在此之前该查询恒 0 **不能**作为「没重试过」的证据。
- 风险：低。只增加字段，不改结论、不改 status、不改连败计数；`detail` 是既有可空 JSON 列。
- 回滚：还原盖章分支两行即可，无数据副作用。

## 非目标（本轮不做，理由留档）

- **不给 12 个未声明模型的岗位配备胎**：那是配置决策（选哪个模型、预算归属），不是代码缺陷；管理面已支持 `model`/`fallback_model`，缺的是人的选择。
- **不追求「重试过程」的完整轨迹**（每次尝试一条记录）：那会把回合表变成尝试表，代价远大于收益；本次只要「发生过降级」这一个事实可判。
- **不动 `modelRectified` 那条分支**：spec 明文只要求「一次就 recover 时记」，保持仅成功盖章。

## 落地底座（重要，实测踩过）

这道降级门**只长在 `release/cell-session-persona` 上**。共享工作树当前分支 `feat/ciyuan-capability-contract` 与 release 线**不是同一条**（`git merge-base --is-ancestor gitee/release/cell-session-persona HEAD` = 否），在那条线上 `grep -c retryReason server/cron-runner.js` = **0**，而生产镜像 `sha-9aa0325` 里 = **2**。

第一版测试就红在错误的底座上（「没重试当然没徽记」），看起来一样红、理由完全不同。**实施与出片必须从 release 线起手**；拿工作树分支验证会得到假红。

