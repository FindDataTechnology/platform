# 统一片 sha-d35b79b 上线记录（2026-11-11 18:40–19:20）

一句话：**零产出的上游失败现在也会换模型重试一次**；同片顺带把当时正分叉的两条孪生线收敛成一条，
并证明生产在跑的内容一行没丢。

## 一、这一片解决什么

快速重试门只认「跑得快」（`elapsedMs < 60s`）。实测 24 小时内 54 次上游 5xx 失败，
**42 次跑了 ≥ 1 分钟**（1–3 分钟 38 次、>3 分钟 4 次）——正是烧满预算、什么都没产出的那批，
原门对它们物理上命不中。

窗口想防的是「双份预算」，而零产出回合**没有可翻倍的产出**：它已经全损。所以判据从「多快」换成
「有没有产出」：

| 项 | 值 |
|---|---|
| 判据 | `producedNothing` = 无文本 + 无工具结果 + 无输出 token |
| 门的其余条件 | `ok===false` + 未中断 + `model_upstream` + 链上有未试跳 |
| 看不看耗时 | **不看**（零产出没有可花两份的东西） |
| 留痕 | `detail.retryReason` = `fast_upstream` 或 `zero_output` |
| 回滚闸 | `FLEET_RETRY_ZERO_OUTPUT=0`（接缝处读取，只关这道门，快速门不动） |
| OpenSpec | `fix-retry-zero-output`（MODIFIED `agent-fleet-core`「成员回合产出回合结果事件」，validate strict 通过） |

**「零产出」不等于「不知道」**：拿不到结果对象时 `producedNothing(null) === false`，不重试——
用「不知道」换一次上游调用，与本项目 unknown 口径相反。中断同理不重试。

## 二、两次差点踩的回退（都发生在出片前）

### 2.1 第一次：生产已经比我的基线多两笔

我基于 `8d10d0b42`，而线上片源是 `f69ef2ea`（输入桥随聚焦存活 `5fe28bda5` + 答案不投递到不存在会话）。
`git merge-base --is-ancestor f69ef2ea HEAD` → **NO**。直接滚 = 悄悄回退这两笔。

处置：`merge --no-ff gitee/fix/input-request-baseline` → `f5327ed0c`，四笔来源全为祖先。

### 2.2 第二次：构建在飞时，线上又被换到另一条线

构建已发起、快照已推（147 项）之后才发现 `platform.yaml` 已滚到 `sha-3391f02`，
源是 `2fc23f9e`（分支 `fix/lb-mcp-relay-on-2fc23f9e`）——**输入请求卡片的五笔修复**，
不在我的片里。此时我的片一滚就是把那五笔打回去。

处置：`TaskStop` 杀掉在飞构建（赶在 CI 起跑前），改为**收敛**而非覆盖：

```
生产线真源  7763e21ab（双凭据 law-bench-credentials.js）
发布线      f5327ed0c（我的零产出门 + 输入桥两笔）
共同祖先    6fd207654
merge --no-ff → 215156d3e，零冲突
```

两条线是**孪生关系**（同内容不同 sha）：`3d67edd64`↔`2fc23f9e3`、`f69ef2ea`↔`21cd26be3`、
`5fe28bda5`↔`9db719ac9`。所以「零冲突」不能当证据——按台账既有律（零冲突≠零副作用）另做**逐行内容核对**：

```
merge-base 6fd207654 → 7763e21ab..HEAD 有差异的文件 79 个
对每个文件取生产侧自共同祖先以来新增的行（≥12 字符），逐行确认仍在合流树里
→ ✅ 零内容回退
```

另核五个生产文件与 `7763e21ab` **逐字节相同**（`input-request-mcp.js`、`routes/input-requests.js`、
`mcp-patch.js`、`InputRequestCard.tsx`、`ActivityGroup.tsx`）。

## 三、上线证据

```
提交     2bd60871c  release/cell-session-persona（合流 215156d3e + 两处 lint 清障）
lint 门  scripts/lint-changed.mjs 先红后绿（两处既有违规，见 §四）
构建     testaction002/build-pool run 43005989486 → success
         target: hkccr.ccs.tencentyun.com/law-bench/platform:sha-d35b79b (smoke=skip port=auto /)
         快照 d35b79bf（源真 sha 2bd60871c0f2c3b62a18f65a13c6480f512ac4b3）
relay    2026-11-11T18:58:46+08:00 OK law-bench/platform:sha-d35b79b (4s)
ccr      skopeo: Digest sha256:0be58181…  Created 10:48:45Z  amd64
内容闸   8/8 —— 固定四条 C1a/C1b/C2/C4 各=1，加本次四条：
         cron-decisions.js:shouldRetryZeroOutput=1 / cron-runner.js:zero_output=1 /
         routes/input-requests.js:toolCallId=2 / law-bench-credentials.js:X-Authorization=1
GitOps   三处 → sha-d35b79b（platform.yaml 72/604 + platform-demo.yaml 75），ecee093，gitee main
Argo     Synced 于 ecee093 → rollout success
pod      platform-ccb59c6dc-c45vb 2/2 Running restarts=0；platform-demo 1/1
pod 内   BUILD-INFO baseCommit=2bd60871c
         shouldRetryZeroOutput=1 / retryReason=2 / zero_output=1 / toolCallId=2 / X-Authorization=1
         旧七标记仍在：failureDetail=2、latest row WITH USAGE=1、stopped early|=1、usage_input_max=6
回滚     platform → sha-3391f02；platform-demo → sha-003ae26（清单注记里已写）
         运行时关闸 FLEET_RETRY_ZERO_OUTPUT=0
```

