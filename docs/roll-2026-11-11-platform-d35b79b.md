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

## 五、还没验的

- **零产出门的实际命中率**（`detail.retryReason` 计数）——要等上游再失败才有样本。
  划算与否的判据：`zero_output` 重试里成功占比 vs 多花的那一次调用。
- 另两笔线上内容（输入请求六片 / 双凭据）的行为面验证不属于本次范围，只做了内容在位核对。
