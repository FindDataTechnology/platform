# pack-distribution Specification

## Purpose

为 `pack.distribute` 第一版固定契约：从 pack manifest 生成确定性的分发计划与静态分发包，复用 `facet install` 与 `fd-pages`，诚实区分 ready 与 published，并提供蓝图/验证绑定供后续自动适配器与遥测迭代。

## ADDED Requirements

### Requirement: 分发计划 MUST 基于 manifest 且复用既有安装链路

`buildDistributionPlan()` MUST 输出 `pack-distribution-plan/1`，包含 pack 摘要、共享链接（publicUrl / packUrl / qrPath）、逐目标对象与护栏。每个目标 MUST 声明 `id`、`kind`、`mode`、`status`、`artifactPath`、`steps`；安装类目标（`workbuddy`、`codex`、`claude-code`）的 `installCommand` MUST 复用 `facet install <packId> --target <harness> --write-mcp`，不得另造一套安装器。

#### Scenario: A1 计划字段与安装命令可核对

- **WHEN** 对一个含 `name`/`version` 的 manifest 传入显式 `packId=pack-demo-123` 并构建 `workbuddy`、`doubao`、`fd-pages` 三个目标
- **THEN** 计划 schema 为 `pack-distribution-plan/1`，三个目标均带 `mode`/`status`/`artifactPath`；`workbuddy.installCommand` 为 `npx @finddatatechnology/facet install pack-demo-123 --target workbuddy --write-mcp`；`doubao` 是 `mode=manual` 且无安装命令；`fd-pages` 是 `mode=auto` 且步骤包含 `--publish fd-pages`

#### Scenario: A2 未真实发布时禁止写成 published

- **WHEN** 构建计划后读取 `targets[].status` 与 `guardrails`
- **THEN** 所有目标 `status` 为 `ready`，不是 `published`；guardrails 明确不编造数据、不模拟点击、不保存凭据、不把核心数据迁出 FACET

### Requirement: 分发包 MUST 可独立打开、可复现且不逃逸输出目录

`buildPackDistributionBundle()` MUST 生成 `index.html`、`release.json`、`share-copy.md`、`targets/<target>.md` 与（有分享链接时）`qr.svg`，并把 manifest `dashboards[].files` 复制到 `dashboard/<id>/...`。静态页 MUST 自包含 CSS/JS、不发起外部网络请求；同一输入与 `--now` 的输出与文件指纹 MUST 一致；看板文件路径含 `..` 或绝对路径时 MUST 拒绝。

#### Scenario: A3 分发包内容与看板入口

- **WHEN** 用一个带技能、内嵌看板文件和 `--public-url` 的 manifest 构建分发包
- **THEN** 输出包含 `index.html`、`release.json`、`share-copy.md`、`qr.svg`、`targets/workbuddy.md`、`targets/doubao-workbench.md`、`targets/doubao/skills/<skill>/SKILL.md` 与 `dashboard/<id>/web/index.html`；`release.json` 的 `artifacts` 含各内容文件 sha256 且不含自身；`index.html` 引用内嵌二维码并展示目标卡片

#### Scenario: A4 真实浏览器手机/桌面视口验收

- **WHEN** 用 Playwright 以 390×844 与 1440×1000 打开由 `model-training-workbench` 生成的 `index.html`
- **THEN** `document.documentElement.scrollWidth <= clientWidth`，无 console error / pageerror，页面包含 pack 名称、安装命令、目标卡片、看板入口与二维码图片

### Requirement: CLI 与能力声明 MUST 可用且保持边界

`facet distribute` MUST 支持 `--out`、`--pack-id`、`--targets`、`--base-url`、`--public-url`、`--publish fd-pages`（及 `--slug`、`--site-id`、`--ttl-hours`、`--fd-pages-cli`）、`--now`、`--json`、`--dry-run`；成功返回 0，参数/读取/构建/发布失败返回非 0 并给出结构化错误；`--publish fd-pages` MUST NOT 与 `--public-url` 同时使用。`abilities/pack-distribute/pack.distribute.json` MUST 通过 `ability/1` 校验，contract.verifiers 指向真实测试文件。

#### Scenario: A5 CLI 写盘与 dry-run

- **WHEN** 对测试 pack 运行 `facet distribute <packDir> --out <dir> --pack-id ... --json`
- **THEN** 退出码 0，输出单行 JSON 含 `outDir`/`files`/`targets`/`share`，磁盘存在 `index.html`、`qr.svg`、`release.json`；`--dry-run` 不创建输出目录；非法 `--public-url` 返回结构化错误

#### Scenario: A6 Ability 声明通过校验

