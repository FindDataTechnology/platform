# Tasks

## 1. ability 与 op 实现

- [ ] 1.1 新增 `lib/infra-ops.js`：导出 `infraOps`（op → handler），沿用 `lib/board-ops.js` 的 read envelope（`{data, sources}` / `{ok:false, reason, code}` / `{empty:true, reason}`），不复制任何既有查询逻辑。无源可读时返回 `SOURCE_UNAVAILABLE` + `lastOkAt`，**不返回 0 值**。
- [ ] 1.2 `ops.nodes` / `ops.workloads` / `ops.cronjobs`：读 collector 的 `GET /snapshot.json`（内网 ClusterIP，env 注入 base url），把快照投影成 widget 行；快照带 `__error` 时整 op 报源不可读并带采样时间。
- [ ] 1.3 `ops.workNodes`：读 `facet_work`.`fleet.work_nodes`（role `fleetwork`），按账本自带 `staleAfterMs` 判 `online/silent`，输出 `ageSeconds / harness / spaces / capabilities`；连接不上库时 `ok:false` 并附原因（不返回空数组冒充「没有节点」）。
- [ ] 1.4 `ops.agents`：投影 wanxing observer `/api/fleet/v1/board`（状态计数、runners、turns/errors、wake p50/p95、ingest lag）；observer 不可达时降级为 `ok:false` 并保留最后成功时间。
- [ ] 1.5 `ops.billing`：读 platform 自身 `/api/ops/pack-usage` 与 billing board 聚合，字段与既有板子一致。
- [ ] 1.6 `ops.verdict`：按 design D4 聚合，返回 `level / items[{id,level,evidence,action}] / staleSources[]`；判定读写不到时输出 `level:"unknown"` 与原因，**不得默认 ok**。
- [ ] 1.7 单测（`node --test`）：源缺失 → `ok:false`；源可读零行 → `empty:true`；`workNodes` 全 silent → `verdict=incident`；部分 silent → `degraded`；CronJob suspend → 计 stale；任一源 stale → 判定至少 `degraded`。

## 2. board 与导航

- [ ] 2.1 `lib/platform-board-spec.js`：`BOARD_WIDGETS` 增 `builtin:ops`，widget 顺序为 判定 → 集群节点 → 工作负载链 → 计划任务 → 工作节点 → agent fleet → 账单；每个 widget 的 `op` 必须是 1.x 已实现的 op（校验脚本拒绝指向未实现 op）。
- [ ] 2.2 `<Workbench>` 渲染验收：op 失败时该 widget 显示错误态与原因，页面其余节照常渲染（不得整页空白）。
- [ ] 2.3 导航增第 13 条「运维」（五语言标题，`facet/web` 与 `web` 两侧同步；标题取自 i18n 表，不硬编码中文）。
- [ ] 2.4 深度链接：`/board/ops` 直达；旧 `paas-admin.finddatatech.cloud` 在退役期 302 到该路径。

## 3. 权限与归因

- [ ] 3.1 `lib/rbac-resource-catalog.js`：新增资源 `ops.*` 读 action 与 `ops.view` 组门；缺省对运维组 allow、其它组 deny；未知 `ops.*` action fail-closed（复用 `lib/rbac-decision.js`，不新造裁决点）。
- [ ] 3.2 审计：每次 `/api/ability-ops/facet-ops-board/*` 调用写入调用方身份与 op 名（复用现有 ability-call 记录），人工浏览与 agent 调用同一族记录。
- [ ] 3.3 MCP 投影：同一能力经 `rbac-mcp-adapter` 暴露；`tools/list` 只列 `ops.*` 只读工具，无写工具（负例：调用不存在写工具名必须 400/404，不得静默成功）。

## 4. collector 瘦身

- [ ] 4.1 `ops-console.yaml`：删除 Service 的 NodePort（改 ClusterIP）、删除 `WATCHED_DEPLOYS` 之外的一切渲染相关 env；`/` 与 `/api/board.json` 保留一版供第 1 步双跑对齐，标注 deprecated + 截止日期。
- [ ] 4.2 新增 `GET /snapshot.json`：输出 `{sampledAt, k8s:{nodes,deployments,cronjobs,argocd}|{__error}, lastOkAt}`，无鉴权、只在 ClusterIP 内可达（记入注释：这是有意的，快照不含判定）。
- [ ] 4.3 SA 收窄：`nodes` 读保留；删掉与本 board 无关的额外权限；`Role` 只覆盖 `deployments/pods/events/cronjobs` 的 get/list（watch 仅在确有需要时保留）。
- [ ] 4.4 Logto 专应用与 `OPS_CONSOLE_TOKEN` 从 Secret 撤下；进程改为「无 TOKEN 也能启动」，启动日志明确写 collector 模式。

## 5. 判据（必须跑真集群、真账本）

- [ ] 5.1 对齐脚本 `scripts/check-ops-board.mjs`：同刻比对 ①`kubectl get nodes` 的 Ready 集合 ②`kubectl -n fd-prod get deploy` 的 ready/replicas ③`kubectl get cronjobs` 的 lastSuccessfulTime ④`psql` 读 `fleet.work_nodes` 的 online/silent 集合 —— 与 op 输出逐项一致，任何一项不一致退出码非 0。
- [ ] 5.2 失败注入：断开 collector（scale 0）→ `ops.nodes` 报源不可读、判定 `degraded`、页面照常渲染；断开 observer → `ops.agents` 报不可读并保留 lastOkAt。
- [ ] 5.3 权限负例：非运维组账号打开 `/board/ops` → widget 显示无权限而非数据；`ops.write` 等未知 action 被拒并留痕。
- [ ] 5.4 线上验收截图与读数：board 上线后在真实域名打开，截图 + op 原始 JSON 一起入证（`evidence/`），并记录与 5.1 同刻数值。

## 6. 退役与文档

- [ ] 6.1 撤 `tools/host/edge/Caddyfile` 的 `paas-admin` 站点块（先改 302，再删）；`fd-infra-deploy` 内所有对 `paas-admin` 的引用同步更新（`PORTS.md`、`edge/`、`check_edge_upstreams.py`）。
- [ ] 6.2 删 `ops-console-code` ConfigMap 的整份页面代码（第 4.1 的 deprecated 版到期后）。
- [ ] 6.3 文档：`docs/` 增一页「运维读数去哪看」——board 路径、op 清单与各自真源、判定口径、collector 的边界、以及「写操作不在这里」。
- [ ] 6.4 经验回写：把「旁路控制台 → ability + 内建 board」的迁移步骤与踩坑写进 `experience/`，并按团队约定 sync + verify。

## 7. 收尾判据

- [ ] 7.1 `paas-admin` 域名不再解析到旧服务，且书签经 302 落到运维 board。
- [ ] 7.2 仓库内不存在第二处维护 `OPS_CONSOLE_TOKEN` 或自建 OIDC session 的代码。
- [ ] 7.3 agent 侧能在不接触任何平台外域名的情况下，用同一 ability 回答「机器还在不在、能不能派活」，答案与 board 判定一致。
