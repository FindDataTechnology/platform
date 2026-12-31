# 08 · 路线图 + 风险假设台账

> 槽位：⑧ 路线图 + 风险假设台账 ｜ rev: 1 ｜ 更新：2026-12-28
> 事实基线：Tide 仓库 `d17453b428` 快照、蓝图 `agent-rbac.yaml` v40（2026-12-27）、规则层 `docs/rbac-rule-layer.md` v1.3、特殊处置记录 `docs/tide/special-flow-agent-rbac-2026-12-24.md`（至第 31 轮）

## 里程碑（已发生 + 证据）

| 里程碑 | 状态 | 证据 |
|---|---|---|
| 蓝图与规则层定稿：主体×动作×资源×条件→allow/deny，四层交集、条件 fail-closed、岗位收窄 | 已发生 | `product-blueprints/agent-rbac.yaml` v40（2026-12-27，strict 通过，39 stories 全 ready）；`docs/rbac-rule-layer.md` v1.3（2026-12-26） |
| 统一裁决内核落地：`evaluate / validatePolicy / decisionRecord` + 条件 / 岗位 / 工具面 / 投影 / 目录 / CRUD 生成纯函数 | 已发生 | 代码 `lib/rbac-decision.js` 等 7 模块；核心单测 30/30 通过（2026-12-28 本机复跑） |
| 统一决策记录与读面：`rbac_decisions` / `fleet_rbac_decisions` 同 schema，`#/rbac` 可见面 | 已发生 | `lib/rbac-decision.js:276` decisionRecord；`facet/rbac-routes.js:605` 路由；蓝图 O1/O4 |
| 执行面接入：Facet HTTP 写闸、清单业务 API、MCP 适配器、ACP 目录闸、生成 CRUD | 已发生 | `facet/rbac-routes.js:459` `rbacMiddleware`；`lib/rbac-business-api.js:235`；`lib/rbac-mcp-adapter.js:98`；`lib/rbac-directory.js:67`；`lib/rbac-crud-gen.js:75` |
| 服务清单收编：19 个外部服务 + 内部 `acp-chat` 已 enforce；`facet-host` 656 动作清单仍 shadow；新建策略默认 `enforce` | 已发生（文档口径） | 特殊处置记录（2026-12-25 第 26 轮前后）与 onboarding 文档；本机未重跑生产实证 |
| 蓝图 v40 定稿与本规划素材包（v1）落地 | 已发生 | 本包 8 槽位 + 评审页，`check-pack.mjs packs/tide-agent-rbac` 通过 |

## 下一步候选与优先级依据

| 优先级 | 候选 | 依据 |
|---|---|---|
| P0（发布阻断） | 清理本机/主分支 `host-wire` 快照漂移：重跑 `scripts/rbac-host-wire-gen.mjs` 生成 `lib/rbac-host-routes.js` 与 `rbac/services/facet-host.json`，把 `node --test test/rbac-*.test.mjs` 跑到全绿 | 当前全量 124/122/2（两项 host-wire 快照失败）；`07` G2 阻断发布，且「生成物与源码一致」本身就是收编正确性的门 |
| P0 | 给 `facet-host` 656 动作 shadow → enforce 定灰度门槛：按响应面观测真实 deny 命中量、误拦量为零后再分域切换；切换前后各留一组相反判定决策记录 | 规则层：facet-host 仍 shadow；小范围 enforce 踩坑会更早暴露，但必须先看真实命中与误拦 |
| P1 | 把「权限面未生效」报警做成可见面板项并接入发布验收：`GET /api/rbac/surface`、`RBAC_SURFACE_UNENFORCED` 零请求回合列表 | 已发生过 ACP 无 `session/request_permission` 导致「宣布 enforce 但没真正跑」的诚实点；H6 / R-11 |
| P1 | 为策略保存面补资源模式校验（`validatePolicy` 目前只校验 resource 非空，资源模式由 `team-rbac.validatePermissionItem` 把关） | 避免同一策略从 `POST /api/rbac/policies` 与建队声明入口进入时校验不一致；见风险 R-05 |
| P1 | 用 `06-golden-samples/decision-samples.json` 做 CI 契约测试：每次改 `lib/rbac-decision.js` 自动对拍 9 案例 + 3 策略校验 | 文本真源 + Git diff 的落地方式；防止 reason / verdict / enforced 口径无意漂移 |
| P2 | 后续领域扩展（内容制作 pack 等）复用本工作区 | 用户已同意「基于此版本迭代几次后扩大覆盖范围」；本包是第二份覆盖样本 |

## 风险 / 假设台账

