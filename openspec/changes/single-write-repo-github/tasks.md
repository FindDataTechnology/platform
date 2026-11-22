# Tasks

> **先选方案。** 1.1 是唯一的前置任务；A/B/C 三组各自独立，选定后只做那一组，其余两组保持未勾。

## 1. 前置：选定内部文件归宿

- [ ] 1.1 用户从 proposal 的三条路（A 私有内部仓 / B 冻结在 Gitee / C 全部脱敏）中选一条。验证：把选择写进本文件顶部一行，并删掉未选的两组任务。

## A 组（推荐）：platform + 私有内部仓

- [ ] A.1 盘点要搬的内部文件：`make-public-snapshot.mjs` 的 75 条 `EXCLUDE_PATHS` + `openspec/changes/archive/`（4,265 文件）+ `CLAUDE.md`/`AGENTS.md`/`Makefile`。验证：产出一份清单，逐条标注「搬去内部仓」或「可公开」，无遗漏（75 + archive 总数对得上）。

- [ ] A.2 建私有写入口仓（名称见 design 的 Open Questions），把完整历史推上去（含全部 184 个分支、6 个 tag）。验证：新仓的分支/tag 数与原仓一致，`git log --all` 的提交数一致。

- [ ] A.3 内部文件从写入口仓移除并进内部仓（或 `fd-infra-deploy`），写入口仓只保留可公开的部分。验证：写入口仓的树 == 未来 `platform` 的树（`git diff --stat` 只有 BUILD-INFO 类差异）。

- [ ] A.4 改 remote 与派生链：`origin` 指新写入口，`platform` 由 `paas_ci_mirror_sync.sh` 继续派生，Gitee 改由 `mirror_to_gitee.sh` 单向镜像。验证：跑一轮 sync + 镜像，两目标 HEAD 都等于写入口 HEAD。

- [ ] A.5 `check-ci-mirror.mjs` 扩成两目标（platform + Gitee）检查。验证：手动把 Gitee 落后一个提交，该脚本非零退出并指名落后的是哪一边。

- [ ] A.6 部署清单按新基线重新对齐 image tag。验证：`fd-infra-deploy/all-services/prod/platform.yaml` 的注释里「源 paas <sha>」指向新写入口的真实提交，且该 sha 在新仓可查。

## B 组：只留 platform，内部文件冻结

- [ ] B.1 确认冻结可接受：把 `DEPLOY.md`、`docs/registry-maintenance.md` 的最近 30 天变更列出来，让用户看清「冻结」意味着什么。验证：清单产出，用户书面确认。

- [ ] B.2 把内部文件里**仍需迭代**的部分挑出来（预计是运维台账），搬到 `fd-infra-deploy/docs/`。验证：搬完后 `platform` 的树 == 原真源去掉内部文件后的树。

- [ ] B.3 旧 Gitee 仓设为只读/归档，`origin` 改指 `platform`。验证：`git push origin main` 直接生效，`git ls-remote --heads origin` 与本地一致。

- [ ] B.4 `pre-push` 闸把「推分支到只读镜像」的拒绝理由改成新方向的说法。验证：`scripts/` 下相关测试全绿（`test-ci-mirror-sync.mjs` 等）。

- [ ] B.5 跑一轮完整 CI（CI / miniapp-ci / app-build / image）确认全绿。验证：四个 workflow 的 run 结论都是 success。

## C 组：全部脱敏进 platform

- [ ] C.1 列出 131 个含内网标识的 archive 文件，按标识类型（mesh IP / 公网 IP / 节点名 / 凭据）分类。验证：分类清单产出，每条注明改写策略（替换成占位符 / 删除细节 / 整段删除）。

- [ ] C.2 写脱敏脚本并逐条改写，改写后过 `gitleaks` + 现有禁品门。验证：`node scripts/make-public-snapshot.mjs` 不再因这 131 个文件失败。

- [ ] C.3 把 `openspec/changes/archive/` 纳入快照并重跑全量禁品扫描。验证：扫描零命中，且 archive 的条目数与原仓一致（762）。

- [ ] C.4 后续同 B.3–B.5。

## Workflow follow-up

- 归档前跑 `openspec validate single-write-repo-github --strict`。
- 归档时 delta 是纯 ADDED，交给 CLI 合并。
- 本 change 落地后，`CLAUDE.md` 的「paas / platform 的两仓拓扑」一节要按新方向重写。
