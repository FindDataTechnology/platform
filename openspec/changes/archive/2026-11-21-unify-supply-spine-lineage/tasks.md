# Tasks

## 1. 记录校准（D1；原「重建镜像」判词 2026-11-21 订正）

- [x] 1.1 核对生产 tag 的真实出处：`gh api repos/FindDataTechnology/fd-mcp-registry/commits/5a668e2` 与部署清单 image 行一致；验证：输出 sha、提交标题、日期三行贴进变更记录，且该提交在出片仓 `main` 上可达（`git merge-base --is-ancestor`）。
- [x] 1.2 校准维护台账 §17.1 的生产 tag 与 commit（从 `sha-1a78ace` 改到实际值），并注明「本地 `~/code/mcp-gateway-registry` 是上游 fork、不是出片仓」；验证：台账该行的 tag 与 `fd-infra-deploy/mcp-registry/prod/registry.yaml` 的 image 行逐字相同。
- [x] 1.3 写检查脚本 `paas/scripts/check_registry_image_lineage.py`：比对部署清单 image tag ↔ 台账记录的 tag ↔ 出片仓该 commit 可达性，三者任一不符即非零退出；验证：拿一个故意写错的 tag 跑一次必须红，拿当前真实值跑必须绿。
- [x] 1.4 把该脚本挂进既有自检（`fd-infra-deploy/tools/fd_hygiene_check.sh` 的编号项或 registry 出片 workflow 的 smoke）；验证：改坏一处后日频闸或出片闸真的红一次。

## 2. 机器面与门厅由 facet 直供（D2、D3）

- [x] 2.1 `facet/machine-paths.js` 语义反转：拥有机器面 ⇒ 答真字节；文件缺失 ⇒ 503 纯文本；不拥有 ⇒ 404；验证：新增测试覆盖三态，且「文件缺失」用例断言 503 而非 200（必须能红一次）。
- [x] 2.2 facet 增加 `FACET_SITE_ROOT` 静态直供（门厅 + `generated/` 机器面 + `materials/`），并保留机器面闸在最前；验证：本地起进程，`curl /llms.txt` 返回文件本身、`/llms-full.txt`、`/catalog.json`、`/robots.txt` 四条全对，`GET /` 返回门厅 HTML。
- [x] 2.3 导出改由 facet 进程内调度：启动一次 + 有界周期（`PLAZA_EXPORT_INTERVAL_SECS`）+ 发布事件去抖；写 staging 后原子换目录；验证：手动触发一次导出，`counts.json.counts` 与三个 API 实量相等；再注入一次源不可达，断言线上目录未被改动且 `stale: true`。
- [x] 2.4 影子对照：让 facet 导出到影子目录而不对外，逐字节对比影子与线上广场的 `catalog.json` 与 `counts.json`；验证：`diff <(jq -S . shadow/catalog.json) <(jq -S . live/catalog.json)` 为空（差异需逐条具名解释）。
- [x] 2.5 部署接线：`facet.yaml` 加 `FACET_SITE_ROOT` hostPath 与导出开关；`check_plaza_export_copy.py` 的比对目标从主机文件改为 facet 落地目录；验证：闸在当前布局下红一次（证明它真的在看目标），改为落地目录后绿。
- [x] 2.6 主机 cron 改为「退场守卫」而非删除（2026-11-21 用户裁定）：`plaza-refresh-host.sh` 第 0 步问 `GET <facet>/api/supply-export-owner`，仅当 `owner=facet` 且 `siteRoot=configured` 才跳过；否则照常导出。已同步到 cheap1（两端 sha256 一致 `82ae0451…`、mode 755），实跑一次：守卫判「未部署（404）」→ 主机链导出 → 四根路径全 200。cron 条目保留。回滚 = `FACET_TOOK_OVER=0`。原判据「移除 cron 后 24h 时间戳仍前进」改为：facet 上产后 owner 端点答 facet，主机链次日日志出现「已由 facet 进程接管」且四根路径仍 200。

## 3. registry 退出产品面（D4）

