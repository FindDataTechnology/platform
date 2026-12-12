# pack-native-dashboard Specification

## Purpose
把「pack 原生 dashboard」升为 facet 的机制能力：pack 在 manifest 声明 `dashboard` 段并携带自有前端资产（静态文件），facet 以沙箱方式安全托管，任何宿主（壹座 / facet / standalone）经既有嵌入机制发现与打开——宿主与被托管 dashboard 之间零硬绑定。

## Requirements

### Requirement: manifest 声明 dashboard 段

pack manifest SHALL 支持与 `console` 平级的 `dashboard` 段：`{ entry: "<assetsDir 内相对路径>", assetsDir: "<包内相对目录>", title: "<人读名>", height?: <正整数像素> }`。`entry` MUST 位于 `assetsDir` 内；该段 MUST 为纯资产指针——MUST NOT 含任何 URL、命令、凭据键（沿用 console 声明的 `FORBIDDEN_DECLARATION_KEYS` 同款纪律，逐层校验）。一个 pack 可同时声明 `console.blocks`（声明式）与 `dashboard`（自带代码）；两者互不排斥，平台 MUST NOT 把其一降级为另一。

#### Scenario: 合法声明通过校验

- **WHEN** manifest 声明 `dashboard: { entry: "web/index.html", assetsDir: "web/", title: "Tide Dashboard" }` 且包内存在该文件
- **THEN** pack 校验通过；安装预览展示「本包含自定义 dashboard（标题/体积/文件数）」

#### Scenario: entry 越界即红

- **WHEN** `entry` 为 `../../etc/passwd` 或指向 assetsDir 之外
- **THEN** 校验非零退出并指名（路径穿越与越界同判）

#### Scenario: 声明含 URL/凭据即红

- **WHEN** dashboard 段出现 `url` / `apiKey` / `command` 等键
- **THEN** 校验非零退出（资产是静态文件，不是配置）

### Requirement: dashboard 资产随安装落盘且可审计

安装 pack 时，`dashboard.assetsDir` 内的全部文件 SHALL 落盘到该 pack 的安装目录（沿用 `skill.files` 同款落盘机制）；单文件与总字节 SHALL 受 `PACK_LIMITS.maxDashboardBytes` 约束；dotfile MUST NOT 落盘；每个文件 SHALL 记录内容哈希供审计。安装与更新预览 SHALL 展示 dashboard 的存在、标题与体积（人对可执行前端资产有知情权）。

#### Scenario: 超体积拒装

- **WHEN** dashboard 资产总量超过 `maxDashboardBytes`
- **THEN** 安装被拒并给出上限与实际值

#### Scenario: 预览知情

- **WHEN** 用户在宿主安装预览里查看一个带 dashboard 的 pack
- **THEN** 预览明确列出「含自定义 dashboard」及文件数与字节数

### Requirement: facet 沙箱托管

facet SHALL 提供只读托管路由 `GET /api/pack-dashboard/:packId/<相对资产路径>`：只服务该 pack 已落盘的 assetsDir 内文件；响应 SHALL 带 `Content-Security-Policy` 沙箱头（允许脚本，**禁止 same-origin**——`sandbox allow-scripts`，无 `allow-same-origin`）；MIME SHALL 走安全类型白名单（HTML/JS/CSS/图片/字体/JSON；其余附件化）；MUST NOT 注入任何凭据或身份头；路径穿越、dotfile、跨 pack 访问 SHALL 一律 404/403。托管是纯静态：MUST NOT 执行任何 pack 提供的服务端代码。

#### Scenario: 正常资产可达

- **WHEN** 请求已装 pack 的 `web/index.html`
- **THEN** 返回 HTML，响应带 sandbox CSP 头

#### Scenario: 跨包与穿越被拒

- **WHEN** 请求 `..` 路径、dotfile、或另一个 pack 的资产路径伪装
- **THEN** 403/404，且不泄漏任何文件内容

#### Scenario: 无凭据注入

- **WHEN** 检查托管响应的请求头
- **THEN** 无 Authorization/Token/身份头被注入（与 external-service 的 token 注入行为相反——dashboard 自取公开只读数据）

### Requirement: 三通道嵌入零绑定

dashboard 的消费 SHALL 支持三条通道、同一份资产：① 壹座经既有 `catalog` 的 `external-service` 声明 + `/external/:appId` iframe 嵌入；② facet 经既有 embedded app 机制嵌入；③ 浏览器直接打开 facet 托管 URL（standalone）。任一通道 MUST NOT 要求 dashboard 修改代码或重新构建；宿主发现 dashboard 的数据 SHALL 来自已安装 pack 的 manifest（本地读），而非任何宿主的硬编码清单。

#### Scenario: 壹座嵌入

- **WHEN** 壹座 catalog 声明一条指向 facet 托管地址的 external-service
- **THEN** 壹座 `/external/:appId` 以 iframe 展示该 dashboard，浏览器不见上游 URL（iframe src 即托管 URL，属公开）

#### Scenario: facet 自宿嵌入

- **WHEN** facet 打开已装 pack 的 dashboard（embedded app 机制）
- **THEN** 同一份资产渲染；与壹座所见功能一致

#### Scenario: standalone 可用

- **WHEN** 浏览器直接打开 `/api/pack-dashboard/<packId>/web/index.html`
- **THEN** dashboard 正常加载（数据经公开只读 API）

### Requirement: dashboard 的数据边界（首版只读）

pack dashboard 首版 SHALL 只消费公开只读数据面（如 `/api/tide/overview`、`/api/tide/tasks`、catalog 读端点）；MUST NOT 获得任何写端点、凭据或宿主身份。dashboard 内的操作（如取消任务）若需写，SHALL 经其所在宿主的既有写面发起（宿主对外暴露的按钮），或作为后续能力的显式扩展——首版不授予。

#### Scenario: dashboard 无写权限

- **WHEN** 检查沙箱 iframe 内可用的 API
- **THEN** 只有公开只读端点可达；写端点不在跨域许可内
