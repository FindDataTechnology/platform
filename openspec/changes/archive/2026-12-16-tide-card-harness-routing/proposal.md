---
stories: [us-tide-harness-busy-adaptive, us-tide-card-harness-routing]
---

## Stories

- us-tide-card-harness-routing — 卡级 harness/model 路由由数据驱动、可配置、可观测
- us-tide-harness-busy-adaptive — 忙时偏置是路由规则的一等公民（本 change 把它从代码搬进规则表）

# Proposal: tide-card-harness-routing — 派发路由从代码解耦成数据

> 用户 2026-12-15 19:40 点令：「实现卡不能动态配置吗，实现应该根据不同的情况，
> 配不同的 harness 吧，这是最好的」「这块应该做到解耦啊」「对于不同的情况，
> 派不同的 harness 和 model 实现」。

## Why（实测，现状缺什么）

今天一张实现卡跑在哪个 harness/model，由四段**写死在代码里**的规则按固定顺序
拼出（`scripts/tide-run-backlog.mjs::resolveCardHarness`）：

1. escalation：二连 no-deliverable → 强切 claude（`lib/no-deliverable-escalation.js`）
2. 卡声明 `harness:` → 原样（tasks.yaml 手写；69 张实现卡里仅 10 张声明过）
3. 大卡保护：`acceptance≥3 或 files≥4` → claude（`lib/harness-tiering.mjs:18`
   阈值硬编码）
4. 岗位偏好 `rolePrefs`（`~/.facet/harness.json`，可按岗改 harness+model）
5. 兜底：上述都没有 → doubao

问题不在缺一个开关，在**形状**：

- **规则与代码耦合**：阈值 3/4、顺序、换人条件全在 JS 里。用户要「不同情况
  派不同 harness+model」得改代码发版，而这本来就该是数据（一张规则表）。
- **model 和 harness 不联动**：rolePrefs 的 model 只在 `rolePref.harness ===
  最终 harness` 时才用，否则回落到 `models.<harness>` 的单一值——「claude 的
  返修卡用 opus、首派用 fable」这种需求表达不出来。
- **rework 无差异化**：返修重派 = 同卡原路由，失败过的卡回到把它跑挂的那档
  配置（busy-fallback 只补了 timeout 一个特例）。
- **不可观测**：看板只能说「这张卡现在跑在 X」，说不出「为什么是 X、哪条规则
  命中的」——`rolePreferenceFor` 的 `via` 只覆盖到岗位层。

## What（三件）

### A. 路由规则表（数据驱动，替代硬编码阈值）

`~/.facet/dispatch-policy.json`（env `TIDE_DISPATCH_POLICY` 覆盖）：
规则数组，按序取首个命中；**空/缺文件 = 今天的顺序逐字节等价**（旧行为就是
内置默认规则表本身，不是另一条代码路径）。

```json
{ "schema": "tide-dispatch-policy/v1",
  "rules": [
    { "id": "escalate", "when": {"escalation": "any"}, "harness": "claude" },
    { "id": "declared", "when": {"declared": true}, "harness": "$declared" },
    { "id": "big-card", "when": {"minAcceptance": 3}, "harness": "claude" },
    { "id": "big-files", "when": {"minFiles": 4}, "harness": "claude" },
    { "id": "rework", "when": {"attempt": {"gte": 1}}, "harness": "claude", "model": "opus" },
    { "id": "implementer-default", "when": {"role": "implementer"}, "harness": "doubao" },
    { "id": "fallback", "when": {}, "harness": "doubao" }
  ] }
```

- `when` 可组合：`role` / `kind`(implement|review|verify) / `attempt`(gte) /
  `escalation` / `declared` / `minAcceptance` / `minFiles` / `busy`(harness 忙,
  接 tide-harness-busy-fallback 的 health 读数)；
- 引擎是纯函数 `routeCard(inputs, policy)` → `{harness, model, ruleId}`，node --test
  直接覆盖；`resolveCardHarness` 改调它，返回值多一个 `ruleId` 供看板展示
  「为什么是它」；
- **判据：内置默认规则表的解析结果 ≡ 今天 resolveCardHarness 的输出**（fixture
  对拍 20 张真实卡快照，逐字节相等）——解耦不改变现状行为，只改变它的存放位置。

### B. model 跟随规则（harness 与 model 联动解析）

规则可同时给 `model`（如 rework → claude + opus）。校验沿用 role-prefs 的
同款跨家族拒收（`harnessKnowsModel`）；不给 model 时逐层回落：
`rule.model > rolePrefs[role].model(若 harness 同家) > models[harness] > harness 默认`。
rework 档的「换更强的模型而不是重复同一个」由此第一次可表达。

### C. 写面与读面

- 写面：`tide policy show|set|rule-add|rule-rm`（CLI）+ 看板 PUT
  `/api/tide/dispatch-policy`（校验同 CLI，非法规则具名拒收）；改动即时生效
  （每卡解析时读文件，同 rolePrefs）。
- 读面：`tide inspect` 输出每 change 的规则命中计数（「big-card×12 rework×4
  fallback×31」一行）；看板卡详情显示 `ruleId + harness + model + via`。

## 验收判据

1. 规则表空/缺文件时 `routeCard` 输出与现行 `resolveCardHarness` 对拍 20 张
   真实卡快照逐字节相等（`node --test lib/dispatch-policy.test.mjs`）。
2. 一条 `{"when":{"attempt":{"gte":1}},"harness":"claude","model":"opus"}` 规则
   落文件后，下一张 rework 卡的 `task.claimed` 事件 detail 出现
   `ruleId:"rework", harness:"claude", model:"opus"`（fixture 台账）。
3. 非法规则（未知 harness / 跨家族 model / when 键拼错）被 CLI 与 PUT 双面
   具名拒收，文件字节不变；`when` 键拼错判为非法（防「静默永不命中」——
   一条永远不命中的规则是比没有更坏的配置）。
4. inspect 行出现且规则计数之和 = 本轮派发卡数。

## 不做

- 不做 per-card 运行时自适应（模型调用中换 harness）——那是 turn 内部的事。
- 不删 rolePrefs：岗位偏好仍是规则表 `when.role` 之下的默认值层，两轨并存，
  看板同一页展示。
- 规则表不做热重载 watcher（每卡读文件已足够新鲜，文件 4KB 级）。

## Open Questions

- rework 规则默认值（claude+opus 还是 claude+fable）上线前用一周台账跑对照再定；
  规则表机制先上，值可以随时改（这正是解耦的意义）。
