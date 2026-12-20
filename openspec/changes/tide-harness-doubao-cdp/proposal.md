---
story: none
story_exempt_reason: "纯工具/测试基建：机制面：tide harness 通道名规范（<产品>-<接入面>）——旧名 doubao 正名为 doubao-cdp（桌面端 CDP 桥通道），限额/429 冷却/健康/换人阶梯/记账按规范名分桶；产品故事由 tide 蓝图另行承接"
---

# Proposal: tide-harness-doubao-cdp — tide 通道名规范：doubao → doubao-cdp

## Why（2026-12-20 15:05 用户拍板「现在就改名吧，建议规范点」）

- 现行 tide harness 名 `doubao` 一个名字管两个接入面：官方 ACP CLI（`doubao acp serve`）与 14:35 接线的桌面端 CDP 桥通道（`scripts/acp-cdp-bridge.mjs`，`FACET_ACP_BIN` 注入，见 tide-acp-cdp-bridge）。
- 限额、429 冷却（`~/.facet/dispatch/harness-429.json`）、健康读数（harness-health）、换人阶梯（`harness.json` 的 `priority`）、台账记账（`session_budget.agent` / `task.claimed.agent=backlog-*`）都按 harness 名分桶——通道名要把「走哪个接入面」说清楚，两通道的诊断/限流/降档才可归因。
- 14:46–14:52 CDP 桥首轮实测：429 是**账号级**（桌面通道与 CLI 共用配额）——但分桶名仍应实名到接入面（事故记录/冷却/配额观测按名取数）。

## 命名规范（本次拍板）

- **tide 通道名 = `<产品>-<接入面>`**，小写 kebab：
  - `doubao-cdp` — 豆包桌面端 CDP 桥通道（`scripts/acp-cdp-bridge.mjs` → `doubao sessions create`）
  - `claude` — Claude Code ACP（不变）
  - 旧名 `doubao` = `doubao-cdp` 的**旧别名**（迁移期保留，解析边界归一）
- facet 侧不变：`facet chat --harness doubao` 仍只认 catalog harness 的 `doubao`（facet CLI 的 ACP 集合 / MCP 传输面按 catalog 名分派）。`doubao-cdp` 是 **tide 车道名**：经 `facetHarnessName()` 映射回 `doubao` 再传 `--harness`，桥仍由 `FACET_ACP_BIN` 注入。

## What Changes（15:10 已按例外流程 break-glass 落地 main）

1. **新增 `lib/harness-alias.js`**（纯函数、零 IO）：`HARNESS_ALIASES={doubao:"doubao-cdp"}`、`FACET_HARNESS_OF={"doubao-cdp":"doubao"}`、`canonicalHarnessName` / `canonicalHarnessList` / `facetHarnessName` / `legacyHarnessNames`；**新增 `lib/harness-alias.test.js`**（node --test，4 例）。
2. **`scripts/tide-run-backlog.mjs`**：
   - `resolveCardHarness` 解析边界归一：declared / agentDecl / rolePref / priority 阶梯 / fallback 全走 `canonicalHarnessName`（一个通道一个桶：限额、429 冷却、健康、换人阶梯、记账）；
   - facet chat 调用改 `--harness facetHarnessName(taskHarness.harness)`（doubao-cdp → doubao）；`FACET_ACP_BIN` 注入条件、raw-acp `localAcpSpawnSpec` 同映射；`DEFAULT_TURN_MS` 加 `doubao-cdp`；`resolvePreferredHarness` 的 available / priority 也归一（否则 priority 里的 doubao-cdp 对不上 catalog id 列表）。
3. **`scripts/tide.mjs`**（`tide ask` 路径）：同规则——规范名记账/落事件、facet 名传 CLI；**`scripts/tide-drive.mjs`**：`readPlanMeta` 的声明 harness 归一（批次分组与 `--harness` 一致）。
4. **`scripts/lib/harness-models.mjs`**：`KNOWN_HARNESS_MODELS` 登记 `doubao-cdp`（与 doubao 同模型面：DeepSeek V4.1 Flash / 豆包 2.1 Lite）→ `KNOWN_HARNESSES` 接纳 tasks.yaml / rolePrefs 声明。
5. **`lib/harness-ladder.js`**：`DEFAULT_LADDER.priority` `["doubao","claude"]` → `["doubao-cdp","claude"]`（与 harness.json 缺省一致）。**`lib/dispatch-policy.js`**：`$declared`/`$rolePref` 取值归一到规范名（与 resolveCardHarness 对拍等价）、`chooseModel` 比较归一。
6. **`scripts/lib/dynamic-deadline.mjs`**：`TIDE_TURN_DEADLINE_MS_DOUBAO` 旧 env 名对 `doubao-cdp` 仍生效（tide-launch.sh 的 export 是泵启动时定的，改脚本不回溯已跑进程）；**`scripts/tide-launch.sh`** 追加 `export TIDE_TURN_DEADLINE_MS_DOUBAO_CDP=2100000`（下次启泵生效）。
7. **机器配置（不入库，已备份 `*.bak-20261220-151013-pre-doubao-cdp`）**：`~/.facet/harness.json` 的 `models` / `priority` / `limits.perHarness` / `limits.perHarnessPerHour` / `rolePrefs`（7 岗位）全 `doubao` → `doubao-cdp`；`~/.facet/dispatch/harness-429.json` 的 `doubao` 冷却键改名 `doubao-cdp`（沿用 until）。
8. **测试期望更新**（旧名作为输入保留，正好测别名归一）：`lib/no-deliverable-escalation.test.js`、`scripts/test-agent-harness-layer.mjs`、`lib/dispatch-policy.test.mjs`、`lib/batch-plan.test.js`、`scripts/test-idle-round-churn.mjs` 的 `doubao` 期望 → `doubao-cdp`。

## Out of Scope

- 不改 facet CLI（catalog 无 `doubao-cdp`；`facet harness set-default` 的 known 列表仍只认 catalog id——直接编辑 `~/.facet/harness.json` 不受影响，另案）。
- 不批量改写既有 50 份 `openspec/changes/*/tasks.yaml` 的 `harness: doubao` 声明（旧名=别名，解析边界归一；新 change 直接写 `harness: doubao-cdp`）。
- 不做台账迁移（旧卡 declared doubao 解析时归一；`session_budget.agent` 历史行留在 doubao 桶自然过期）。
- 不重启泵（每条 lane 新起 node 进程读新代码与新配置；泵进程内已 export 的旧 env 由 `legacyHarnessNames` 兼容）。

## 落地记录（break-glass，2026-12-20 15:10:13）

- 一次性写入：新增 `lib/harness-alias.js` + `lib/harness-alias.test.js`；patch `tide-run-backlog.mjs` / `tide.mjs` / `tide-drive.mjs` / `harness-models.mjs` / `dynamic-deadline.mjs` / `tide-launch.sh` / `harness-ladder.js` / `dispatch-policy.js`；重写 `~/.facet/harness.json` 与 `harness-429.json`（备份如上）。
- 验证：`node --test lib/harness-alias.test.js` 4/4；相关 44 个测试文件全绿；`node --check` 全过；`openspec validate tide-harness-doubao-cdp --strict` valid。
- 观察：15:10:13 起 drive 新拉起 lane 已写 `(doubao-cdp)`；15:11:30 lane 日志 `harness=doubao-cdp model=DeepSeek V4.1 Flash`；冷却期内正确 `budget=rate_limited_cooldown`。