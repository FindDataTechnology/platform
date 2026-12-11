# §8.7/8.8/8.9/9.2/9.3 阻塞执行计划（2026-12-07）

> 来源：`openspec/changes/recruitment-local-executor/tasks.md` §8–9；openspec base `gitee/main` `069a49dc`。
> 原则：无测试账号、无真平台写操作；只能离线做的当场做完并留证，真机/部署类列清资源、持有人与解除条件。

## 状态总览

| 项 | 状态 | 离线可做完？ | 结论 |
|---|---|---|---|
| §8.7 真实 BOSS 验收 | BLOCKED_ENV | 否 | 需专用招聘号 + 专用求职号 + 测试岗位；本机 `boss` CLI 在 `~/.local/bin/boss`，但 `docs/TEST-ACCOUNTS.md` 无 BOSS 条目 |
| §8.8 真实领英验收 | BLOCKED_ENV | 否 | 需专用个人号 + 公司主页招聘权限 + Easy Apply 测试岗位；前提见 `notes/2026-12-07-8.8-acceptance-prereqs.md` §7 |
| §8.9 ACTION_UNCONFIRMED 演练 | DONE（离线部分） | 是 | bridge 单测已跑绿；页面静态判据由 paas 已有单测覆盖 |
| §9.2 云端部署/staging | BLOCKED_DEPLOY | 否 | `fd-infra-deploy` 清单已有但 tag 仍 `sha-PLACEHOLDER`；v11 上产窗口内本 lane 不出片 |
| §9.3 监控+告警接线 | BLOCKED_DEPLOY | 否 | 无命名埋点/ exporter；无探头 + 定时读者 + 通知通道，按约束不得称闭环 |

## 8.7 真实 BOSS 验收 — BLOCKED_ENV

- **需要资源**：① BOSS 招聘方测试账号（可发岗位、可下架）；② BOSS 求职方测试账号（与招聘号不同实体）；③ 标题含 `TEST`/`测试`/`fd-recruitment` 的测试岗位；④ 本地 BOSS CLI 会话（已登录测试号，`--data-dir` 独立）；⑤ 风险书面许可（非官方接入，写操作可能封号）。
- **持有人**：招聘平台测试账号/合规持有人；执行机持有人（本机）。
- **解除 checklist**：
  1. [ ] 两个测试账号到位并完成隔离确认（禁止主力号、禁止真实雇主）。
  2. [ ] 招聘号发布测试岗位，记录 `job_id`/`security_id`，截图存档。
  3. [ ] 求职号在独立 `data_dir` 登录，跑 `boss status` 预检通过。
  4. [ ] 经确认页执行一次投递，`fd-recruitment-bridge run --once` 产出 `outcome=submitted`。
  5. [ ] `boss me --section deliver` 可见该岗位（截图）；`application_events` 有对应 `intent_id` + `evidence_hash`。
  6. [ ] 立即下架测试岗位、清理测试会话。
- **不得勾的理由**：无测试账号时只能跑 fixture 矩阵（§8.3 已绿），不构成真实写操作验收；对真实雇主投递属禁止项。

## 8.8 真实领英验收 — BLOCKED_ENV

- **需要资源**：① 专用领英个人号（浏览器已登录）；② 公司主页 + Jobs 管理权限账号；③ Easy Apply 测试岗位；④ `mcp-server-linkedin` 会话/`FD_LINKEDIN_MCP_TRANSPORT` 配置；⑤ 风险书面许可。
- **持有人**：领英测试账号/公司主页管理员；执行机持有人。
- **解除 checklist**：
  1. [ ] 个人号与招聘号为两个不同实体，均非主力号。
  2. [ ] 公司主页发布 Easy Apply 测试岗位并记录 `job_id`，标题含明显测试标记。
  3. [ ] 完成 `mcp-server-linkedin --login` 或 `--import-from-browser`，配置 transport（细节见 8.8 前提清单 §3–§4）。
  4. [ ] 创建并确认意图，`submit_easy_apply(confirm_submit=true)` 仅执行一次，返回 `submitted=true`。
  5. [ ] `get_saved_jobs(stage="applied")` 出现该 `job_id`（截图）；`ApplicationEvent` 落账且 `evidence_hash` 可复算。
  6. [ ] 下架测试岗位、登出并清理会话/HTTP token 文件。
- **不得勾的理由**：现有 note §7 明列求职号/招聘号/岗位/配置/会话均缺失，无法启动。

