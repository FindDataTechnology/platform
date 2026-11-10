# 裁决单 · 三项待决（2026-11-10）

> 这三项都**不在代码里**：代码侧该做的已经做完并上产（现网 `sha-4d5662e`），
> 剩下的都是"要不要做、愿不愿意承担这个代价"。逐条勾选即可，勾完我按选择执行。
>
> 背景文档：`docs/multi-agent-collaboration-explore.md` 八·六（交接清单）与 L1/L2/L3 小节。

---

## L1 · `cell 1da519d4` 的日额度已打满：抬不抬？

**事实**（实测，非估算）

| 项 | 值 |
|---|---|
| `deepseek-v4.1-flash` 日额度 | **8,070,816 / 8,000,000 = 101%** |
| 窗口边界 | `2026-11-10T00:00:00Z`（UTC 日界 = 北京时间 08:00 重置） |
| 同 cell 的 `deepseek-flash` | **0 / 20,000,000**（完全空闲） |
| 其它 cell 同日用量 | `3fdc` 24%、`6db2` 8%、其余 0% |

**核对（2026-11-10 11:58Z 实测，额度已跨过 00:00Z 日界重置）**

- ✅ **"日额度打满"这个前提已经不成立**：`model_budget` 里该 cell 的 `deepseek-v4.1-flash`
  **日限已是 20,000,000**（不是文中早期的 8,000,000），当前 `used=4,897k / 20,000k = 24%`；
  月度 **29,838k / 80,000k = 37%**。日窗口下次重置 `2026-11-11T00:00Z`。
  → **也就是说：额度上限在某个时点被抬过（不是我改的，我未动过 `limit_tokens`）**，本条已从"正在发生的问题"变成"曾经发生过的事故记录"。
- ✅ 兜底代码在产线：`pickBudgetFallback`（`4105186d8`，`test-budget-fallback` 8/8），
  实测 20:07Z 回合落到 `deepseek-flash`。
- ✅ glm 降序在产线：代码 `2e3df7a11`（队尾 12/13）+ 该 cell 的 `volcesOverride` 已改（15/16）——
  **两层都改才算数**，只改代码会被 override 遮蔽。
- **差什么**：无。若你仍要抬额度（选项 A/B/C），是**多余动作**；默认建议改为 **D（不动）**。

**代码侧已经做了**：额度打满时不再整轮跳过——`pickBudgetFallback` 从 roster 补一个仍有额度的模型
（实测回合落到 `deepseek-flash`）；`glm-5.3-flash`（96% 失败）已降到队尾。
所以**现在不是"停摆"，是"降级运行"**：能用，但落在没验证过的模型上。

**选项**

- [ ] ~~**A 抬日额度**~~（已无必要：日限已是 20M）。原选项：把日限从 8M 抬到 12–16M。
- [ ] **B 给主力 cell 单独模型池/账号组**：隔离用量，其它 cell 不受影响。代价：要动网关账号组配置。
- [ ] **C 降该 cell 节奏频率**：减少回合数。代价：巡检覆盖度下降。
- [x] **D（默认，已按此执行）不动，靠兜底**：日限已被抬到 20M、当前用量 24%，"101%" 的旧前提不再成立。

**不决策的后果（已更新）**：**当前无后果**——日限 20M、用量 24%，跨过 00:00Z 也没再打满；
兜底与 glm 降序都在产线。仅当某天再次接近日限时，回合会降级到 `deepseek-flash`（能跑，但结论质量未验证）。
**观测判据（若再次接近）**：`skipped/budget_exhausted` 是否出现；跨 1 个完整 UTC 日看。

---

## L2 · `usage_output` 恰好 128 tokens 的根因：要不要抓一次包？

**事实**（24h 实测）

| 输出 tokens 区间 | 条数 |
|---|---|
| `==128` | **96** |
| `129–255` | **10** |
| `256–1k` | 119 |
| `≥1k` | 56 |

尖峰在 128，但**不是严格上限**（129–255 仍有一条尾巴）。

**核对（2026-11-10 11:58Z 实测，24h 544 回合）**

- ✅ 分布复核（数字比文中的更新）：`==128` **108** 条、`129–255` **15** 条、`256–1k` **140**、`≥1k` **51**、`<64` 1 条。
  尖峰仍在 128 且**仍有尾巴**（129–255 有 15 条），与"不是严格上限"的判断一致。
