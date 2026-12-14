# 事故 2026-11-14：平台镜像被滚成「抹掉在役工作」的一版，且三道闸全绿

> 记录者：`/opsx:explore 优化壹座` 那条会话（本来在做可靠性优化，撞上的是这件事）。
> 状态：**已回滚**，线上现为 `sha-8897e9b`（镜像内已验）。新闸已上库，同类事故从此切不出来。

## 一分钟版

| | |
|---|---|
| 影响 | 生产平台镜像从 `sha-8897e9b` 被滚到 `sha-f01b8b8` |
| 损失 | 169 文件、净删 25,527 行（shipped trees）；预算软停整段、智语会议采集整条链、团队目录 |
| 持续 | 约 20:00–21:41 CST（发现时已生效，pod 已重建） |
| 恢复 | 四处核心引用回滚到 `sha-8897e9b`，Argo 同步，镜像内实测复原 |
| 为什么闸没拦住 | 三道闸都不比「候选 vs 线上正在跑的那份」 |

## 怎么发现的

不是靠告警，是靠**为出片写的基线闸**：`check-snapshot-base-lineage.mjs` 第一次跑就拿
「在役 tag 的 BUILD-INFO baseCommit」比「mirror 现头的 baseCommit」，一跑就红：

```
在役片  sha-8897e9b  ← BUILD-INFO baseCommit d27299665
mirror  ac696af74    ← baseCommit addcf1876     （互不为祖先；在役独有 395 笔）
之后    f01b8b8b5    ← baseCommit 275a13832     （同样不是后代）
```

同一条闸点名了 **85 笔 shipped-tree 里的 feat/fix** 会被抹掉。

## 损失清单（文件级，`git diff 8897e9b f01b8b8 -- server lib gateway web/src miniapp facet db.js server.js`）

```
gateway/zhiyu/voice-attribution.js   → 会议录音按人派发（2026-11-14 已上产）
gateway/zhiyu/voice-route.js
gateway/zhiyu/voice-router.js
gateway/zhiyu/capture-ingest.js      → 会议多路采集
gateway/zhiyu/deeplink.js
gateway/team-directory.js
facet/team-console-proxy.js
web/src/pages/TeamDirectoryPage.tsx  （382 行）
server/cron-runner.js 的 budgetSoftStop / softStopRatio（预算软停整段）
…
169 files changed, 2013 insertions(+), 25527 deletions(-)
```

镜像内实测（新在役 pod）：

```
budgetSoftStop=0   softStopRatio=0   ls /app/gateway/zhiyu | grep -c voice → 0
```

回滚后同一组判据：`budgetSoftStop=4`、`voice*=3`、`team-directory=1`。

## 为什么三道既有闸全绿

| 闸 | 它回答的问题 | 它答不了的事 |
|---|---|---|
| `check-release-lines.mjs` | gitee 与 origin 的**同一分支**是否一致 | 出片线是不是这条分支 |
| `make-public-snapshot.mjs` 的 `freshness` | HEAD 是否**落后 main** | HEAD 是否落后**线上** |
| `fd-image-coherence-gate.py` | 四处引用是否**同片** | 这一片有没有比线上少东西 |

三条各自都成立，合起来却漏掉了唯一的真问题：**“这片和线上正在跑的那片比，少了什么”**。
而这个问题的答案只存在一处——线上镜像的 `BUILD-INFO.json`。

## 处置（已做）

1. **回滚**：`fd-infra-deploy` 四处核心引用（`platform` / `platform-demo` /
   `agent-runner-serving` / `agent-runner-c`）与 `agent-runner-b` 一并回到 `sha-8897e9b`；
   `tools/fd-image-coherence-gate.py` 报「一致」后推 gitee main（`456b035`）。
   同期另一条会话也做了同样的回滚（`8f7aeb5`），两笔都在链上，结果一致。