| ID | 风险 / 假设 | 影响 | 证据 | 对策 |
|---|---|---|---|---|
| R-01 | 本机工作树生成物快照过期（`rbac-host-routes.js` / `facet-host.json` 不同步） | 高：全量单测 2 项红；发布门禁若忽略会被误判「全绿」；宿主写路由覆盖判断失真 | 2026-12-28 实跑 124/122/2，失败均在 `test/rbac-host-wire.test.mjs`，输出 `STALE lib/rbac-host-routes.js` / `STALE rbac/services/facet-host.json` | 发布前在干净分支重新生成并提交两个生成物，复跑全量到 124/124；本包 07 已把它列为 blocking_for_release，06 如实记录 |
| R-02 | 把 shadow 当已生效 / 把 `enforced` 误读为「策略档位」 | 高：以为已拦实际未拦（或反过来误报）；审计字段被误读 | `lib/rbac-decision.js:174-235`：`enforced` 只在 deny + enforce 真拦截时为 true；allow 时也是 false；facet-host 656 动作仍 shadow | 05 术语、06 反例 4、07 H3 三处统一口径；UI 必须并列显示 `mode / decision / enforced` |
| R-03 | 某执行面（尤其 ACP 二进制）不发 `session/request_permission`，限制未实际运行 | 高：目录权限宣布 enforce 却没生效 | `lib/rbac-directory.js:105` `permissionSurfaceStatus`；特殊处置记录已明确「诚实点」；`facet/rbac-routes.js:997` 报警 | 回合零请求即 `RBAC_SURFACE_UNENFORCED` + `GET /api/rbac/surface` 聚合；验收 H6；不得只凭代码存在标「已生效」 |
| R-04 | 策略热读不缓存带来的裁决延迟 / 读库压力 | 中：若未来为性能加缓存，会破坏撤销即时生效 | 规则层硬约束：纯函数无缓存，撤销下一请求即生效（R-09） | 只允许 `rbac_settings` 5s 短缓存 + 熔断沿用上次已知档；不得缓存单条策略结果；灰度观测裁决延迟，不用「加缓存」解决性能问题 |
| R-05 | 校验入口不一致：`validatePolicy` 不校验资源模式，`team-rbac.validatePermissionItem` 才校验；岗位声明越界校验返回 `violations` 而非 `errors`，路由层需转成 400 `ROLE_OUT_OF_TEAM_SCOPE` | 中：同一条非法策略可能从不同入口进入得到不同结果；文档若笼统写「保存面都拒收」会失真 | `lib/rbac-decision.js:55-98`；`lib/team-rbac.js:51-65`；`lib/rbac-roles.js:78-103`；`facet/rbac-routes.js:666` | 05 R-04/R-06 已按真实入口分别写清；候选 P1 补统一校验；改代码前先补单测再改 validatePolicy |
| R-06 | 把文档口径当本机实测：如「19 服务 + acp-chat enforce、21 清单 / 1672 动作」来自文档/历史检查，不是本包复跑 | 中：对外承诺状态可能过期 | 特殊处置记录与 onboarding 文档口径（2026-12-25 附近）；本机只复跑了单测与蓝图校验 | 07 G7 标为 non_blocking 且要求注明来源；引用时带文档日期；发布前跑 onboarding 检查再更新数字 |
| R-07 | 蓝图 story 状态（39 条 ready）是台账口径，不等于生产逐条实证 | 中：可能把「蓝图标记 ready」当成「线上已验收」 | 蓝图 strict 输出 `OK — 39 story(ies), version 40`；生产状态需看集群与特殊处置记录 | 01/06 明确区分「蓝图台账口径」与「本机实测」；验收要求 L2 层真实请求闭环（H1/H5） |
| R-08 | 跨团队同名岗位串味 / 岗位策略 id 未带团队前缀 | 中：若策略 principal.id 写成裸 `roleId`，`principalMatches` 允许匹配任意团队同名岗位 | `lib/rbac-decision.js:107-129`：带团队前缀时要求 teamId 一致，但裸 id 也会匹配；`lib/rbac-roles.js:17-28` 规范 id 为 `<teamId>:<roleId>` | 文档与新建面统一使用 `rolePrincipalId(teamId, roleId)` 生成带前缀 id；审策略时查裸 id；后续可在保存面强制 role principal 带团队前缀 |
| R-09 | 多执行面错误码 / 返回体不一致，调用方只能靠状态码猜原因 | 低–中：排障成本与客户端处理分叉 | 已见错误码：403 `RBAC_DENIED`、403 `RBAC_ROUTE_UNMAPPED`、401 `RBAC_IDENTITY_INVALID`、403 `RBAC_OWNER_DENIED`、ACP `-32001` `#fsGate`、503 `RBAC_UNAVAILABLE`（MCP 远端） | 05 R-10/R-11 列出错误码清单；新增执行面必须复用清单并在 06 反例/金样本补一条 |

## 待拍板问题

1. **`facet-host` shadow → enforce 的切换策略**：按服务域分批还是按动作写/读分批？误拦观察窗多长、谁拍板？（建议先写后读、每批留 shadow 对照记录）
2. **资源模式校验是否收进 `validatePolicy`**：收进去会让 API 保存面与建队校验一致，但可能拒掉历史遗留的中间 `*` 策略（需先盘点存量）；不收则要确保所有入口都走 `team-rbac` 同款校验。需产品拥有者拍板。
3. **岗位 principal 是否强制团队前缀**：强制可彻底避免同名岗位跨团队串味，但需要迁移存量裸 `roleId` 策略；建议先只读盘点受影响策略数再定。
4. **决策记录保留期与脱敏**：`rbac_decisions` 含 `requestId` / `channel` / `reason`，长期保留的归档周期与是否做字段脱敏需运维确认（当前规则层未定）。