- ✅ 已排除三项的提交依据：title 上限 64 见 `dsh-base/cordis.patch.yml:68`；
  平台侧 `maxTokens` 只作 run 预算字段（`server/fleet-handoffs.js:85`、`server/fleet-orchestration.js:29-44`）；
  桩判据本身落库于 `436d270d4`（`test-stub-turn` 7/7，反证两处）。
- **差什么**：**仍缺一条带 provider 响应头的样本**（`finish_reason` / 生效的 `max_tokens`）。
  平台只能看到 dsh 归一化后的 `usage`，128 在到达平台前已定型——**这不是时间窗问题，是抓包问题**。
  该缺口**不阻塞**任何已上线判据。

**已排除**：① `dsh-base` 的 `session-title-llm` 上限是 **64**，不是 128；② 全局 `max_tokens` 截断；
③ 平台侧无写死 128 的 `maxTokens`（`server/`、`dsh-profile.js`、`lib/` 全扫，`maxTokens` 只作 run 预算字段）。

**选项**

- [ ] **A（默认）抓一次包**：在网关那一跳（`127.0.0.1:32080`）抓一条带 `finish_reason` / `max_tokens` 的完整响应。
  代价：要临时开抓包或加日志，需要你授权改动线上网关链路（哪怕只读）。
- [ ] **B 问 provider**：让 volces / OpenRouter 侧给出该请求的 `finish_reason` 与生效的 `max_tokens`。
  代价：等外部响应，不可控。
- [ ] **C 不追**：接受"知道它存在、不影响判据"。

**不决策的后果**：**不影响任何已上线判据**（桩判据只看"输出≤128 ∧ 无文本 ∧ 无工具 ∧ 无报数"四项，
不依赖根因）。但如果 128 是某个上游默认值，那么**所有真正的短回答都会被当成桩**——`test-stub-turn`
的"四项同时"设计要求能挡住这种情况，但仍是一条未闭合的风险。**它不是时间窗问题，是抓包问题**：
抓到 1 条完整响应即可定论。

---

## L3 · `FLEET_OVERFLOW_PREEMPT`（达窗口 95% 提前收口）：开不开？

**事实**（近 6h 成功回合的输入分布，分母取声明窗口 128k）

| 分档 | 条数 |
|---|---|
| `<50%` | 41 |
| `50–80%` | 0 |
| `80–95%` | 0 |
| **`≥95%`** | **10** |

那 10 条的模型侧表现：**输入 131k–168k、输出恰好 128 tokens**——输入把窗口占满、模型没空间作答，
吐了个 128 token 的桩，**回合仍记 `ok`**。

**核对（2026-11-10 11:58Z 实测，24h）**

- ⚠️ **观测字段的覆盖面比文中窄**：`detail.windowFull` 在 24h 里 **0 条**。
  原因是该字段随 `fix-overflow-attribution`（`89c5b0cce`）上线，而"窗口塞满"判定要求
  `outcome.contextWindow` 与 `outcome.inputTokens` 同时存在——只有**走 collectTurn 的回合**才两者都有。
  早前那 10 条 `≥95%` 是我用「输入 tokens ÷ 声明窗口 128k」**离线算**出来的，不是 `windowFull` 字段统计的；
  两者口径不同，别混用。
- ✅ 溢出仍在发生：24h `context overflow` **25 条**（对照 `fix-overflow-attribution` 归档时的 28 条/12h 口径）。
- ✅ 开关与收口路径在产线（`89c5b0cce`，`test-fleet-context-pressure` 20/20），默认关；
  决策依据写入归档 tasks 5.3（"暂不开"＋理由）。
- **差什么**：① 需要一个**能把 `windowFull` 真正打出来的样本**（否则误停率无法量化，只能离线估算）；
  ② 若开启，需 ≥2 个完整 UTC 日观察误停。**当前两者的输入条件都不具备。**

**代码侧已就位**：开关、判定、收口路径、用例全在（默认关）。

**两难**：0.95 阈值会打掉这 10 条伪成功（**收益**）；但 131k–168k 被上游接受说明**窗口因模型而异**，
同一条线也会打到"跑在更宽窗口模型上、本来能完成"的合法回合（**风险**）。两类数据上暂时分不开。

**选项**

- [ ] **A（默认）保持关闭**：继续只用事后判据（桩判据 + 交付契约）标记，不主动拦。
- [ ] **B 开启，阈值放到 0.98**：只拦最极端的，误停面更小、收益也更小。
- [ ] **C 开启 0.95**：接受误停风险，换取立刻止损。