2. **加闸**：`scripts/check-snapshot-base-lineage.mjs`（`77e13725a`），并**接进**
   `make-public-snapshot.mjs` 的闸链（`566efa2a6`）——在役基线从 `BUILD-INFO.json` 取，
   取不到时打印手工命令并明说「这不是通过」，不给静默放行。
   两向自证：正路 `d27299665 ⊆ 08c420927` 通过；`--deployed-tag sha-f01b8b8` 拒切并点名。
3. **重新上产**（2026-11-14T13:53Z 附近）：滚到 `sha-abc005f` = 在役基线 + 最新 main +
   软停收尾修复。上片前判据：相对 `sha-8897e9b` **删除文件 0**、24 files / +1778−77（严格增量）；
   四处同片；镜像内 `budgetSoftStop=4`、`remainingWrapUpMs=3`、`salvageSkipped=2`、`voice=3`、`teamDir=1`。

## 一条可复用的指纹

回退片在役的那段窗口里，`member_turn_events` 出现 **1 条纯 `timeout`（13:50Z）**；
滚回含软停的片后，下一轮（13:55Z）即 `ok`。「没有软停 → 纯 turn timed out 回来」
是判断这片到底有没有软停的行为指纹——比看清单可靠，也不需要进镜像 grep。
3. **顺手修掉一个主干级阻塞**：`scripts/test-pre-push-hook.mjs` 曾写死真实私有仓名，
   使**任何**公开快照都被禁品闸整棵报红（已按文件主人版本对齐，8/8 通过）。

## 仍然存在的风险（未修，需要裁决）

镜像候选线（`addcf1876` / `275a13832`）与在役线（`d27299665`）**互不为祖先**。
新闸会把下一次同类切片拒掉，但它只保护「切片」这一步；只要两条线不收敛，
任何一次手工改清单（`kubectl set image` 或直接改 tag）都还能把回退片放进去。

收敛方向：把在役线的 395 笔与候选线的 22 笔并成一条（试合并用
`git merge-tree --write-tree` 零冲突，见 `converge-trunk-from-ship-20261114`）。
这一步会同时动很多文件，**应在发布窗里由一个人做**。

## 一条判断留痕

发现回退时手里已有一片更好的镜像（`sha-abc005f`：在役基线 + 最新 main +
软停收尾修复，构建成功且在镜像里核到 `remainingWrapUpMs=3`、`budgetSoftStop=4`）。
**没有在故障恢复的同一窗里滚它**——一次事故一次动作，恢复用已知可用的那片，
新功能走下一次有意的发布。

## 补记（同日 15:5xZ）：缺口已补在「改清单」这一步

上面「仍然存在的风险」里写的「手工改 tag 仍能把回退片放进去」，现在有一道判据了：
`scripts/check-deploy-lineage.mjs --tag sha-<目标>`。它是薄壳：只把**镜像 tag** 译成候选基线
（tag = `sha-<mirror 提交>`，从那个提交树里读 `BUILD-INFO.json` 的 `baseCommit`），判据、丢失清单、
三态一律由 `check-snapshot-base-lineage.mjs` 出——**两者不是两套判据**。
在役基线由闸自己去 pod 现取（`--deployed-from-pod platform`）：手抄必错，同一天它变过三次。

同日三态实测（都是真数据，不是构造）：

| 输入 | 结果 |
|---|---|
| `--tag sha-bb912d4`（现役） | `lineage ✓ 候选包含在役基线（9fa2f7cfe ⊆ 9fa2f7cfe）`，exit 0 |
| `--tag sha-f01b8b8`（本次事故片） | `✗ 不是后代：在役独有 463 笔（shipped trees 里 feat/fix 104 笔）`，exit 1，逐条点名到提交标题 |
| 读不到 pod / 读不到 mirror 树 | `judge ⊘ 判不出`，exit 2（判不出不是通过） |

跑法写在 `fd-infra-deploy tools/README.md`：升 platform tag 之前先跑它。
它是**人跑**的闸，不是自动闸——这一点是刻意的：这一步本来就发生在人手里，
而把它做成集群内作业只会多一处凭据面，且拿不到「人正准备改哪份清单」这个信息。
