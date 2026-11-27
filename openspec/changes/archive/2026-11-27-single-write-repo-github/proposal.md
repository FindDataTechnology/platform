# Proposal

> **2026-11-27 决定：不做（wont-do）。** 用户确认：保留两个仓（写入口 + `platform` CI 跑场）是必要的。
>
> - 「GitHub 只留一个仓」在 ArgoCD 只能读 Gitee 的约束下本来就不成立；方案 A 落地后仍是三个面
>   （私仓写入口 + `platform` + Gitee 镜像），换来的只有 `origin` 统一。
> - 促成此 change 的两个事故现在都有挡法：`scripts/check-ci-mirror.mjs`（三值退出码，`2` 不得读作正常）、
>   `publish-ci-mirror.mjs` + launchd 6h 同步、`.githooks/pre-push` 按 GitHub 真实可见性拦非 main 推公开面。
> - 迁移成本：184 分支 + 6 tag 全历史、75 条 `EXCLUDE_PATHS` + 4,265 个 archive 文件盘点、
>   3 个脚本 + launchd + 部署清单注释联动，且迁移需冻结窗口。
> - 值得留下的教训（已不需要 change 承载）：私有仓 Actions 确证死（账单，job steps 为空）；
>   archive 敏感面 69 个文件含节点名 / mesh IP；`paas` 的 `origin` 指 Gitee，不要对它 `git push origin`。
> - tasks §4.6「CI 转绿」不属于本 change，属发布链健康，随归档移交。

## Why

用户 2026-11-23 定的长期形态：**GitHub 上只留一个仓，Gitee 降级为只读查询备份，以后的迭代都在 GitHub 完成。**

今天恰好相反 —— 写代码落在 Gitee，GitHub 的 `platform` 只是它的自动快照（`snapshot: paas <sha>`）。这个反向拓扑已经造成过实际事故：一次常规的 `git push origin main` 推到了镜像面，因为 `paas` 是全工作区唯一一个 `origin` 指向 Gitee 的仓（其余九个都指 GitHub）；而这轮又发现「推完自动发快照」的链**从来没跑过**（`.git/hooks/post-push` 指向的钩子 git 根本不支持），于是快照一直是手发的，任何漏发都让公开仓的 CI 判旧代码却显示绿。

写成哪边不是审美问题，是**哪边能跑 CI** 决定的：私有仓 Actions 被账单挡死（job 根本不启动，一次都没跑过），公开仓免费无限。所以 CI 面必须留在 `platform`。

## What Changes

- **写入口搬到 GitHub**：新建/指定一个 GitHub 仓作为唯一写入口（候选 `FindDataTechnology/platform` 本身，或新建一个私有 `paas`）。
- **Gitee 变只读备份**：`origin` 改指 GitHub，Gitee 只接受镜像推送、不再接受人工提交。
- **镜像方向反转**：从「gitee → platform」改成「GitHub 写入口 → gitee 只读镜像 + platform CI 快照」。沿用 `fd-infra-deploy` 已经跑通的「GitHub 写、Gitee 镜像」模式。
- **内部文件必须先有归宿**（这是本 change 的真正难点，见下）。

### 阻塞事实：platform 装不下内部文件

`make-public-snapshot.mjs` 的 `EXCLUDE_PATHS` 剔除 75 条路径，另有 `openspec/changes/archive/` 整体不进（762 个变更、4,265 个文件，其中 131 个含内网 IP / 节点名，按现有禁品门本来就不能公开）。两边树差 9,465 个文件 / 344,944 行。

**所以「只留 platform 一个仓」不成立，除非先决定这批内部文件去哪。** 三条路：

| 方案 | 内部文件去哪 | 代价 |
|---|---|---|
| **A. platform + 一个私有内部仓** | 迁到 `FindDataTechnology/paas-internal`（或并入 `fd-infra-deploy`） | 两个仓，但写入口唯一；内部文件仍可迭代 |
| **B. 只留 platform，内部文件只进 Gitee 只读归档** | 留在 Gitee 快照里，此后**不可再改** | 一个仓；但 `DEPLOY.md`/`registry-maintenance.md`/762 份档案从此冻结 |
| **C. 脱敏后全部进 platform** | 逐条脱敏后进公开仓 | 一个仓、无只读归档；工作量最大，且 131 个含内网地址的文件要逐条改写 |

本 proposal 不预设方案，三条都写成可执行的 tasks 分支，由用户点一条再 apply。

## Capabilities

### New Capabilities

- `release-line-hygiene`（既有能力，见下）补充：写入口与 CI 跑场的分离契约、镜像方向、以及「禁止无人值守的漂移」。

### Modified Capabilities

- `release-line-hygiene`: 现有要求只管「推送时的 lint 闸」和「快照排除需一致」。补一条要求：**写入口唯一且 CI 跑场必须由定时器保证同步** —— 快照落后于写入口时 CI 明示「未判当前代码」，而不是显示绿。

## Impact

- `paas` 的 remote 配置（`origin` 改指 GitHub；Gitee 变镜像目标）
- `scripts/{make-public-snapshot,publish-ci-mirror,check-ci-mirror}.mjs` 与 `.githooks/pre-push`（推送目标变了，闸的判据要跟着改）
- `scripts/paas_ci_mirror_sync.sh` + launchd `cloud.finddata.paas-ci-mirror`（2026-11-23 新建，届时方向反转）
- `.github/workflows/*`（私有仓 Actions 被账单挡死，若写入口改回私有仓，CI 仍然跑不了 —— **方案 A/B 都必须保持 platform 作为 CI 跑场**）
- 公开面：`README` 的 CI badge、官网/开源页指向 `platform`
