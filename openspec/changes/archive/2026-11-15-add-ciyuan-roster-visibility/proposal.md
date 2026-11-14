## Why

壹座模型页上的「可用性」徽标来自 `discovery[model].probedAt` 那一刻的探测结论，而**没有任何东西
告诉用户那条结论有多旧**。2026-11-14 实测：线上名册 13 个条目里 5 个已 404，它们的
`probedAt` 停在 **2026-10-01**（43 天前），界面照样把「serving」画成绿色——一个数周前的判定
与今天的判定长得一模一样。用户据此选模型，得到的 503/404 看起来就像「平台坏了」。

这条缺口的形态是**静默**：不报错、不告警、不记账。名册小、状态旧，都只是「看起来正常」。

### 原提案的方向（已撤回）：建一个定时刷新

本单起初想做的是「让名册自己追上词元的 `models.serving`」。三次实测把这个理由逐次下修：

| 轮次 | key | 口径 | 结果 |
|---|---|---|---|
| ① | 部署 `LLM_API_KEY` | 不在名册的 75 个，均匀抽 14 | `down 7 / not_chat 2 / serving 4 / error 1` ⇒ 约 29% 可新增 |
| ② | **该 provider 自己的 key** | 不在名册的 68 个，均匀抽 14 | `down 9 / error 4 / serving 1` ⇒ **约 7% 可新增** |
| ③ | 同上 | 名册里现有的 13 个 | `serving 8 / error 5`（5 个 404） |

三次得到的结论（`proposal` 初稿的三条 Requirement「必须探测 / 不缩减 / 频率可配」据此**撤回**）：

1. **名册基本是对的**。「13 vs 85–88」的差距大头不在平台漏列，而在**词元的 `serving` 高估可用性**
   （同一批抽样 9/14 是 503、4/14 是 404）。按 ② 外推，全量刷一遍只新增**约 5 个**模型。
2. **代价不小**：一轮全量探测 **≈229s / 88 个请求**（8 个用 20.8s、单次 2597ms、并发 4），
   约一半时间在等上游 503。收益（5 个模型 + 新鲜时间戳）与代价（每轮 88 次探测 + 一处新运维面）
   不成比例 ⇒ **不建定时刷新**，保留既有的手工「同步」按钮。
3. **真正缺的是「旧」这件事本身看得见**。所以本单改为只做呈现：把探测年龄与不可用条数显示出来，
   让「该点一次同步了」自己浮出来。

（探测与合并的实现不受影响：`planSyncProbeSet` → `classifyModels` → `reconcileRoster`，
「探到才算 serving」「只增不删」两条纪律原样保留。）

## What Changes

- 模型页的每个 provider 增加一行摘要（`data-testid="llm-discovery-age"`）：
  「上次探测 N 天前」+「x/y 不可用」；超过 7 天标 `data-stale="true"` 并给「可能已过期」文案；
  从未探测显示「从未探测」而不是「0 天前」。
- 逐条徽标的 tooltip **一律带上年龄**（原先只有非 serving 带）：否则「今天验过」与「43 天前验过」同形。
- 修掉一处真 bug：`ProviderCard` 里那份 `relativeTime` 拷贝把不足 24 小时渲染成「N 天前」
  （`hrs < 24` 那支返回 `${hrs}d ago`）。删掉这笔拷贝，改为从 `ModelList` 引入同一实现——
  两份拷贝分叉本身就是隐患。
- **不做**：任何周期性探测、任何新手工作业、任何名册自动增删。

## Capabilities

### New Capabilities

- `ciyuan-roster-visibility`：模型页必须显示探测年龄与不可用条数，并区分「陈旧」与「从未探测」。

### Modified Capabilities

（无——`ciyuan-capability-endpoint` 定义快照字段语义，本单不改其任何承诺）

## Impact

- 代码：`web/src/components/llm/ProviderCard.tsx`（摘要行）、`web/src/components/llm/ModelList.tsx`
  （导出 `relativeTime`、serving 徽标 tooltip）、`e2e/llm-model-sync.spec.js`（断言）。
- 不含服务端改动、不含计费与准入路径、不新增运行时依赖。
- 观测代价：无（纯渲染，多算一个 `Math.max` 于至多几十个时间戳之上）。
- 已知边界：摘要的「上次探测」取**最新**一条 `probedAt`；若名册里只有个别条目陈旧，
  由逐条徽标承担，摘要不会把整批判成陈旧。