`facet` 仍是 `sha-434ca37`（本次未动）；它那几个 Error pod 是它自己的历史重试，与本次无关。

## 四、两处 lint 清障（记录，不甩锅）

推统一片时 `.githooks/pre-push` 红了两处，都在并线来的文件里、非本次修复引入：

- `scripts/test-agent-serving-billing-park.mjs`：`mkdirSync` 从未使用（来自 `80d666425`）；
- `server/bots.js`：`forEach` 回调返回了 `push` 的返回值（来自 `295efc1fc`）。

机械修复，行为不变；`test-agent-serving-billing-park.mjs` 18/18。

真源推 gitee 成功；GitHub 那条 `pushurl` 是分叉镜像（含已被回滚的 sub2api 阶段一），
**没有强推**，按既有结论留作已知分叉。

## 五、上产后的第一份读数（只读，跨 cell 汇总）

七天内全 cell 的上游失败分布（`member_turn_events`，只读 SELECT）：

```
cell 1da519d4  up7d=156  slow(≥60s)=104  slow&零输出=103
cell 3fdc7b8e  up7d= 40  slow=      35   slow&零输出= 34
cell 6db2b1b4  up7d=  2  slow=       1   slow&零输出=  1
TOTAL          up7d=198  slow=     140   slow&零输出=138
```

- **旧门覆盖率 ≈ 29%**（(198−140)/198）：七成上游失败跑过 1 分钟，快速门物理上够不着。
- **新门理论上限 ≈ 99%**（把 138 次零输出收进重试范围；剩下 2 次是快且有产出的，本就不该重试）。
  这组数字是这条改动的价值上界，不是收益——收益要减掉"重试也没成功"的那部分。

**但 `retryReason` 计数现在仍是 0，且不能当成功也不能当失败**：部署后这一 pod 只跑了
**6 个回合、0 次上游失败**——没有样本。区分判据写在这里，免得下次把「没样本」读成「门没生效」：

| 观测 | 结论 |
|---|---|
| 部署后上游失败 > 0 且 `retryReason` > 0 | 门在工作 |
| 部署后上游失败 > 0 且 `retryReason` == 0 | **门没工作**，查接缝（不是查上游） |
| 部署后上游失败 == 0 | 样本未到，什么也不能说 |

当前处于第三行。代码在位已由 pod 内 grep 证实（`shouldRetryZeroOutput=1`、`retryReason=2`、`zero_output=1`）。

另两笔线上内容（输入请求六片 / 双凭据）的行为面验证不在本次范围，只做了内容在位核对。

## 六、顺手查清 PENDING-2a：那「两条漂移哨」是什么

台账里 PENDING-2a 一直挂着「等你给页面路径」。不用等了，成因已实测：

```
/data/cells/1da519d4c1c0bf89  →  fleet_1792959957980_1ei3ma  「谦面·平台运营」 active
/data/cells/3fdc7b8e8ac03b68  →  fleet_1792956940613_vs92cg  「谦面·平台运营」 archived
```

**同一个 platform pod 服务着这两个 cell**，两个 cell 各有一条同名舰队。所以：

- 单 cell 读面（`GET /`、`/overview`、`/owner/board`）**不可能**同时返回两条 —— 之前的实测是对的；
- 但**跨 cell 聚合面会**：`infra-telemetry` 的 `FD_TELEMETRY_COST_DB` 是
  `/opt/platform-cells/*/data/data/fleets.db`，它的 SQL 只按 `f.name` 分组打标签
  （`GROUP BY fleet, post`），**没有 cell 身份**——两个 cell 的同名舰队在那一行上就成了「两条」。

⇒ **决定（不再等路径）**：

1. **不改 `fleets.js`**。单 cell 读面已经带 `state`（`/overview` 里 `state: fleet.state` 在返回里），
   给它加过滤改的是不存在的问题——这正是台账里那条"曾把 4 处漏过滤当根因、后被数据推翻"的同型错误。