**不决策的后果**：这些回合继续跑满并烧钱（160–454s/条、输入 131k–168k），而且**仍记 `ok`**——
桩判据会在结算时把它们标成 `interrupted`，所以**不会污染通过率**，但**预算已经花掉**。
**最短观测窗口**：若开启，需 ≥2 个完整 UTC 日（每天 250–500 回合）才能同时看到
"伪成功下降"与"误停条数"；不足 2 日时误停率会被单日噪声主导。

---

## L4 · `graphify-out/` 阻断公开快照：怎么处置？

**事实（先说清一件事：不是"别人的未跟踪产物"，我先前说错了）**

| 项 | 值 |
|---|---|
| `graphify-out/` 规模 | **4811 个文件 / 115MB**（`graph.json` 最大，其次是 `cache/`） |
| 是否被 git 跟踪 | **是**——在本地 fork 的 `HEAD`（`5efbc0aae` 线）里 |
| 在 `gitee/release/cell-session-persona` 上 | **0 个文件**（生产发布线没有它） |
| 从哪来 | 合并进来的 mirror 快照提交 `dfaf0bb56`（"Platform snapshot of … f2c66d444"） |
| `.gitignore` 里有吗 | **没有** |

**阻断的确切条件**：**只有当构建源 ref 含它时**才会阻断。这个产物里的 `graph.json` 记录了全仓文件路径，
泄漏扫描把它标成三条违规（`internal CI` / `private repo name` / `internal runbook reference`）。

**而生产出片一直用的是 `--ref gitee/release/cell-session-persona`（不含它）**——
我这次撞上，是因为做泄漏自检时用了 `--ref HEAD`（fork 线，含那个快照提交）。**这一半是我的方法错误。**

**选项**

- [ ] **A（默认）加进快照排除清单**：`EXCLUDE_PATHS` 增 `"graphify-out/"`。
  已实测有效：`--ref HEAD` 构建通过（2188 个文本文件零命中），产物 54MB、不含该目录。
  代价：一行；对所有 ref 生效；发布线上本就没有它，无副作用。

  **验证已固化（可复跑，不是一次性命令）**：

  ```bash
  node scripts/verify-snapshot-exclusions.mjs --ref HEAD
  ```

  它跑**真实的构建器**（不重写排除逻辑），然后断言三件事：
  ① 构建成功；② 七个应排除项全部不在产物里（`graphify-out`、`graphify-out/graph.json`、
  裁决单、缺陷台账、queue runbook、`docs/adr`、`services/ops-console`）；
  ③ 三个控制项**在**产物里（`BUILD-INFO.json`、`README.md`、`docs/CLUSTER_PLATFORM_QUICKSTART.md`）
  ——保证"不在"是**被排除**而不是"构建产出为空"。退出码 0/1，可直接进 CI 或 pre-push。
  （控制项第一版选了 `docs/acceptance-criteria.md`，跑起来才发现它**自己就在排除清单第 161 行**——
  这正是控制项存在的意义。）

  **反证结论（已固化，可复跑）**

  | 步骤 | 命令 | 观测 | 退出码 |
  |---|---|---|---|
  | 正例 | `node scripts/verify-snapshot-exclusions.mjs --ref HEAD` | 7 项 absent + 3 项 control present + `PASS` | **0** |
  | 反例 | 临时删掉 `EXCLUDE_PATHS` 里的 `"graphify-out/"` 再跑 | `graphify-out/graph.json` 命中 `private repo name` / `internal runbook reference`，构建中止 `✗ scrub or exclude` | **1** |
  | 恢复 | 放回该行再跑 | `PASS` | **0** |

  **反证过程中的一个坑（写下来避免复现）**：第一次反证我用
  `node … | tail -5; echo rc=$?` 取码，拿到的是 `0` —— **`tail` 吃掉了脚本的退出码**
  （`$?` 是管道的最后一段）。正确做法是重定向到文件再取码：
  `node … > /tmp/x.log 2>&1; echo rc=$?`（或 `set -o pipefail`）。
  这条和台账里那条「`pytest | tail && commit` 把红当绿推上 main」是同一个坑。

  **`.gitignore` 的作用边界（已同步）**：`.gitignore` 已加 `graphify-out/`，
  但它**只影响未跟踪文件**；在本地 fork 线上这 4811 个文件**已被 git 跟踪**，
  所以 ignore **不会**把它们移出跟踪，也**不会**让它们从已发布的历史里消失。
  真正守住快照的是排除清单 + 上面这个脚本。要彻底清除需 `git filter-repo` 改写历史
  ——那属于选项 B，需要你授权。
