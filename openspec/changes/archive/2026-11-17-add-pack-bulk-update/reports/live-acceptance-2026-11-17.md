# 真机验收 — add-pack-bulk-update

对象：`https://platform.finddatatech.cloud`，账号 `aloadtree@gmail.com`。
镜像：`ccr.ccs.tencentyun.com/law-bench/platform:sha-0af2d3b`（digest sha256:dd24a0b1）。
滚版：`fd-infra-deploy` 04b39dc（同片五处）。

## 4.2 批量更新全链（PASS）

**制造条件**：该 cell 已装 54 个包，其中 2 个落后于市场最新：

| 包 | 已装 | 最新 |
|---|---|---|
| Meta Optimizer（优化团队） | v13 | v14 |
| ERP warehousing & distribution watch cluster（ERP 仓配分销值守团队） | v1 | v2 |

**实测序列**：

```
1  打开 /agents?tab=mine
   → my-packs-updates-strip 可见
   → 计数文案「2 个可更新」
   → 按钮「全部更新」，disabled=false

2  点击「全部更新」
   → 1.2s 时按钮文案「正在更新 2/2」且 disabled=true        （D1 串行进度 + 防重复触发）

3  结果面板出现
   → 「优化团队 · 已更新」
   → 「ERP 仓配分销值守团队 · 已更新」                      （D3 逐条如实回执）

4  结束后
   → 计数条消失（stripVisible=false），无残留计数            （真实反映剩余为 0）
```

## 对照设计决策

| 决策 | 实证 |
|---|---|
| D1 串行走既有安装链 | 两条结果各自 updated，无新增服务端调用 |
| D2 计数与单包徽标同源 | 计数 2 == 市场上实际落后的包数 2 |
| D3 三态回执 | 两条均 `updated`（本轮无失败/已最新样本，分支由单测覆盖） |
| D4 市场不可达不显示计数 | 本轮市场可达，降级分支由单测覆盖 |

## 未在真机覆盖、由测试覆盖的分支

本轮两条都成功，真机上没有失败样本（需要注入市场故障）。这两个分支由
`scripts/test-pack-bulk-update.mjs` 覆盖（8 条断言全绿）：

- **失败不中断**：第二个包抛错 → 第三个仍被调用，且失败项带原因
- **`already-latest` 不算失败**：执行时市场版本已等于已装版本 → 记 already-latest 且不重装
- 另含：市场缺该 pack 时不虚构升级、同版本不算更新、串行顺序与进度计数

最初版本曾写「由单测覆盖」而当时并没有那些单测——逻辑抽到
`web/src/lib/pack-bulk-update.ts` 后才有（web 包没有测试框架，所以把判定逻辑
拆成纯函数用仓库既有的 `node --test` 覆盖）。

## 第二次上产后的完整闭环（镜像 sha-a0ebbad）

镜像：`sha-a0ebbad`（digest sha256:a8eebd3c），滚版 `fd-infra-deploy` c4356df。

1. **0 可更新时不显示计数**：cell 已装 56 包全部最新 → `my-packs-updates-strip` 不渲染
   （spec 要求：没有待办不制造噪音）。
2. **制造 1 个可更新**：故意把团队架构师降到 v8（市场 v9）→ 计数条出现「1 个可更新」。
3. **一键更新**：点击 → 结果「团队架构师（官方种子） · 已更新」→ 已装版本回到 v9 →
   计数条消失。

至此 spec 里「计数可见 / 一键更新 / 逐条回执 / 无待办时静默」四条主路径全部真机走过。