- [x] 3.1 匿名根 `/` 302 到正门——**生产实测本已成立**（2026-11-21：匿名根 302、带 `mcp_gateway_session` GET 200 进控制台、`/law-bench/mcp` 401、`/api/servers` 401）。302 目标当前是 `agent.finddatatech.cloud/?species=mcp`，改指 `facet.` 归 C2（域名层）。判据：上四条状态码已逐条记录。
- [x] 3.2 落地页退役：`landing-config` 卷**只**承载 `/api/public/summary` 的 `featured.json`（注释已改），出片线 main.py 无 root landing 分支，镜像内基线目录不读。实测：匿名 `GET /` = 302（无任何落地页 HTML）；`/api/public/summary` 仍 200。判据成立。
- [x] 3.3 控制台品牌串改操作员命名 `注册处 · Registry`：五处源 + 六条测试已改。**两层都要动才生效**——代码默认值 + 线上 `UI_TITLE` Secret（它优先）。实测（2026-11-21 滚 sha-0ee0609 后）：只滚镜像时 `/login` 已变而 `/api/version` 仍是旧串，正是这个台阶；patch Secret 并 rollout restart 后两处都是 `注册处 · Registry`。
- [x] 3.4 目录页弃用横幅：`CatalogDeprecationBanner` 挂在 Layout（覆盖全部控制台页），不可关闭，直链 `facet.finddatatech.cloud`，带测试（名字对、链接非 mcp 域、无关闭按钮）。已随 sha-0ee0609 上产。验证：组件测试绿；横幅在所有控制台路由可见。

## 4. 脊柱备份与副本陈旧度（D6、D7）

- [x] 4.1 `facet-packs-backup` 补门厅目录 + WAL 可读性判据（`bindings.json` 2026-11-14 已在内）。三处改动：① 读挂 `/opt/platform/facet-site` 并打成 `facet-site.<stamp>.tar.gz`（7.4MB，按份数保留）；② 有 `sqlite3` 时把快照抓到临时目录真开一次读 `packs` 计数——「三件齐全」不等于「打得开」，截断的主库同样三件齐全；③ 镜像里没 `sqlite3` 时退化为结构性判据（SQLite 文件头 hex + 大小 + WAL 魔数 `377f0682/83`），并**明说**未做 SQL 级验证。四分支（有效/截断/坏 WAL/无 WAL）已在夹具上逐条跑过。**上产实证（2026-11-21 手动触发 `facet-backup-verify`）**：`facet-site.20261121-042826.tar.gz` 1.37MB / 809 条目，含 `llms.txt`/`llms-full.txt`/`catalog.json`/`robots.txt`，同时 `packs.db.20261121-042826` 在库。
- [x] 4.2 恢复演练（2026-11-21 01:49 UTC，`fd-prod/facet-backup-drill`，已清理）：从 `facet-backup` PVC 取最新一份 `packs.db.20261120-191702`（28.6MB）连两本边车恢复到干净临时目录——SQLite 头 hex 校验通过、`bindings.json.20261120-191702`（1885B）在库。门厅快照为空属预期（4.1 落地后作业未再跑）。**演练局限要写明**：alpine 无 `sqlite3`，只做了结构性判据；SQL 级 `select count(*) from packs` 未在此次执行。
- [x] 4.3 副本陈旧度——**生产已具备，无需新增字段**（2026-11-21 实测订正）：`spine_sync_state` 有 `as_of / pulled_at / stale / consecutive_failures / last_error / mcp_count / skill_count` 七字段，`replica.status()` 经 `/api/stats.spine_replica_status` 对外（`settings.spine_replica_mode` 时），失败时 `mark_pull_failed` 置 stale=1 且保留 last-good 行。**但一处设计事实要记下**：副本库在容器可写层、无持久卷，每次 pod 重启从零重拉（新 pod 建于 01:47、库 1.8MB 自建）。所以「重启后仍报 stale」这条判据**不成立也不该成立**——重启后 stale=0 是因为真重新拉成功了，不是谎报健康。原判据改为：断网时 `/api/stats` 报 `stale=1` 与 `consecutive_failures>0`。
- [x] 4.4 覆盖面台账已更新（`fd-infra-deploy/tools/check_hostpath_state_backups.py` 的 PENDING 表登记 `/opt/platform/facet-site`，写明「可重建但未验证」+ 复判命令）。逐项对照 4.1 产物：`packs.db`+两本边车 ✅、`bindings.json` ✅（2026-11-14 起）、`facet-site` 目录 ✅（本次新增）；`/opt/platform/facet` 下的 `.bak-*` 为历史手工快照，刻意不备（不是活状态，原条目已注明）。无未解释缺项。

## 5. facade 吸收 AgentCard（D5）