- [ ] **B 加 `.gitignore` + `git rm -r --cached`**：只影响未跟踪状态，**不能**让已跟踪的文件消失
  （它已在 fork 的历史里，要走 `filter-repo` 才彻底）。代价：改写本地 fork 历史，且不是我的线。
- [ ] **C 什么都不做**：继续只用 `--ref gitee/release/...` 出片。代价：任何人用 `--ref HEAD`
  做自检都会撞上同一堵墙，并可能误判成"泄漏"。

**不决策的后果**：默认 A 已生效，无后果。若选 C，`--ref HEAD` 的自检路径仍然是坏的——
而那正是"出片前先自检"最自然的方式（本地 fork 常比发布线新）。

**需要的外部输入**：**没有**。这条纯代码/配置，我已按默认 A 落地并验证。
若你想彻底清理（B），需要你授权改写 fork 历史（或接受那份图产物长期留在本地历史里）。

---

## L5 · `wx-alpha` 的停车验证要不要解闸一次？（2026-11-10 晚新增）

> 这条**不是代码问题**：计费停车的判定已经修好并上产（两个 runner + platform 三处 pod 内
> `billingKeyFromHome=1` / `finalStatus=3` / `report-contract.js=1`）。剩下的只是「要不要让它跑
> 一个回合，看停车会不会真的发生」，而**解闸需要 owner 会话**——我没有、也不伪造身份。

**事实**（2026-11-10 19:5x 实测，非估算）

| 项 | 值 |
|---|---|
| 部署级状态（真正生效的闸） | `state: "paused"` —— 注册表 entry 的 `metadata.paused`，`manager` 读它进 `pausedKeys` |
| 它下面那层的 cron job | `job_1794021161960_fzhibc`，`paused: **false**`、`status: scheduled`、`cron: 30 7 * * *`、`nextRun 2026-11-11T07:30Z` |
| 再下一层的 fleet 成员 | `m_1794021161956_ldtxbf`，`cadence.enabled: **true**` |
| 它的计费键（子进程实际用那把） | home `.credentials.yaml` 里 67 位那把 → 打闸门 **403 `SUBSCRIPTION_NOT_FOUND`** |
| runner 路由那把键（探针以前用的） | 30 位那把 → **200** |
| 该 job 上一次失败原因 | `connect the MCP market first — … personal registry credential`（**不是计费 403**） |
| 全环境同形状的失败（7 天 / 全部 cell） | **0 条** —— 所以没有天然样本可等 |

**核对（19:5x 实测）**

- ✅ 判定修好了：探针改用子进程那把 key（`billingKeyFromHome`），词表认 `403 + SUBSCRIPTION_NOT_FOUND
  → no-subscription`；三层前提里每个非决策分支都会写 why。
- ✅ 修复在产：`platform` 片 `billingKeyFromHome=1` / `finalStatus=3` / `report-contract.js=1`，
  `BUILD-INFO.baseCommit=d34e3a8e`（真出处）；两个 runner 同片含修复。
- ✅ 三层归属查实：**cron job 的 `paused` 是 job 级字段，不是 person 级**；现在拦住它的是部署级
  `metadata.paused`，写入口 `gateway/packs.js#pauseAction` 挂的
  `POST /api/packs/:id/deployments/:agentId/resume`。
- ✅ 无误伤：上线后 5 分钟内 `billing_parked` / `-32012` / 分歧 warn 各 0 条。
- **差什么**：**一次 owner 会话**（解闸 + 触发单回合 + 必要时回滚）。

**选项**

- [ ] **A（推荐）你亲手跑三步，我读信号**：你解闸并触发一个回合，我在旁边看日志/事件/健康面并回报。
  代价：你要在场 10 分钟。
- [ ] **B 你授权我用一次会话**（给 cookie/token 或你在控制台会话里代跑命令）：我全程自助，含回滚。
  代价：要把凭据交给我，且我必须能随时 `pause`。
- [ ] **C 不解闸，挂起等键**：先去换 `wx-alpha` 的计费键/补订阅，等它有健康键了再验停车。
  代价：本条长期不闭合；但**没有任何燃烧风险**（它现在是暂停态，0 回合）。

