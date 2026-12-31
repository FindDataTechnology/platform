# 01 · 项目一页纸（Project Canvas）

> 槽位：① 项目一页纸 ｜ rev: 1 ｜ 更新：2026-12-28
> 项目：Tide Agent RBAC（统一权限内核）｜ 领域：软件研发 ｜ 依据：`product-blueprints/agent-rbac.yaml` v40、`docs/rbac-rule-layer.md` v1.3、`docs/tide/special-flow-agent-rbac-2026-12-24.md`

## 一句话定位

让每个 agent、agent 团队与接入业务系统，都带着一份**可判、可收窄、可撤销、可审计**的授权运行：工具调用、目录读写、业务 API 动作都由同一颗裁决点回答 `主体 × 动作 × 资源 × 条件 → allow / deny`，并产出同 schema 的决策记录。

## 为什么做 / 给谁做（Why / Who）

**今天的问题**：权限散在五处各判各的——`ADMIN_GROUPS`、registry 组∩scope、pack `allowTools`、public-facing deny 集、只管表现层的 role-system；没有统一的「主体×动作×资源」裁决。结果：

- agent 主体立了模型，却没有赋权面；
- 本地目录权限只有按会话人工切换的 sandbox preset，无语按岗位声明的持久策略；
- 传统业务 API 只到身份头注入，动作不进裁决、决策无跨系统记录；
- 组在登录时定格，撤销要重新登录；
- 「换了宿主就更宽松」「声明了限制≠限制在跑」这类缺陷无法从一处发现。

**给谁用**（蓝图 roles）：

| 角色 | 想要什么 |
|---|---|
| 产品拥有者（团队主人） | 给 agent 与团队授予最小必要权限，随时能收窄与撤销，出事能查到一次判定 |
| AI agent（岗位） | 清楚自己这一岗准做什么，越界时得到明确拒绝而不是静默失败 |
| pack 作者 | 在 pack/persona 里声明岗位所需工具与目录，安装后由平台裁决，不自己造权限体系 |
| AI 团队构建者 | 给出数据模型与权限声明，生成的 CRUD 服务自动接入统一裁决，不用手写鉴权 |
| 运维者 | 授权决策可观测、可审计，降级面如实呈现「限制未生效」，不出现沉默放行 |

## outcomes（可观测判据）

来自蓝图 `outcomes`（O1–O5，原文）：

- **O1**：任一次越权尝试（工具 / 目录 / 业务 API）都在同一处被拒并留下同 schema 的决策记录。
- **O2**：团队授权被岗位缺省继承，岗位只能收窄不能放宽；改一处声明，工具面与目录面同时变。
- **O3**：新授权层只叠加不放宽既有四层闸（装包组门 / registry scope / public-facing deny / pack allowTools）。
- **O4**：授权变更对下一请求即时生效，且每次裁决可按主体与时间检索（含 revoke 前后相反判定）。
- **O5**：AI 团队从规格生成的 CRUD 服务生来受统一裁决管辖，生成物不携带自判权限。

## out-of-scope（边界）

蓝图 `out_of_scope`（7 条）与 `docs/rbac-rule-layer.md` §8：

- 不替换 Logto 身份源，不自研 IdP；组与组织仍来自 Logto claim。
- 不做用量计费与配额（沿用 registry preflight 三件套）。
- 不引入 Directus / NocoDB / Hasura 一类整套低代码平台。
- 不做跨组织联邦授权与 B2B 委托链（本期只覆盖本租户内主体）。
- 不在本期改 dsh/ACP 运行时本体（只在其既有裁决面上接策略来源）。
- 新授权层不得绕开或替代既有四层闸，只叠加。
- 不重写 fd-mcp-registry 既有 scope 存储，迁移按「平移后逐项收编」演进。
- 规则层约定：不做策略缓存/订阅推送（热读 + 撤销即时生效是硬约束）；不做审批 obligation 执行器；不做每 MCP server 各自 RBAC/ACL。

## 关键假设与数字

