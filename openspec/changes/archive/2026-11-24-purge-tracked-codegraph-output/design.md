# Design

## 现状量化（本机实测 2026-11-24）

```
HEAD 树中 graphify-out          4,811 文件 / 104.8 MB
.git 总体积                     226 MB（pack-6bdea5af = 70.8 MB）
.gitignore:155                  graphify-out/            <- 对已跟踪文件无效
快照排除（make-public-snapshot.mjs:375）  "graphify-out/"   <- 已排除，故生产不受影响
```

为什么「已 ignore 却还在」：`.gitignore` 只影响**未跟踪**文件。11-10 那个提交（`2d33cc784` 加 ignore，`dfaf0bb56` 反而把产物提交了进去）顺序错了。

## D1 · 只剔索引，不改写历史

```
git rm -r --cached graphify-out
git commit
```

- 工作树文件保持不动（graphify 仍能读它自己的产物）
- 历史里的 105 MB 不动：新 clone 仍会在 pack 里拿到它们，但**不再物化到工作树**
- 收益立刻到手（checkout 少写 4,811 个文件），成本为零（不触任何协作者的已提交内容）

**不采用 `git filter-repo`**：那需要所有人重新 clone、所有远端强推、所有 fork 失联。收益（.git 从 226MB 降到约 120MB）与风险不成比例，且与「测试环境不必顾虑稳定性」的授权无关——这动的是别人机器上的 clone。

## D2 · 闸要有红证和负对照

按 `release-gate-integrity` 的既有要求，同一族闸必须两证齐备：

| 对象 | 期望 | 说明 |
|---|---|---|
| 当前 HEAD 的 `graphify-out/` | **红** | 4,811 条，闸必须指名数量与总量 |
| 剔除后的 `graphify-out/` | **绿** | 索引为空 |
| `web/src/`（应跟踪的源码目录） | **绿** | 负对照：证明闸不是「见目录就红」 |
| 一个构造的空目录（不存在于索引但也无跟踪） | **绿** | 证明闸看的是索引而不是磁盘 |

判据取 `git ls-files <path>`（索引真相），**不取磁盘**——磁盘上有 115 MB 是对的（那份是 graphify 自己在用的），闸不该因此报红。

## D3 · 协作者会遇到什么

```
已有 clone / worktree：
  git pull  ->  4811 条 "deleted"  ->  正常，无需处理
  若有人在 graphify-out/ 里改过文件（不该发生，它是生成物）
  ->  pull 被挡；处置：rm -rf graphify-out 再 pull
```

这条要写进 `.gitignore` 注释里，不然下一次有人被挡会以为是仓库坏了。

## 风险

| 风险 | 处置 |
|---|---|
| 有脚本依赖「graphify-out 在索引里」 | 全仓 grep `git ls-files graphify-out` / `git show` 对该路径的引用；快照链已知排除，其余按 task 4.1 逐个确认 |
| 清除后有人 `git add -A` 又把本地那份加回来 | `.gitignore` 已覆盖；闸是第二道防线 |
| 闸误伤平移目录（如 `attic/` 里的历史产物） | 闸的判据是**具名路径清单**（当前只两项），不用「凡是生成物就红」的通配 |