- **WHEN** 运行 `node facet/cli/facet.js ability validate --file abilities/pack-distribute/pack.distribute.json`
- **THEN** 返回 `{"ok":true,"valid":true,"errors":[]}`

### Requirement: `--publish fd-pages` MUST 通过真实管理 API 发布并回填结果

`facet distribute ... --publish fd-pages` MUST 通过 fd-pages CLI/管理 API 读取 `FD_PAGES_URL` 与 `PAGES_API_TOKEN`（或 `FD_PAGES_TOKEN`）完成 preflight；新发布 MUST 调用 `publish` 并在复用站点时通过 `shares --site` 找到 active share 或新建分享； MUST 用平台返回的真实 `publicUrl` 重建 bundle、页面与二维码，再调用 `version upload` 上传最终版本。只有拿到真实 `publicUrl` 时才允许把 `fd-pages` 目标置为 `published` 并记录 `siteId`/`shareId`/`slug`/`publicUrl`/`qrUrl`/`version`；其余目标保持 `ready`。凭据 MUST NOT 写入输出目录或出现在 stdout/stderr。

#### Scenario: A8 自动发布并回填真实公网链接

- **WHEN** 使用测试用 fd-pages CLI 替代实现运行 `facet distribute <packDir> --publish fd-pages --site-id sit_test_1 --json`
- **THEN** 调用顺序为 preflight → shares → version upload；输出 `publish.publicUrl`/`qrUrl` 为平台返回值，`release.json` 的 fd-pages 目标 `status=published` 且带 `version=2`，`index.html` 含该公网 URL 与内嵌二维码，其他目标仍为 `ready`

#### Scenario: A9 预检失败不标 published

- **WHEN** fd-pages preflight 返回 `ok=false`
- **THEN** CLI 返回退出码 1 与结构化错误 `fd_pages_preflight_failed`，`release.json` 的 fd-pages 目标保持 `ready`，不写入任何凭据

### Requirement: 发布台账 MUST 持久化真实发布并支持幂等查询

`pack_distribution_releases` MUST 记录 tenant、pack、target、状态、siteId/shareId、publicUrl/qrUrl、platformVersion、publishedAt、expiresAt、summary、release_json 快照、createdBy 与撤回审计字段。`facet distribute --record` 与 `facet distribute releases record` MUST 只接受 `status=published` 且带 http(s) publicUrl 的 `pack-distribution-plan/1`，否则返回 `PACK_DISTRIBUTION_RELEASE_INVALID`。同一 tenant+pack+target+site/share/publicUrl+platformVersion MUST 幂等更新同一条记录。`expiresAt` MUST 来自 fd-pages 返回的分享 `expiresAt`，缺失时为 null，不编造。

#### Scenario: A10 真实发布入账、列表与详情

- **WHEN** 登记一份 `pack-distribution-plan/1`（fd-pages 目标 `status=published` 且 publicUrl=`https://pages.example.test/p/demo/`，version=2）
- **THEN** 返回 `pack-distribution-api/1` 记录且 `created=true`，id 匹配 `pdr_<16 hex>`；同输入再次登记 `created=false` 且 id 不变；按 tenant 列表可查到记录且列表项不含完整 release 快照；详情包含 `release.schema=pack-distribution-plan/1` 与公开 URL

### Requirement: 发布台账 HTTP API MUST 提供租户隔离与撤回登记

HTTP API（`pack-distribution-api/1`）MUST 提供发布台账列表/登记/详情/撤回接口与租户隔离（匿名 401、跨租户 403、缺 PG 503）。revoke 默认只登记台账；传 `platform:true` 时 MUST 先真实撤回 fd-pages 分享再入账，失败不得改台账。

#### Scenario: A11 撤回登记与访问边界

- **WHEN** 对已入账记录调用 revoke 接口（默认或 `platform:true`），或匿名/跨租户访问列表
- **THEN** 默认 revoke 后 status=`revoked` 并带 revokedBy/revokeReason/revokedAt，响应 `platformRevoked=false` 且提示需由 fd-pages 等平台执行；`platform:true` 且注入平台撤回成功后 `platformRevoked=true` 并附带 platformRevocation，非 fd-pages 记录返回 400 且台账保持 published；匿名访问 401，跨租户 403，缺 PG 503

### Requirement: 台账撤回 CLI MUST 支持 --platform 真实撤回 fd-pages 分享

`facet distribute releases revoke <releaseId> --platform` MUST 先调用 fd-pages revoke 撤回记录关联的 shareId，成功后再把台账登记为 revoked 并返回 `platformRevoked=true`。平台已撤回时 MUST 幂等返回 `alreadyRevoked=true`。非 fd-pages 或缺少 siteId/shareId MUST 返回 `PACK_DISTRIBUTION_PLATFORM_REVOKE_UNSUPPORTED` 且不改台账。

