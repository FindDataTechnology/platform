---
story: none
story_exempt_reason: "纯工具/测试基建：tide harness 三车道路由（大→doubao-cdp、小→doubao-acp、claude-acp 兜底）+ tide-dispatch skill 路由文档；产品故事由 tide 蓝图另行承接"
---

# Proposal: tide-harness-three-lane-routing — harness 三车道路由（按卡体量分流）

## Why（2026-12-20 用户拍板）

- 用户原话：「你把大型任务派发给 doubao-cdp，小型任务派发给 doubao-acp，claude-acp 用来兜底，保证开发效率」。
- 此前（tide-harness-doubao-cdp，15:10）只完成「通道命名规范 + 旧名归一」，缺省阶梯是 `[doubao-cdp, claude-acp]`，体量分层指向旧名 `claude` / `doubao`（两头都还压着旧语义）。
- 用户同时点破过程成本：「如果你要花这么久搞清楚这些，我觉得这是一个 tide 的 skills 的优化点……这些应该是 skills 里就写清楚的啊」——三车道与别名的规则必须写进 `tide-dispatch` skill，不靠口口相传/考古。

## 三车道定义（唯一真源）

| 车道名（tide） | facet catalog 名（`facet chat --harness`） | 接入面 | 职责 |
|---|---|---|---|
| `doubao-cdp` | `doubao`（`FACET_ACP_BIN` 注入 `scripts/acp-cdp-bridge.mjs`） | 豆包桌面端 CDP 桥（`doubao sessions create`） | **大型任务**（acc≥3 ∨ files≥4） |
| `doubao-acp` | `doubao`（**不**注入桥 → 原生 `doubao acp serve`） | 豆包官方 ACP CLI | **小型任务**（其余 / 空卡） |
| `claude-acp` | `claude` | Claude Code ACP | **兜底**（换人阶梯终点） |

- 旧名别名（解析边界归一，一个通道只落一个桶：限额 / 429 冷却 / 健康 / 记账 / 阶梯）：`doubao → doubao-cdp`、`claude → claude-acp`；`doubao-acp` 没有旧名。
- 缺省阶梯（`DEFAULT_LADDER.priority` 与 `~/.facet/harness.json` 的 `priority` 一致）：`["doubao-cdp", "doubao-acp", "claude-acp"]`；换人 / 忙时偏置 / 429 降档沿阶梯走下一家，终点 `claude-acp` 即兜底、也是 `dispatch_exhausted` 判据的阶梯终点。

## What Changes

1. **`lib/harness-alias.js`**：`HARNESS_ALIASES={doubao:"doubao-cdp", claude:"claude-acp"}`；`FACET_HARNESS_OF={doubao-cdp:"doubao", doubao-acp:"doubao", claude-acp:"claude"}`；`legacyHarnessNames`：doubao-cdp→`["doubao"]`、claude-acp→`["claude"]`、doubao-acp→`[]`。
2. **`scripts/lib/harness-tiering.mjs`**：`SIZE_TIER_HARNESS={big:"doubao-cdp", small:"doubao-acp"}`；新增 `tieredHarnessBySize({acceptance, files})`（acc≥3 ∨ files≥4 → big，否则 small，`via:"tiered"`）；`tierHarnessForCard` declared 分支返回 canonical 名；`TURN_DEADLINE_MS` 扩到三车道（claude/claude-acp 40min，doubao/doubao-cdp/doubao-acp 20min）。
3. **`lib/no-deliverable-escalation.js`**：`decideCardHarness` 优先级改为 **换人 > declared > agent > tiered > rolePref > 阶梯主力**；`ESCALATE_TO = "claude-acp"`（缺省兜底终点；正常换人仍按 `escalationTarget` 从阶梯派生）。
4. **`lib/harness-ladder.js`**：`DEFAULT_LADDER.priority = ["doubao-cdp","doubao-acp","claude-acp"]`。
5. **`scripts/tide-run-backlog.mjs`**：`resolveCardHarness` 用 `cardTierInputOf` + `tieredHarnessBySize` 算 tiered 传入 `decideCardHarness`；`FACET_ACP_BIN` 注入条件收窄为 `taskHarness.harness === "doubao-cdp"`（`doubao-acp` 不注入桥，走原生 ACP CLI）；429 冷却查找兼容 `legacyHarnessNames` 旧键、阶梯降档归一；`DEFAULT_TURN_MS` 补 `doubao-acp` / `claude-acp`。
6. **`scripts/lib/dynamic-deadline.mjs`**：`envHardKey` 非字母数字归一为 `_`（修 `doubao-cdp` 读不到 `TIDE_TURN_DEADLINE_MS_DOUBAO_CDP` 的 bug）；`TIDE_TURN_DEADLINE_MS_DOUBAO` 旧 env 仍由 `legacyHarnessNames` 兼容。
7. **`scripts/lib/harness-models.mjs`**：`KNOWN_HARNESS_MODELS` 登记 `doubao-acp`（同 doubao 模型面）与 `claude-acp`（同 claude-code 模型面）。
8. **`lib/dispatch-policy.js`**：新增派生变量 `$tiered`（体量分层去向）与 `$escalateTo`（阶梯里 base 的下一家，读 `inputs.baseHarness`）；`BUILTIN_DEFAULT_RULES` 更新为 escalate→$escalateTo、declared→$declared、big-card/big-files/fallback→$tiered（与 resolveCardHarness 对拍等价，rolePref 落到 tiered 之下）。
9. **机器配置（不入库，已备份 `*.bak-20261220-153555-three-lane`）**：`~/.facet/harness.json` 的 `models`/`priority`/`limits`/`perHarnessPerHour` 三车道化、`rolePrefs:{}`（清空旧的 7 岗位全 doubao-cdp，否则压过体量分层）；`~/.facet/dispatch/harness-429.json` 键 `claude → claude-acp`。
10. **测试期望对齐**：`lib/harness-alias.test.js`、`scripts/test-harness-tiering.mjs`、`scripts/test-harness-tiering-boundary.mjs`、`lib/no-deliverable-escalation.test.js`、`lib/dispatch-policy.test.mjs`、`lib/batch-dispatch.test.mjs`、`scripts/test-agent-harness-layer.mjs`、`scripts/test-idle-round-churn.mjs`、`lib/harness-health.test.mjs`。
11. **tide skills 文档**（`~/.agents/skills/tide-dispatch/`，不在仓库内）：新增 `references/harness-routing.md`（三车道/别名/配置/死线/429/排障命令）；`SKILL.md` 引用它并升版本；`references/harness-matrix.md` 标注旧名口径与新路由文档的入口。