**最小复现清单（A/B 都照这份跑）**

```bash
# 0) 只读前置：修复在片里（三处都要 1 / 3 / 1）
kubectl -n fd-prod exec deploy/platform -c platform -- sh -c \
  'grep -c "export function billingKeyFromHome" /app/agent-runner/compose.js;
   grep -c "finalStatus" /app/server/fleet-events.js;
   ls /app/server/report-contract.js >/dev/null && echo 1'

# 1) 解闸（owner 会话；≤5 分钟生效，接口回 effectiveWithinSecs=300）
POST /api/packs/4FHjSKpibRr2d0_9BXaCqQ/deployments/wx-alpha/resume
#    复核：RUNNER 的 /health 里该条目不再是 state:"paused"
RUNNER=$(kubectl -n fd-prod get pods -o name | grep agent-runner-c | head -1 | cut -d/ -f2)
kubectl -n fd-prod exec "$RUNNER" -c runner -- sh -c 'curl -s http://127.0.0.1:8790/health' \
  | grep -o '{[^}]*wx-alpha[^}]*}'

# 2) 只跑一个回合（不等每日 07:30Z）
POST /api/cron/job_1794021161960_fzhibc/run
#    返回 ok/already/state；ok=false 附 message（paused / queued-already）都是正常答复

# 3) 判定信号（任一成立即可，按可靠性排序）
kubectl -n fd-prod logs "$RUNNER" -c runner --since=10m | grep "parked — the billing gate rejected"
#    → 期望：<key> parked — the billing gate rejected its key (no-subscription)
#    事件面：billing_parked，载荷 reason=no-subscription / detail=SUBSCRIPTION_NOT_FOUND / since
#    状态面：/health 该条目出现 parked:{reason,since}（旁注，不替代五态）
```

**时间窗与回滚点**

| 项 | 值 |
|---|---|
| 观测窗 | run-now 之后 **≤10 分钟**（一个回合的实际耗时远小于此；超窗即视为「未按预期停车」） |
| 回滚点 | 同一条路径反向：`POST /api/packs/4FHjSKpibRr2d0_9BXaCqQ/deployments/wx-alpha/pause` |
| 回滚复核 | `/health` 该条目回到 `state:"paused"`，且随后 10 分钟无新回合、无 `billing_parked` |
| 中止条件 | 出现任何非预期付费回合（连续两个回合未被 park）→ 立刻 pause，停止本条 |

**反证（区分「没修好」与「没触发」）**

若 `turn_ended.error_kind=llm_failed` 却**没有** `billing_parked`，且日志出现
`failed a turn but NOT parked — probe verdict "<why>"`——那行 why 会直接说哪一层没走到
（无 pin / 类型不可探 / 并发在飞 / 冷却 / 无码响应 / 传输失败）。

**已知分流风险（会改变结论，先说）**：该 job 上次失败是 `connect the MCP market first`
（缺个人 registry 凭据），**不是计费 403**。若它仍先卡那道门，本回合走不到 LLM，也就不会有
`billing_parked` —— 那是复现路径被更早的门挡住，不是停车没修好。届时要么先补该凭据，
要么换一个「只差计费键」的岗位跑本条。

**不决策的后果**：任务 4.2 继续挂在 `openspec/changes/classify-out-of-band-billing-rejection/tasks.md`，
「一个失败回合内出现 `billing_parked`」这条**永远只是推断**（延迟到下一次真实计费失败）。
成本面**无**：`wx-alpha` 现在是暂停态、0 回合；它复活前也必须先换键，否则仍是 403。

**观测判据（这条闭合的定义）**：解闸后**一个回合计时内**出现带 `reason=no-subscription` 的
`billing_parked`，且其后没有第二个付费回合；随后 `pause` 回去，`/health` 回到 `paused`。

---

## 勾选方式

直接回我形如 `L1: A，L2: C，L3: A` 即可；「其它」也可以写成一句话（例如"L1 抬到 16M 但月限不动"）。
未勾的项按**默认（A）**执行，但我会在台账里标注"默认执行、未裁决"。

**核对结论：L1 前提已消失（按 D 执行，无需裁决）；L4 已按默认 A 落地；L5 为新增（wx-alpha 停车验证解闸）。真正待你勾选的只剩 L2、L3 与 L5。**