## 8.9 ACTION_UNCONFIRMED 演练 — DONE（离线）

- **已做**：`fd-recruitment-bridge` 分支 `lane-er25/rle-unknown-drill` @ `2b05d1d`，新增 `tests/test_unknown_result_drill.py`；用 `fixtures/boss_apply_unconfirmed.json` 喂 runtime，断言 `outcome=unknown`、`error_code=ACTION_UNCONFIRMED`、`apply_calls=1`、`reports=1`。
- **验证**：`rtk proxy python3 -m pytest -q -s tests/test_unknown_result_drill.py` → `1 passed`，演练输出含 `page_view=unknown` 与两条核对命令。
- **页面/核对命令依据**：paas `gitee/main:web/src/lib/recruitmentGate.ts` `resultView("unknown")` 返回「结果未知，请到 BOSS/领英核对」+ `verifyCommand`；`web/src/lib/recruitmentGate.test.ts:66-67` 静态断言已绿。`RecruitmentResult.tsx:39-40` 渲染 `verifyCommand`。
- **边界**：未做浏览器 ego 快照；若判据要求「真页面截图」，待部署后由主窗口补，不影响离线演练结论。

## 9.2 云端部署 — BLOCKED_DEPLOY

- **现状**：部署清单 `fd-infra-deploy lane-ep19/recruit-deploy @ 8b07271` 已准备 `argocd/app-fd-recruitment-mcp.yaml` + `all-services/fd-recruitment-mcp/values.yaml` 的三条 `secretKeyRef`（`DATABASE_URL`/`PEPPER`/`CONFIRMATION_SECRET`）；`github/main` 上 image 仍 `sha-PLACEHOLDER`。
- **需要资源**：v11 出片窗口（主窗口独占）、PG migration 执行权限、secret 注入、staging 集群访问。
- **持有人**：部署主窗口（出片/tag bump）+ 招聘后端 owner（migration/secret 值）。
- **解除 checklist**：
  1. [ ] v11 上产完成，才允许 tag bump（本窗口内所有 lane 禁止出片/打快照）。
  2. [ ] 新镜像 tag 写入 `all-services/fd-recruitment-mcp/values.yaml`，Gitee mirror 对齐。
  3. [ ] Postgres migration `001_application_intent.sql` 在 staging 应用成功。
  4. [ ] 三个 secret 实际存在；ArgoCD Application Health=Healthy，pod Ready。
  5. [ ] staging `tools/list` 返回预期工具集，并先对账数量：tasks 写「五个工具」，`values.yaml` 注释列六个（list sources / preview / import + 四个 intent 工具）。
  6. [ ] `/v1/bridge/*` 端点连通（`claim`/`report`/`status`）。

## 9.3 监控接线 — BLOCKED_DEPLOY

- **现状**：`fd-infra-deploy:docs/runbooks/recruitment-bridge.md` 已写明：命名计数器/exporter 不存在；事件在 `application_intent`/`application_events` 与本地 `bridge.log`；p95 需 SQL 派生；`chain-probes.json` 的 recruitment 条目属 `recruitment-source-connectors §5.3`，**不是本链**；本链无探头/定时读者/通知通道。
- **需要资源**：读面聚合查询、Prometheus/Grafana（或等价 dashboard）、CronJob 探针 + 定时读者、通知通道（Mattermost）、告警演练窗口。
- **持有人**：可观测性/infra owner（dashboard + 探针 + 通知）+ 部署主窗口（上产与演练）。
- **解除 checklist**：
  1. [ ] 六个 outcome 计数、`bridge_online`、两个 p95 有明确 SQL/埋点来源并接上读面。
  2. [ ] dashboard 展示全部指标，阈值按 7 天基线校准（runbook 建议初值仅参考）。
  3. [ ] 三条告警规则落地：`unknown >5%`、`blocked` 连续 3 次、离线 >10 分钟；各跑一次告警演练并留证。
  4. [ ] 本链探头 + 定时读者登记进 `fd-infra-deploy/tools/chain-probes.json`，通知通道实达；否则不得称「闭环/已通电」。

## 本 lane 未做的事

- 未申请/使用任何真实招聘账号，未对真实雇主投递（§8.7/§8.8）。
- 未出片、未滚 tag、未改部署仓（v11 窗口由主窗口独占）。
- 未把 9.2/9.3 勾选为完成：两者均有未消除的部署/接线前提。