## Out of Scope

- 不改 facet CLI / catalog（facet 仍只认 `doubao` / `claude`；`facetHarnessName()` 负责映射）。
- 不迁移台账历史行（旧 declared / rolePrefs 名字在解析边界归一）。
- 不改 `tide-launch.sh` 的 env（claude-acp / doubao-acp 走动态死线；doubao-cdp 已有 `TIDE_TURN_DEADLINE_MS_DOUBAO_CDP=2100000`）。
- 不重启泵（每条 lane 新起 node 进程读新代码/新配置；泵进程已 export 的旧 env 由 `legacyHarnessNames` 兼容）。

## 落地记录

- 代码在 2026-12-20 15:3x–15:5x 直接写入主树（break-glass：泵在跑、旧两车道语义与用户新指令冲突，先落地再走本 change 留痕）。
- 验证：`openspec validate tide-harness-three-lane-routing --strict` valid；相关 9 个测试文件全绿（含新增 `tieredHarnessBySize` 用例）；`scripts/test-budget-window-suggestion.mjs`（未跟踪的他人 WIP）与 `scripts/test-fleet-bridge-by-role.mjs`（fleet-packs 外部包新增 `tide-operator` 第 7 岗，早于本轮）失败与本 change 无关。

## 2026-12-20 23:xx 追补（用户拍板：CDP 恢复 + 大卡 fallback 优先 claude）

- 用户原话：「豆包cdp恢复了，你让他开始接受派活，大卡如果豆包cdp不行，优先派claude」。
- 处置 1（机器配置）：备份 `~/.facet/dispatch/harness-429.json` 为 `harness-429.json.bak-20261220-cdp-reenable`，清掉其中 `doubao-cdp`/`doubao` 冷却键（原 until 23:14:42）；`doubao cdp status --json` 返回 `available: true`（127.0.0.1:9225，浏览器 Chrome/147），CDP 通道立即重新接受派活。
- 处置 2（代码，break-glass 直改运行文件 + 同 change 留痕）：`scripts/lib/harness-tiering.mjs` 新增 `isBigCardTask` / `choose429FallbackHarness`；`scripts/tide-run-backlog.mjs` 的 `resolveCardHarness` 对大卡（acc≥3 ∨ files≥4）base=doubao-cdp 时，将阶梯里 `doubao-acp` 与 `claude-acp` 交换（失败换人/超时换人/忙时偏置先到 claude-acp），`applyHarness429Fallback(..., { big })` 在 doubao-cdp 429 冷却时优先 claude-acp（claude 也不可用才退其他可用，再不行拒绝）；小卡 doubao-acp 路径不变。
- 验证：新增/更新 `scripts/test-harness-tiering.mjs`、`lib/no-deliverable-escalation.test.js` 覆盖大卡 429/空转/单次 timeout → claude-acp 与小卡不受影响；相关 4 个测试文件 **89/89 pass**；`openspec validate tide-harness-three-lane-routing --strict` 通过。
- 说明：三车道缺省阶梯仍 `[doubao-cdp, doubao-acp, claude-acp]`（小卡用），大卡 fallback 仅在 resolver 侧按体量优先 claude-acp，不改全局 priority。