- [x] 5.1 facade 投影加 `runnable`（installable|reachable）与 `deployment.state`；状态优先级=本方台账 > 服务面报告 > `undeployed`。**过程中修掉一个真缺陷**：初版只读台账 join，导致已部署的 agent 在台账无行时报 `undeployed`；改为以服务面报告的 status 为准。测试 5 条覆盖「仅注册」「已部署」「两者都有」。
- [x] 5.2 去重：`projectFacadeEntries` 新增 `registrations` 参数，部署面优先、AgentCard 只补缺。`mapAgent` 不再丢弃无 URL 的条目（改标 `deploymentState=undeployed`）——丢弃会把「有什么」与「跑什么」变成同一集合。测试钉住「同一 slug 只有 1 条」且名字取部署面。
- [x] 5.3 对账门未放宽：`plaza-export` 跑通，787 素材（packs 141 / skills 108 / mcp 28 / tools 676），六类计数与源一致。
- [x] 5.4 `annotateFacade` 输出 `runnable` 与 `deployment`，**线上已实证**（2026-11-21 第四版 sha-79e9f1a）：`catalog.json` 62 条 facade，`runnable` 全 `reachable`，`deployment.state` = serving 11 / idle 15 / paused 1 / **undeployed 35**（正是吸收进来的「仅注册未部署」AgentCard），缺失 0。
      **过程中定位并修掉一个静默缺陷**：`buildCatalog` 的 `materials.map` 是**解构白名单**，不在列表里的键被丢弃——`annotateFacade` 产出了、API 返回了，catalog.json 里连键都没有。按物种条件补回 + 回归测试钉住（这类坑的失败形态是「导出成功、计数正确、只有目标字段消失」）。
      另：`check_supply_chain_consistency` 的 R1 随之改为比「已部署子集」而非物种总数（拿总数比会把 35 条 undeployed 记成漂移）；`--self-test` 注入 28≠27 仍判红，判据未改弱。

## 6. 集成验收

- [x] 6.1 通过（`check_supply_chain_consistency.py`）：萬星 agents 27 = 谦面 facades 27（dropped=0/coerced=0）；marketplace plugins 141 = 入列 141 = 总 141；广场 counts packs 141 / skills 108 / mcp 28 / facades 27 / officialData 483 / tools 676 与各源逐项相等。硬档 R1/R2/R3 全过，软档也一致。
- [x] 6.2 通过（2026-11-21 02:1x，用户裁定在生产做）。缩容法**不可用**：`kubectl scale facet --replicas=0` 后 ArgoCD selfHeal 在数十秒内把副本拉回 1（pod 年龄 2m37s、replicas 回到 1），这说明该路径改不了生产。改用不触发 ArgoCD 的隔离法：把 `fd-prod/facet` Service 的 selector 指向不存在的 label，使 registry 的脊柱 ClusterIP 无 endpoint（facet 公共域名走 hostNetwork 不受影响）。实测：`/law-bench/mcp` 401、`/fd-open-data-mcp/mcp` 401（正确鉴权，非 5xx）、`generate-token` 200、registry `/health` 200。恢复后 endpoint 回归、facet 200。
- [x] 6.3 回滚演练（三条）：
  ① **换 tag**：`sha-a6a626a` 与 `sha-5a668e2` 两个回滚目标在 ccr 均可拉取（skopeo --override-arch amd64 实证）。
  ② **关 `FACET_SITE_ROOT`**：本地起 facet 实测 `/llms.txt` 与 `/robots.txt` 都 503 text/plain、`/` 404——诚实降级，不回落 SPA 软 200。
  ③ **恢复落地页挂载**：`landing-config` 卷仍在 Deployment 里（`grep landing` 命中），回滚无需额外动作。
  **一处订正**：`/api/public/summary` 实测 404，但这**不是本次造成**——该端点从未在代码里实现（`optimize-yizuo-packs` proposal 明写「退役这条只存在于 spec 的路由」）。因此 `landing-config` 的 `featured.json` 是无人读的孤儿，已在 3.2 记录。

## Workflow follow-up

- 归档前跑 `openspec validate` 与 `openspec sync`，把五份 delta 合入主 spec。
- C2 `front-door-on-facet` 的域名切换在本变更全部组完成后开始。

## Workflow follow-up

- **已交棒给 C2 `front-door-on-facet`**：本变更让 facet 具备并实测了直供能力
  （`/llms.txt` 等四路径 200 真字节、`/api/facades-catalog` 62 条带两字段），
  但**外部流量仍走 `agent.finddatatech.cloud` 上的旧静态站**。真正的门面切换
  （边缘 upline、重定向、证书、`skills.`/`mcp.` 的语义）是 C2 的整条内容，
  本变更不碰域名。
- 备份作业已手动跑过一次实证（site 快照 1.37MB/809 条目 + packs.db 同批），
  此后按 `17 3 * * *` 排期。
- 归档时 `openspec sync` 会把五份 delta 合入主 spec。
