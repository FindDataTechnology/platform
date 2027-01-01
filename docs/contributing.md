# 贡献规范（内部与开源共用）

本文件约束「改仓库」这件事本身。产品蓝图、能力契约、发布链路各有专门文档（`product-blueprints/`、
`docs/development-lanes.md`、`HANDOFF-facet-release.md`），这里只写最容易踩坏别人工作的一条。

## 一、共享仓库只能以「远端基线 + 原地最小改动」的方式改

适用于任何不止我一人在写的仓库，目前至少包括：

| 仓库 | 远端 | 典型改动 |
|---|---|---|
| `fleet-packs` | gitee/github `FindDataTechnology/fleet-packs` | 方案包 manifest、dashboards、能力引用 |
| `fd-infra-deploy` | `git@gitee.com:FindDataTechnology/fd-infra-deploy.git` | `all-services/prod/*.yaml` 滚镜像 tag |
| paas 主仓（本仓） | `git@gitee.com:FindDataTechnology/fd-craw-private.git` | 代码、蓝图、openspec |

硬规则：

1. **先取远端基线**：动手前 `git fetch <remote> main`，改动落在从 `origin/main`（或 `gitee/main`）当前
   尖端拉出的最小工作副本上；不要在自己几小时/几天前分叉出来的旧基线上改共享文件。
2. **只暂存自己的文件**：禁止 `git add -A` / `git add .` 直接提交。改完先 `git status --short` 复核，
   逐个 `git add <path>`，提交信息里写清改了哪几个文件、为什么。
3. **提交前自证没落后**：`git merge-base --is-ancestor origin/main HEAD` 必须成立；不成立就
   `git merge origin/main`（或 rebase）后再提，不要带着旧基线直接推。
4. **别人的未提交改动不许碰**：本地克隆里若有他人未提交改动（`git status` 里的 M/?? 属于别人），
   不要清理、不要 stash 掉、不要一起提交；必要时另开临时 worktree 做自己那一件事，做完删掉。

### 教训（真实发生过的）

- **`fleet-packs@36069f4`**：在旧基线上改包，一次提交把 13 个包的 `dashboards` 删掉了——因为这些
  dashboards 是别人在更新的基线上加的，我的分叉没有。事后只能补回。
- **`fleet-packs` 本地克隆**：长期带着 12 条他人未提交改动。任何「顺手 `git add -A`」都会把它们卷进
  我的提交，等于替别人签字。本轮的 21 份 manifest 写回因此是在 detached `origin/main` 的临时
  worktree 里做的，只 `git add` 那 21 个文件。
- **`fd-infra-deploy` 本地克隆**：同样带着 knowledge-backup / sub2api / edge Caddyfile / mcp-registry
  等他人改动；滚 tag 只在 `all-services/prod/facet.yaml` 一个文件上做。

## 二、可验证性优先：没证据不上线、不声明完成

- 代码改动要有测试或线上实证（`docs/development-lanes.md` 的 fix/深做车道判据）。
- 涉及生产的改动要走 `HANDOFF-facet-release.md` 的链路，落 tag/digest/回执，最后在 pod 内或公网
  接口上实证，不要用 `kubectl logs` 或本地单测代替线上证据。
- 证据写进 `docs/` 下的证据文档，并在 `product-blueprints/*.yaml` 的 story 上挂 change 链接；
  不写证据的功能改动视为未完成。

## 三、留痕走 Tide 模式

- 每个成块的改动开 `openspec/changes/<name>/`（proposal + tasks + specs delta），做完 `openspec archive`，
  不留「已合并但无 change 记录」的改动。
- 长期方向变更同步进产品蓝图（story / history / 验收项），蓝图是「为什么做这件事」的唯一出处。
