# harness 路由：三车道 / 别名 / 配置 / 死线 / 429 / 排障（agent 用）

用户 2026-12-20 点名的优化点：这些事实散在代码与事故记录里，一次派发排障要考古三天。
本文件把它们收成一处。矩阵与凭证陷阱见同目录 `harness-matrix.md`，两者互补。

## 一、三车道（体量自动分层）

`scripts/lib/harness-tiering.mjs`（纯函数，有单测）：

```
SIZE_TIER_HARNESS = { big: "doubao-cdp", small: "doubao-acp" }
大卡 = acceptance ≥ 3 或 files ≥ 4；否则小卡。
```

- 卡级 `harness:` 声明优先于分层；分层优先于岗位偏好；岗位偏好优先于阶梯。
- `claude-acp` 是两家豆包都不可用时的兜底（429/健康读数坏）。
- 依据（2026-12-20 用户裁决）：大卡要 CDP 长回合稳定通道；小卡走原生 ACP 更省冷启动。

## 二、命名：`<产品>-<接入面>` 与别名

tide 通道名 = `<产品>-<接入面>`：`doubao-cdp`（豆包桌面 CDP）/ `doubao-acp`（豆包原生
ACP）/ `claude-acp`（claude agent acp）。旧名 `doubao`、`claude` 在台账注册时由
`lib/harness-alias.js` 归一（`canonicalHarnessName`），一个通道只落一个桶——限额、
429 冷却、健康读数、记账都按归一后的名字分桶。给 `facet chat` 的最终名用
`facetHarnessName`（`doubao-cdp → doubao`）。

## 三、配置面（`~/.facet/harness.json`）

```json
{
  "priority": ["doubao-cdp", "doubao-acp", "codex-acp"],
  "models": { "doubao-cdp": "DeepSeek V4.1 Flash", "doubao-acp": "..." },
  "limits": { "total": 32, "perHarness": {...}, "perHarnessPerHour": {...} },
  "rolePrefs": { "<role>": { "harness": "doubao-acp", "model": "..." } }
}
```

- `facet harness list` 读的就是这份；`tide role list` 显示岗位实际解析结果。
- 跨家族模型名（fable@doubao）在台账注册时就被拒，不当配置错误重试。

## 四、死线（回合超时）

- 默认 `TIDE_TURN_DEADLINE_MS`；豆包高峰排队时由 pump 环境变量
  `TIDE_TURN_DEADLINE_MS_DOUBAO[_CDP]`（launchd plist 当前 35 分钟）放宽。
- burn-detection 独立于死线：零进度回合照样被砍，放宽死线不等于放任空转。

## 五、429 与健康阶梯

- 429（`Too many requests` / error code 710022004）= 通道限流，不是卡坏：
  `lib/harness-health.js` 记 busy 率，`lib/harness-ladder.js` 沿
  `DEFAULT_LADDER = doubao-cdp → doubao-acp → claude-acp` 换手。
- 换手是**换通道重跑同一张卡**，台账记 `task.escalated`；同一棵树上重判会得同一结论，
  不要靠 force-redo 硬刚 429。
- 一次回合 429 后冷却该通道（按归一后的名字），阶梯末端仍失败才 settle failed。

## 六、排障速查

| 症状 | 先在哪儿看 | 常见真因 |
|---|---|---|
| `ACP doubao transport failed … CDP is unavailable at 127.0.0.1:9225` | `curl 127.0.0.1:9225/json/version` | 豆包桌面被退出/重启后没带 CDP：`osascript -e 'tell application "Doubao" to quit'` 不成时 `open -a Doubao`，再 `doubao --platform doubao cdp launch --yes` |
| 卡 `failed`，error 含 `spawn facet ENOENT` | lane 环境 PATH | `FACET_BIN` 必须绝对路径（plist 已钉 `/opt/homebrew/bin/facet`） |
| 回合超时但模型侧正常 | `tide show <task>` 事件流 | 排队吃预算 → 抬 `TIDE_TURN_DEADLINE_MS_DOUBAO`；零进度 → burn-detection 正常砍，别抬 |
| 全部通道都在 429 | `tide budget status` | 等窗口；阶梯末端 `codex-acp` 兜底（perHarnessPerHour unlimited） |
| 通道名在两个桶里各记一次 | 台账 `session_budget` | 有人绕过了 `canonicalHarnessName` 注册——按 bug 修，别加白名单 |

## 七、代码坐标

- 分层：`scripts/lib/harness-tiering.mjs`（`tieredHarnessBySize` / `isBigCardTask`）
- 别名：`lib/harness-alias.js`（`canonicalHarnessName` / `facetHarnessName`）
- 阶梯：`lib/harness-ladder.js`（`DEFAULT_LADDER` / `escalationTarget`）
- 健康：`lib/harness-health.js`（`harnessHealthOf` / `busyTimeoutRateFromEnv`）
- 解析：`scripts/tide-run-backlog.mjs` `resolveCardHarness`（换人 > declared > agent > tiered > rolePref > 阶梯）