| 项 | 事实 / 来源 |
|---|---|
| 蓝图规模 | `agent-rbac.yaml` v40（2026-12-27）：39 条 user_story（蓝图校验 `strict` 通过；全部 `ready` 为蓝图台账口径），5 outcomes、5 roles、7 out_of_scope |
| 主体种类 | 5：`user / agent / team / role / service`（`lib/rbac-decision.js` `PRINCIPAL_KINDS`） |
| 动作枚举 | 5：`read / create / update / delete / call`；未知动作 fail-closed |
| 资源模式 | 仅 `*`、尾部 `prefix*`、精确值；不支持正则/glob（策略要给人审） |
| 条件表达式 | 组合 `all/any/not` + 12 个叶子运算符（`eq / ne / in / nin / gt / gte / lt / lte / starts_with / ends_with / contains / exists`）；嵌套 ≤5 层、节点 ≤64、分支 ≤32 |
| 判序 | 主体匹配 → 动作匹配 → 资源匹配 → 条件求值 → 岗位声明收窄 → deny 优先（shadow 只记不拦）→ 默认档 |
| 核心单测 | `node --test test/rbac-decision.test.mjs test/rbac-roles.test.mjs test/rbac-toolface.test.mjs test/rbac-conditions.test.mjs test/rbac-projection.test.mjs test/rbac-directory.test.mjs test/rbac-crud-gen.test.mjs` → 30 tests / 30 pass（2026-12-28 本机实跑） |
| 全部 RBAC 单测快照 | `node --test test/rbac-*.test.mjs`（28 文件）→ 124 tests / 122 pass / 2 fail；2 项是 `test/rbac-host-wire.test.mjs` 的生成物快照过期（`lib/rbac-host-routes.js`、`rbac/services/facet-host.json`），见 08 风险台账 |
| 生产 / 接入状态 | 19 个外部服务 + 内部 Coding 工作区 `acp-chat` 清单已 enforce；`facet-host` 宿主 656 动作（345 写 + 311 读）清单仍 shadow（文档 §7 / 特殊处置第 26 轮） |
| 当前代码锚点 | Tide 仓库 `d17453b428`（2026-12-28 本机快照）；蓝图 v40 校验命令：`node scripts/check-product-blueprint.mjs --strict product-blueprints/agent-rbac.yaml` → `OK — 39 story(ies), version 40` |

## 成功长什么样（可验收的三件事）

1. **单一答案**：同一越权请求（工具 / 目录 / 业务 API / MCP）都能在 `rbac_decisions` 或 `fleet_rbac_decisions` 查到同 schema 记录（`principalKind / principalId / action / resource / verdict / reason / policyId / mode / enforced`）。
2. **只收窄不放宽**：岗位声明相对团队授权只能收窄；新层不绕过既有四层闸；空数组真实收窄到空；未知字段/动作/资源模式 fail-closed。
3. **改完即生效**：撤销策略后下一请求即 deny（无缓存）；决策可按主体与时间检索；降级面（如无权限请求面）如实呈现 `RBAC_SURFACE_UNENFORCED`，不静默放行。

## 来源（可复核）

- `product-blueprints/agent-rbac.yaml`（v40，2026-12-27）：vision / problem / outcomes / roles / out_of_scope / 39 stories
- `docs/rbac-rule-layer.md`（规则层规范 v1.3，2026-12-26）：模型 / 条件 / 执行面 / 建队四层交集 / 测试命令 / 离线重放
- `docs/tide/special-flow-agent-rbac-2026-12-24.md`（第 1–31 轮处置记录）：落地故事、发布、生产实证
- 代码：`lib/rbac-decision.js`、`lib/rbac-conditions.js`、`lib/rbac-roles.js`、`lib/rbac-toolface.js`、`lib/rbac-directory.js`、`lib/rbac-business-api.js`、`lib/rbac-crud-gen.js`、`lib/rbac-projection.js`、`lib/rbac-mcp-adapter.js`、`lib/team-rbac.js`、`facet/rbac-routes.js`