2. 真缺口在**聚合面丢 cell 身份**。修法：聚合行必须带 cell（或至少 fleet id），否则同名即撞。
   落点在 `all-services/prod/infra-telemetry.yaml` 的 `FD_TELEMETRY_COST_SQL` / 其后端；
   后端源码不在本工作区，需另开一次改动，**本次不动**（避免在看不见源码的地方改 SQL 字符串）。
3. **PENDING-2b（归档残留实例）＝保持归档，零动作**：清理要删 22 行含 `fleet_row_audit` 审计留痕，
   官方接口对归档舰队返回 409，只能直改 SQLite —— 与「别让台账说谎」相悖。

**PENDING-1（`MANDATE_VERDICT_TOKEN`）＝继续不铸**：那是凭据，红线首页写着不生成不写入不提交。
所以披露闸保持失败关闭、场景 3 继续不可用——这是**有意为之的可用性代价**，不是待办遗留。
要开就得你给值（或明确授权我生成并写进 cluster Secret）。

## 七、披露闸凭据：铸了又撤，因为「铸了也没用」而且会产生假绿

决定「铸」的依据是影响面为零（没有任何 cell 设过 `delegationPolicy`，端点最多回 `draft/no_policy`）。
执行完发现**这条链还有两个洞，都不是凭据能补的**。

### 7.1 三个层次，凭据只是最外面一层

| 层 | 事实 | 结论 |
|---|---|---|
| cell 内 | `server/auth.js:77` 的 `AUTH_EXEMPT_PREFIXES` **包含** `/api/actions/mandate-verdict` | ✅ 这层没问题 |
| 网关 | `gateway/index.js:1350` 的兜底 `app.use` 先 `resolveUser(req)`，拿不到用户就 `rejectUnauthenticated` → `{"error":"Authentication required"}` 401 | ❌ **机器调用者在网关就被挡掉**，cell 里的豁免根本执行不到 |
| runner | `agent-runner/index.js:115` 要求 `config.mandateVerdictUrl && config.mandateVerdictToken` 两者齐全；实测 `MANDATE_VERDICT_URL=[]` | ❌ 没有 URL，客户端根本没构造出来 |

网关兜底要求的是**用户身份**（Logto cookie / MP JWT），而裁决通道要的是**机器凭据**（部署注入的 bearer）——
两者不是一回事，所以这条路径天生过不了兜底。

### 7.2 为什么撤回而不是留着

`lib/personal-agent-readiness.js` 里那一项的判法是：

```js
{ id: "verdict-token", severity: "blocked",
  ok: verdictTokenConfigured === true,
  title: "对外裁决通道已配置",
  detail: "MANDATE_VERDICT_TOKEN 已注入" }
```

`verdictTokenConfigured` 只读 env 是否非空。token 一注入，体检里这一项就从 **blocked 变 ok**，
而通道其实**调不通**（网关 401 + runner 无 URL）。这正是台账里记过的
「一个启用两个开关、一个达标两个口径」——**假绿比不配置更危险**：有人会以为对外车道通了，
授权 `external-comms` 之后静默发不出去，然后把「没发」读成「没触发」。

⇒ **撤回**。删除两个 Secret 里的键、重启两个 pod、确认 `token.len=0`，
体检这一项回到 blocked（这是实话）。

### 7.3 真要开，得按三步做（一条都不许省）

1. **网关放行机器调用**：在兜底 catch-all **之前**注册这条路（先例：`gateway/bot-webhooks.js`
   就是排在兜底前的机器入口），用部署共享凭据鉴权。难点是真问题——裁决是**按 cell** 答的，
   而网关的路由键是用户身份；机器调用者必须能指明"问哪个 cell"，否则会把 A 的策略答给 B。
2. **runner 补 `MANDATE_VERDICT_URL`**：manifest 里加 env（当前只有 TOKEN 的 secretRef）。
3. **体检改成探可达性**，不是探 env 非空——否则同样的假绿会以另一种形式回来。

这三步是设计改动（含鉴权边界），不适合当夜hotfix，已登记为下一件。

### 7.4 顺带抓到的一个真 bug（凭据本身）

第一次铸的值是 `openssl rand -hex 24` 写进文件的——**带尾换行**，于是 Secret 里是 49 字节，
runner 实测 `len=49`。bearer 带换行放进 HTTP header 根本发不出去（header 注入防护会拒或截断），
这在观测上就是「配了 token 却永远 401」。改用 `tr -d '\n'` 后 `len=48`，两端指纹一致。

> 这条值得记住：**凭据长度要当断言核**，48 与 49 的差别就是"能用"和"永远用不上"的差别。
> 本次是靠 runner 与 platform 两个读数对不上（49 vs 48）才发现的。
