## Why

报数 digest 上线后第一次真投递（2026-11-13 08:44Z，cell `1da519d4c1c0bf89`，11 条订阅全部 `sent`），内容是两个缺陷叠在一起，订阅了也读不出东西：

```
集群日报 · 跨境电商政策盯梢集群
拍板待决: 1 项 · 集群状态: active
· 政策巡检员: 政策条目=[object Object]，头条=[object Object]
· 简报主编: 日报要点=[object Object]，覆盖路数=[object Object]
· 投稿岗: 草稿=[object Object]
近24h: 7 回合/6 实例 · token 8124/4998
```

1. **槽位全是 `[object Object]`。** 渲染器写的是 `String(v).slice(0,24)`，而报数合约里的指标值不是裸标量，是 `{value}` / `{value, delta}` 对象——近 7 天 316 条报数的形状只有这两种（`{"value":164}`、`{"delta+value":152}`），没有一条是标量。所以**每一个槽位、每一条 digest 都必然渲染成 `[object Object]`**，不是偶发。
2. **投递会话标题是 `New chat`。** `recordMessage(sessionId, "assistant", body, …)` 在会话不存在时按 role 定标题，而 title 只从 `user` 角色的内容派生——assistant 一律 "New chat"。11 个 digest 会话在侧栏并排全是 "New chat"，主人无从分辨哪条是哪支队伍。

两处都是渲染/落账层的局部缺陷，不改投递链路、不改订阅关系。

## What Changes

- 槽位渲染 SHALL 解开报数指标的对象形状：取 `value` 为主值；`delta` 只在**短**（≤16 字）时以括号附上，长句 delta 不进 digest（它留在报数车道里，digest 只做可扫读摘要）。数组与其它非标量 SHALL 有确定性的呈现，SHALL NOT 落到 `[object Object]`。
- digest 投递 SHALL 把会话标题写成内容首行（`集群日报 · <集群名>`），且 SHALL 只在会话**新建**时写标题（主人手动改过的标题不被后来的周期覆盖）。

## Capabilities

### New Capabilities

（无。）

### Modified Capabilities

- `fleet-owner-iteration`：「报数日报/周报订阅」补两条可核对的呈现要求（槽位取值、会话标题）。

## Impact

- `server/fleet-digest.js`：`renderDigest` 的槽位格式化 + `runDueDigests` 的投递标题。
- 测试：新增 `scripts/test-fleet-digest-render.mjs`（对象形状表、长短 delta、数组、标题只在新会话写）。
- 产线：下一次 tick 起 digest 可读；历史 11 条已投递会话内容不变（append-only 事实，不回改）。
