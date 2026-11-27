# Tasks

> **2026-11-25 复核留任**：5/22。卡在 1.1「用户从 A/B/C 三条路选一条」——这是需你裁决的前置，未选之前 17 项无法推进。另有 4.6 CI 转绿待复判。


> **先选方案。** 1.1 是唯一的前置任务；A/B/C 三组各自独立，选定后只做那一组，其余两组保持未勾。
>
> **2026-11-23 自主决策记录（用户授权「调研清楚自主决策」，非用户本人选案）：**
> 倾向 **A 的变体**——`platform` 作唯一 GitHub 仓与 CI 跑场，内部文件并入已存在的私有仓
> `fd-infra-deploy`（不新建第三个仓，符合「只留一个可写仓」）。**但今晚不做搬迁**：
> paas 工作树有 7 个活跃会话、~800 个未提交改动，切断写入口会打断它们。
> 搬迁需要冻结窗口 + 协调，留给用户起床后确认。今晚只做不破坏任何人的部分（见 §4）。

## 1. 前置：选定内部文件归宿

- [x] 1.1 用户从 proposal 的三条路中选一条 —— **2026-11-27 定为 A（不新建第三个仓）**。
  依据与事实核对见 `design.md`「2026-11-27 决定」段：私有仓 Actions 确证死（fd-infra-deploy job steps 为空）、
  fd-infra-deploy 已是「私有写+GitHub 写|Gitee 镜像」现成形态、archive 敏感面实测为 69 文件（节点名 +
  mesh 内网 IP，零凭据）。B 会冻结活台账（否）、C 要改写历史档案使其失真（否）。执行（A.1–A.6）仍需
  一次冻结窗口，本轮只定方案、不搬。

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

## 4. 2026-11-23 夜间自主接管（不做搬迁，只修不伤人的部分）

- [x] 4.1 停掉会造成活锁的发布节奏：定时器从 15 分钟改 6 小时，并加 busy guard（有 queued/in_progress run 就不发）。验证：`grep -c 'queued or in_progress' scripts/paas_ci_mirror_sync.sh` ≥1；launchd `StartInterval=21600`。
  - 依据：发布是往同一分支推送，GitHub 会取消上一轮的排队 run。实测该仓 32 次 CI run、success=0。
- [x] 4.2 清零 biome 存量错误（公开仓 CI 的 lint 门此前从未真正通过）。验证：`./node_modules/.bin/biome check .` 退出 0；受影响的 8 个测试文件逐个真跑全绿；web/facet 两前端 build 通过。
- [x] 4.3 补 `PackDraft.entries` 的 `memory/console/fleet` 类型（typecheck 红的根因）。验证：`tsc --noEmit` 退出 0。
- [x] 4.4 修 `paas.finddatatech.cloud` 的 Caddy 端口错配（指向 lawcraw 31500 而非 platform 31870）。验证：公网 `/api/config` 返回完整 Platform JSON；`/auth/callback` 是应用层 302 而非 lawcraw 的 400；真浏览器 SSO 登录进得去。
- [x] 4.5 ego 真浏览器验收：生产市场页渲染 400 张卡片 + 四个 tab；本地 e2e `market-card-relation` 2/2 通过、`facet-shell` 23/24（唯一失败由我预启动 facet server 的端口占用造成，非代码）。
- [ ] 4.6 CI 转绿（等 §4.2/4.3 的修复随快照发布后重判）。这是「CI 绿可作判据」的最终验证。
  - 查法：`gh api 'repos/FindDataTechnology/platform/actions/runs?per_page=20' --jq '[.workflow_runs[]|select(.name=="CI")][0]|\"\(.status)/\(.conclusion//\"-\") \(.head_sha[0:9])\"'`
  - 2026-11-23 夜已修：biome 清零 / PackDraft 类型 / bridge 账本 / 九处过期测试 / registry-bridge 判据 / FleetsPage 28px / facet toolCount / voice 共享目录。
  - 若仍有 unit 红：用干净 worktree 复现（`git worktree add --detach /tmp/wt gitee/main`），先判「测试过期 or 实现错了」，改对的那一侧；主工作树有并行会话 ~800 个未提交改动，别在那上面跑。
