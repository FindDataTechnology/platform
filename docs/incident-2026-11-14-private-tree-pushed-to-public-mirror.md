# 事故 2026-11-14：私有仓整棵树被 force push 到公开的镜像仓

> 记录者：`/opsx:explore 优化壹座` 那条会话（在给软停修复出片时撞上的）。
> 状态：**已恢复**（镜像仓头已换回干净快照）；**未彻底消除**（旧提交仍可按 SHA 读到，处置要裁决）。

## 一分钟版

| | |
|---|---|
| 影响 | 公开仓 `scs001/platform-image-verify` 的 `main` 被换成 paas **私有仓**的 `main` |
| 规模 | **5812 个文件**：`AGENTS.md`、`DEPLOY.md`、`openspec/`、`node_modules` 指针、整棵源码与内部运维文档 |
| 凭据 | `gitleaks detect` 全树（43.4 MB）**无命中**；唯一 `.env*` 是 `.env.example`。泄露的是源码与内部文档，不是密钥 |
| 窗口 | 2026-11-14T14:26:25Z 推送 → 14:31Z 用干净快照覆盖（**约 5 分钟**）；0 fork、0 star、0 watcher |
| 恢复 | 干净快照 `84f11fa`（2645 文件，BUILD-INFO + image workflow 齐）force push 覆盖 |
| 残留 | 旧提交 `c1cdeb79a` 及 paas `main` 的祖先链**仍可按 SHA 从 GitHub API 读取** |

## 怎么发生的（三步命令，每一步都"看起来对"）

出片的说明书当时写的是：

```bash
cd dist-opensource/platform          # 快照目录
git add -A && git commit -m "snapshot: …"
git push --force mirror main
```

而 `dist-opensource/platform` **没有自己的 `.git`**（它是快照脚本生成的一个目录，
被 paas 仓 gitignore）。于是：

1. `cd` 进去以后，`git rev-parse --show-toplevel` 解析到 `/tmp/paas-converge`；
2. `git add -A` 把快照脚本 overlay 进工作树的 README/LICENSE 和我的 `node_modules`
   指针提交到了**私有仓的分支**上（`adaecdff0`）；
3. `git push --force mirror main` 推的 `main` 是**私有仓的 main** —— 一个别的会话
   的提交 `c1cdeb79a`，整棵私有树。

推的时候终端只说了一句 `+ abc005f7c...c1ddeb79a main -> main (forced update)`，
**没有任何东西会拦**：目标仓是 public、内容是私有树、两者不匹配这件事，
GitHub、git、CI 三处都不判。是紧接着的构建 run **1 秒被取消**（树里没有
`BUILD-INFO.json`）才让我回头查，才发现推错了。

## 为什么"我明明只改了工作流"

因为真源提示就是这么教的。`seed-mirror-workflows.mjs` 收尾打印：

```
下一步（在快照目录里）：
  git add .github/workflows && git commit -m "ci(mirror): seed publish workflow" || true
  git push --force mirror main
```

这条提示在"快照目录是个 git 仓"的前提下才是对的，而它从来不是。**说明书是这次的
直接推手**，不是我的记性——所以修的是说明书加发布路径。

## 处置（已做）

1. **立刻覆盖**：用当前快照（`85715e6fa` 的导出树）建临时仓 → 校验 → force push
   `84f11fa`。镜像仓头回到 2645 文件、`BUILD-INFO.json` 与 `image-publish.yml` 齐。
2. **加发布闸** `scripts/publish-image-mirror.mjs`：先在快照目录上校验
   （BUILD-INFO 存在且带 baseCommit / 文件数在 800–4000 / `AGENTS.md`、`DEPLOY.md`、
   `Jenkinsfile`、`Makefile`、`k8s`、`openspec/changes`、`node_modules`、`.env` 缺席 /
   7 类禁品模式逐文件扫），再 rsync 到**临时仓**提交并 force push。
   **那个目录永远不是 git 仓**，所以"站错目录"不再能把错的东西推出去。
   自证两向：当前快照 `exit 0`；`--dir` 指向私有树 `exit 1` 且逐条点名
   （缺 BUILD-INFO、15184 文件越界、6 个该缺席的路径在场、515 处禁品命中）。
3. **改掉两条提示**：`seed-mirror-workflows` 与 `make-public-snapshot` 的下一步
   都改为调发布脚本，并就地写明"别在这个目录里跑 git"。

## 仍然存在（要裁决）

| 残留 | 为什么没当场消掉 | 建议 |
|---|---|---|
| `c1cdeb79a` 及祖先链仍可按 SHA 读 | force push 只移 ref，不改对象生命周期 | 向 GitHub 支持申请 purge；或接受"源码已公开过"这一事实 |
| 删仓重建能彻底消除 | 仓里有 3 个 Actions secret（`TCR_USERNAME`/`TCR_PASSWORD`/`PAAS_SESSION_COOKIE`），删了重建要重新录入，值我这里没有 | 需要凭据管理员一起做；先确认这三个值的存放处 |
| `PAAS_SESSION_COOKIE` | 它是平台会话凭据，即便没进这次推送也会随 run 日志面存在 | 轮换是廉价动作，建议一并做 |

## 两条可复用的判据

1. **"目录没有 `.git` 而在仓内"是一个陷阱，不是一个位置**：在那里面跑任何 git
   命令都作用到外面那个仓。判断方法一条命令：`git -C <dir> rev-parse --show-toplevel`。
2. **发布产物要有"量级"判据**：公开快照 2654 文件 / 私有树 15184 文件（含依赖）
   或 5812（git 树）。数量级本身就是最便宜的一道闸——它不需要知道任何具体规则，
   就能把"推错树"拦在推送之前。这条和 workspace 里"闸要自证能红"同源：只判
   "没报错"的发布步骤，等于没有发布步骤。
