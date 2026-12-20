# facet-pack-dashboard-ia — Spec Delta

## Purpose

让谦面（facet）宿主成为 pack 自带看板的一等发现面：已装 pack 有只读清单、用户有稳定的「我的功能集」入口、只有真正声明 dashboard 的 pack 才出现打开入口，且空态、错误态与数据来源都能如实呈现，两种「看板」不再同名混淆。

## ADDED Requirements

### Requirement: 谦面宿主提供只读的已装 pack 清单

谦面宿主 SHALL 提供 `GET /api/mypacks`，以与 cell（壹座）同形的 `{packs:[...]}` 载荷返回本部署 `installed_packs` 的只读投影（每项含 `packId`、`name`、`version`、`manifest` 等既有字段），并附 `sources` 与 `sampledAt`；该路由 MUST 只读，非 GET 方法 MUST 继续返回 501 `INSTALL_IS_A_BASE_SURFACE`。

#### Scenario: 已装 pack 逐条列出

- **WHEN** 本部署的 installed_packs 台账有两条记录，请求 `GET /api/mypacks`
- **THEN** 响应 `ok:true` 且 `packs` 恰为两条，每项含 `packId`、`name`、`version` 与可解析的 `manifest`；`sources` 含 `installed_packs`，`sampledAt` 为采样时刻

#### Scenario: 空台账是空态而不是错误

- **WHEN** 台账可读但零条记录，请求 `GET /api/mypacks`
- **THEN** 响应 `ok:true` 且 `packs:[]`，不含 `error`；前端据此渲染空态而非错误页

#### Scenario: 台账不可读如实报错

- **WHEN** installed_packs 读取抛错（DB 打不开或表缺失）
- **THEN** 响应 `ok:false` 且 `error.reason` 非空，MUST NOT 以 `packs:[]` 伪装成空台账

#### Scenario: 未就绪的台账与空台账可区分

- **WHEN** DB 未就绪（`isDbReady()` 为 false）时请求 `GET /api/mypacks`
- **THEN** 响应 `ok:true`、`packs:[]` 且 `store.ready:false` 与 `store.reason:"store_not_ready"`；与「可读但零行」由 `store.ready` 区分

#### Scenario: 写方法仍是 501

- **WHEN** 对 `/api/mypacks` 发 `POST`，或对 `/api/mypacks/<id>` 发任意写方法
- **THEN** 返回 501 且 `code` 为 `INSTALL_IS_A_BASE_SURFACE`；随后的 `GET /api/mypacks` 仍按读面正常响应

#### Scenario: 托管面匿名 401

- **WHEN** 托管姿态（配置了登录）下匿名请求 `GET /api/mypacks`
- **THEN** 返回 401 与 `loginUrl`；已登录用户得到 200 与同一载荷

### Requirement: 「我的功能集」是 `#/packs` 内可深链的子视图

谦面壳 SHALL 在 `#/packs?view=mine` 呈现「我的功能集」子视图，并在账号控件为已登录访客（含 local 的 `owner@local`）提供入口；`#/packs` 无该参数时 MUST 继续渲染市场列表，未知 `view` 值 MUST 回落到市场而非空白。

#### Scenario: 账号入口直达我的功能集

- **WHEN** 已登录访客打开账号控件并选择「我的功能集」
- **THEN** 地址变为 `#/packs?view=mine`，「我的功能集」子视图渲染已装 pack 清单且视图切换器处于选中态

#### Scenario: 深链与刷新保持同一子视图

- **WHEN** 直接打开或刷新 `#/packs?view=mine`
- **THEN** 「我的功能集」子视图渲染，市场列表不抢占首屏

#### Scenario: 未知 view 回落市场

- **WHEN** 打开 `#/packs?view=does-not-exist`
- **THEN** 市场列表渲染且页面非空白，地址不被改写

#### Scenario: 匿名深链不空白

- **WHEN** 托管面匿名访客打开 `#/packs?view=mine`
- **THEN** 子视图渲染登录引导（含登录入口），壳层其余部分正常，不出现整页空白

### Requirement: 看板入口只在 pack 声明 dashboard 时出现

「我的功能集」的每一行 SHALL 显示 pack 名称、版本与来源；仅当该 pack 的 manifest 声明 `dashboard` 段时，行内 SHALL 出现 dashboard 徽标与「打开看板」，其链接 MUST 指向本宿主的 `/api/pack-dashboard/<packId>/` 并以新标签打开（`rel` 含 `noreferrer`）；未声明的 pack MUST NOT 渲染该动作，也 MUST NOT 渲染为禁用占位。

#### Scenario: 声明 dashboard 的 pack 有徽标与打开入口

- **WHEN** 已装 pack 的 manifest 含 `dashboard: {entry, assetsDir, title}`
- **THEN** 该行显示 dashboard 徽标与「打开看板」，`href` 为 `/api/pack-dashboard/<packId>/`，`target` 为新标签且 `rel` 含 `noreferrer`

#### Scenario: 未声明的 pack 没有入口也没有死按钮

- **WHEN** 已装 pack 的 manifest 不含 dashboard 段
- **THEN** 该行仍出现（名称/版本/来源可见），但不含「打开看板」按钮或链接，也不含禁用的同名控件

#### Scenario: 打开入口落到沙箱托管

- **WHEN** 跟随「打开看板」请求该 pack 的看板根路径
- **THEN** 返回 200，响应头 `Content-Security-Policy` 为 `sandbox allow-scripts` 且不含 `allow-same-origin`，且无任何凭据头注入

### Requirement: 读面诚实且两种看板可区分

「我的功能集」SHALL 展示读面响应的 `sources` 与 `sampledAt`；空态（零条）与错误态（`ok:false`）MUST 在文案与视觉上可区分，MUST NOT 把不可读渲染成 0；pack 自带看板与既有壹座图表资源 SHALL 各有明确标题并互相可达，MUST NOT 共用同一个「我的看板」标题造成歧义。

#### Scenario: 来源与采样时间可见

- **WHEN** 读面返回 `ok:true` 与 `sources`/`sampledAt`
- **THEN** 子视图显示与响应一致的来源与采样时间（空态说明同样引用该来源）

#### Scenario: 空态与错误态可区分

- **WHEN** 分别遇到零条记录与 `ok:false`
- **THEN** 前者显示「暂无已装 pack」类空态，后者显示带 `error.reason` 的错误态；两者不显示为同一个 0 计数界面

#### Scenario: 两种看板不同名且互链

- **WHEN** 访客浏览「我的功能集」与既有 `#/mine` 的图表区
- **THEN** 前者标题为「我的功能集」且区内称 pack 自带看板，后者的标题点明其来源是壹座图表；两处至少各有一条指向对方的链接
