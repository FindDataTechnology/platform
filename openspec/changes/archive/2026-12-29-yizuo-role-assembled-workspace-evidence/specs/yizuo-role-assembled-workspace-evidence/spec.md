# yizuo-role-assembled-workspace-evidence Specification

## Purpose

锁定 yizuo 蓝图 `us-yz-role-assembled-workspace`（按角色开 workspace，首配装好套装、专家与首屏）
两条验收场景的证据口径：以某角色开 workspace 时首配产出该角色的套装（pack）、专家与首屏三件，
打开即在工作面上（A1）；某角色没有任何已发布套装时明确报告角色配置缺失、不开出半装配的空
workspace（A2）。证据以 `server/routes/onboarding.js` 的 `POST /api/onboarding/role-workspace`
真实 HTTP 路由、`server/onboarding.js` 的 `buildPlan` / `roleWorkspaceReadiness` 与
`server/layout.js` 的 `resolveForUser` 真实布局解析（`test/role-workspace.test.mjs`）及
`scripts/test-yizuo-stories.mjs` 的 A1/A2 场景探针为准，并完成 `acceptance.yaml` 声明与蓝图
`links.changes` 双侧登记。

## ADDED Requirements

### Requirement: us-yz-role-assembled-workspace 的验收以真实首配路由与真实布局解析为证据源

yizuo 蓝图的 `us-yz-role-assembled-workspace` SHALL 以 `POST /api/onboarding/role-workspace`
（真实 express loopback 路由 + `buildPlan` / `roleWorkspaceReadiness` + 真实 `resolveForUser`
布局解析）为证据对象；判据 MUST 是可执行断言：首配未同时产出该角色的套装（pack）安装、默认专家
选中与首屏（`layoutPreset` + `landing`）三件，`resolveForUser` 解析出的 `landing` 不是该首屏，
或角色没有任何已发布套装时未返回 `role_config_missing` 且留下角色写入 / 套装安装 / 专家切换 /
阶段推进等副作用时，MUST 具名报红。

#### Scenario: 按角色开 workspace 首配产出套装、专家与首屏且打开即在工作面

- **WHEN** 运行 `node scripts/test-yizuo-stories.mjs --story us-yz-role-assembled-workspace --scenario A1`
- **THEN** 退出 0：以 `role: "legal"` 调用 `POST /api/onboarding/role-workspace` 返回 200 且
  `ok: true`，`results` 为 `[{ packId: "PK1", name: "识律 · 合同审查套件", status: "installed",
  version: 3 }]`（经真实市场解析安装该角色的套装）、`expert` 为 `{ status: "selected",
  id: "pack-contract-reviewer" }`（默认专家已切换）、`firstScreen` 为 `{ layoutPreset: "simple",
  landing: "/boards/lex" }`；意图档案 `stage === "provisioned"`、`roles[0] === "legal"`，
  角色指派 `primary === "legal"`，且真实布局解析 `resolveForUser` 的 `layout.landing ===
  "/boards/lex"`（打开即在工作面上）；重复进入幂等（`status: "already-installed"`，不重复安装）；
  `/api/onboarding/answers` 的 plan 与 `/api/onboarding/provision` 报告同一 `landing` 与
  `firstScreen`；默认专家不在聊天目录时如实报告 `substituted`（`selected: "local"`）而不隐藏。

#### Scenario: 角色无已发布套装时报告配置缺失且零副作用

- **WHEN** 运行 `node scripts/test-yizuo-stories.mjs --story us-yz-role-assembled-workspace --scenario A2`
- **THEN** 退出 0：marketplace 开启但该角色的套装无已发布/可解析项时，`POST
  /api/onboarding/role-workspace` 返回 422，`ok: false`、`code: "role_config_missing"`、
  `reason: "no_published_pack"`、`error` 含「角色配置缺失」、`missing` 列出未解析引用
  `[{ ref: "识律 · 合同审查套件", status: "unavailable" }]`；零副作用：未安装任何套装、
  未切换专家、意图档案 `roles` 为空且 `answeredAt === null`、`stage === null`、角色指派仍为
  `standard`；无配方（`recipe_missing`）、marketplace 关闭（`marketplace_off`）与未知角色
  （400 `unknown_role`）同样明确拒绝且零副作用；套装安装失败时返回 502
  `role_assembly_failed`，不切专家、不推进阶段、不写角色（不开出半装配的空 workspace）。

#### Scenario: 声明与蓝图双侧登记

- **WHEN** 运行 `node scripts/check-story-acceptance-decl.mjs yizuo-role-assembled-workspace-evidence`
- **THEN** 2 条 dotted 场景声明 valid；`product-blueprints/yizuo.yaml` 的
  `us-yz-role-assembled-workspace` 的 `links.changes` 含
  `yizuo-role-assembled-workspace-evidence`，且 status 仍为 ready（不手改 verified）。