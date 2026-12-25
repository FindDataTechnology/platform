# Design: add-progress-digest

## D1 为什么是「一条命令」而不是「改 dashboard」

用户的原话是「让人和 **ai** 都能很快理解」。dashboard 只解决人，且要主动打开；AI 消费面必须是文本/JSON 命令。digest 与 dashboard **同源不同面**：共用 `buildBoard` 与台账读数，digest 是命令面、dashboard 是视觉面。

## D2 四段的判据来源（每段一个、不混）

| 段 | 来源 | 判据 |
|---|---|---|
| 产品面 | `buildBoard()` totals + `task_events` done 计数 + archive-sweep 最近条目 | verified 比直接用蓝图聚合，**不自己数**；今日交付=最近 24h `to:done` 事件数 |
| 在做什么 | `task_ledger` status=running | 按 change 归组，每 change 一行，带「当前卡 id + kind」 |
| 卡在哪 | status=blocked + status=ready 中 gate 缺 ci 的 | **按缺失项归类**（ci 判词 / acceptance / 等外部），同类合并计数+举例；不按 change 罗列（罗列=用户读不完） |
| 需拍板 | `decisions.md` | 每行 `- [ ] <一句话> · 需<谁> · <日期> · <依据链接>`；digest 只取未勾选的 |

## D3 「卡在哪」的归类判据必须来自 gate 事件原文

每条 blocked/ready 卡的缺失项取自最近一次 `task.gate` 事件的 `checks[].status!=='pass'` 的 `id` 集合。归类规则（纯函数，可测）：
- 只缺 `ci` → 「等 CI 判词」
- 含 `acceptance` → 「acceptance 真欠」+ 点名缺失的 acceptance id（第一个）
- 含 `openspec` → 「openspec 红」
- 其余/混合 → 「其它」+ 原样带 check id

**负例**：gate 事件缺失的卡归「判不出（无 gate 记录）」，不许静默计入任何一边。

## D4 人读版的行预算

≤30 行是硬预算（与 tide skill 的行预算同纪律）：超了就把明细挪 `--full`。这样人一眼看完，AI 用 `--json`。

## D5 与 MORNING-BRIEFING 的关系

`decisions.md` 拆出后，BRIEFING 头部只留一行指针「需拍板项见 decisions.md」。BRIEFING 本体继续作为叙事档案追加，**不再被当作进展读面**。

## Risks

- 归类规则若与 gate 的 check id 演进脱节会静默错类 → 归类函数带单测，未知 check id 落「其它」并原样显示（不吞）。
- `buildBoard` 是异步的且测过一次 6.5-22s（facet 侧有 TTL 缓存）；digest CLI 是短进程，可接受，>5s 时打印「正在读蓝图…」进度行。