#### Scenario: A12 真实撤回 fd-pages 分享

- **WHEN** 对一条带 siteId/shareId 的 fd-pages published 记录运行 `facet distribute releases revoke <releaseId> --platform`
- **THEN** fd-pages 分享被真实撤回、公开链接返回 HTTP 404，台账 status=revoked 且 platformRevoked=true；再次运行幂等返回 alreadyRevoked=true；非 fd-pages 记录报 PACK_DISTRIBUTION_PLATFORM_REVOKE_UNSUPPORTED

### Requirement: 发布台账 MUST 提供人侧管理面 /pack-distributions

登录用户访问 `/pack-distributions` MUST 能看到当前租户发布记录统计、列表、筛选、详情（公开链接、二维码、平台版本、分享有效期与 7 天内过期/已过期提示、访问统计、审计、release.json 快照）并登记撤回。撤回 MUST 默认只登记台账，提供「同时真实撤回 fd-pages 分享」勾选（传 platform:true），并诚实提示 `platformRevoked=false` 与失败原因；未登录 401 MUST 展示登录入口；1440×1000 与 390×844 MUST 无横向溢出、无 console error。

#### Scenario: A13 管理面列表、详情与撤回

- **WHEN** 已登录用户打开 /pack-distributions，选择一条 published 记录并填写原因点击「登记撤回」（可勾选真实撤回）
- **THEN** 列表与统计来自 GET /api/pack-distribute/releases；详情来自 GET /api/pack-distribute/releases/:releaseId 并显示 release_json 快照、分享有效期提示与访问统计；默认撤回调用 POST /api/pack-distribute/releases/:releaseId/revoke 后状态变 revoked 且提示 platformRevoked=false；勾选真实撤回时请求带 platform:true 并显示真实结果；390 宽视口无横向溢出

### Requirement: 分发页访问统计 MUST 可选启用、无 Cookie、公开限流并可归因

访问统计 MUST 默认关闭，仅在 `--publish fd-pages --telemetry` 时可启用；页面 beacon MUST 无 Cookie、不采集身份信息并如实披露。`POST /api/pack-distribute/events` MUST 公开、按 IP+siteId 限流、按 siteId+shareId 归因写入 `pack_distribution_events`；非法事件 400，未知站点 202 `recorded=false`。

#### Scenario: A14 遥测开关与页面 beacon

- **WHEN** 使用 `--publish fd-pages --telemetry --telemetry-endpoint https://facet.example.test/api/pack-distribute/events` 构建发布包，与不加 `--telemetry` 对比
- **THEN** 启用的 release.json 含 telemetry.cookies=false 与事件白名单，index.html 含内联 beacon 的 siteId/shareId/endpoint 与 view/qr_click/copy_command、无外链脚本且披露无 Cookie 统计；未启用时 release.json 无 telemetry、index.html 保持不采集声明；`--telemetry` 未搭配 `--publish fd-pages` 返回错误

#### Scenario: A15 公开事件上报、限流与台账统计

- **WHEN** 匿名向 `POST /api/pack-distribute/events` 上报合法/非法事件与未知站点事件，随后登录查看详情
- **THEN** 合法事件返回 202 recorded=true 并写入 pack_distribution_events；未知站点返回 202 recorded=false；非法事件类型 400；超过每分钟限额返回 429 `PACK_DISTRIBUTION_EVENT_RATE_LIMITED`；详情 `eventStats.total/byType/lastEventAt` 正确且按租户隔离；不保存 IP 或 Cookie

### Requirement: 蓝图、变更与验证绑定 MUST 可追溯

`product-blueprints/pack-distribution.yaml` MUST 含 ready 故事与后续 draft 故事；`openspec/changes/pack-distribution-ability/` MUST 记录 proposal/spec/tasks；`verification/bindings/pack-distribution.yaml` MUST 把 A1/A2 场景绑定到真实测试。

#### Scenario: A7 静态校验通过

- **WHEN** 运行 `node scripts/check-product-blueprint.mjs --strict`、OpenSpec 校验与 `node scripts/check-verifiability.mjs --base origin/main --head HEAD`
- **THEN** 新蓝图/变更通过校验，验证绑定包含 `us-pack-distribute-plan`、`us-pack-distribute-bundle`、`us-pack-distribute-publish-fd-pages`、`us-pack-distribute-release-ledger`、`us-pack-distribute-ledger-ui` 与 `us-pack-distribute-telemetry` 的场景且指向存在的测试
