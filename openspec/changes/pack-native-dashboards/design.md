# Design

## Context

见 proposal.md — Why。四条机制事实（核实过）：

- **console 声明式面的封闭集**：`lib/console-blocks-spec.js` 的 `CONSOLE_BLOCK_SPECS` = 7 块（team/stream/kpi/decisions/spend/orchestration/wave），`CONSOLE_LIMITS.maxBlocks=8`，`FORBIDDEN_DECLARATION_KEYS` 逐层校验（无 URL/凭据）。渲染由共享 `ConsoleBody`（packages/console-blocks）画——**pack 无法提供 UI 代码**。
- **资产通道先例**：`skill.files` 已让 pack 携带任意文件（`pack-store.js` :585/:607 落盘），`parsePackage`（external-sources.js）处理多文件包，`safePackagePath` 防穿越。dashboard 资产走同款落盘与路径纪律。
- **安全先例**：`server/routes/files.js` 的 safe-type 白名单（HTML 强制 attachment 或 sandbox CSP）；`preview-sandbox.js`；`external-services.js` 的 token 注入反代（**dashboard 不用这条——它不注入凭据**）。CSP `sandbox allow-scripts`（无 allow-same-origin）是把可执行前端与宿主 origin 隔离的既有纪律（PreviewDrawer 的 iframe 同款）。
- **facet 读面**：`/api/tide/overview`（wave 聚合）、`/api/tide/tasks`（task+evidence）、catalog 读端点（pack 目录）全部存在且只读。
- **壹座嵌入**：catalog `kind:"external-service"` + `/external/:appId` 反代 iframe 机制现成（`server/routes/external-services.js`）。

## Goals / Non-Goals

**Goals:**
- `dashboard` manifest 段 + 校验（穿越/凭据/体积三门）
- 安装落盘 + 预览知情 + 哈希审计
- facet 沙箱托管（CSP sandbox、MIME 白名单、零凭据注入、跨包/穿越拒）
- 三通道嵌入零绑定（external-service / facet embedded / standalone）
- tide dashboard 作为首个实例：KPI+泳道+任务表（真分页）+ pack 发现管理面
- 退役壹座 first-party /tide 页

**Non-Goals:**
- dashboard 不获写权限（首版只读；取消等写动作走宿主面或后续扩展）
- 不执行 pack 服务端代码（纯静态）
- 不改 console 7 块语义（声明式面保留，与 dashboard 并存）
- 不做 SSR
- 不把 dashboard 做成「任意 HTML 执行器」——它只托管 pack 自己的 assetsDir，且永远在无 same-origin 的沙箱里

## Decisions

### D1 与 console 并存，不是替代

**选择**：`dashboard` 与 `console` 平级共存；一个 pack 可两者都有。console = 平台渲染的声明式块（零代码、天然安全）；dashboard = pack 自带代码（被沙箱托管）。简单看板用 console（零供应链风险），复杂看板用 dashboard（承担审计成本）。

**理由**：console 的封闭 7 块正是用户说「简陋」的根因——封闭集必然长不出复杂面。但封闭集的价值（零代码零风险）不能丢；并存让 pack 作者按复杂度选。

**备选**：扩展 console 块集（加 20 个块）——被否（封闭集越扩越难维护，且仍满足不了任意复杂面）。

### D2 托管无凭据注入，与 external-service 相反

**选择**：`/api/pack-dashboard/:packId/*` 只读静态，不注入任何 token/身份；dashboard 的数据取用公开只读端点（CORS 或同源经 iframe 的 public API）。

**理由**：external-service 的 token 注入是为「代访问第三方 SaaS」；dashboard 是本平台自己的只读数据面，不需要代访问。零凭据把供应链风险压到最小。

**备选**：复用 external-service 的 token 注入——被否（多一层凭据暴露面，且 dashboard 无此需求）。

### D3 packId 路径参数而非任意 URL

**选择**：托管路由以 `packId` 定位已装 pack，资产路径相对该 pack 的 assetsDir；不存在「代理任意 URL」形态。

**理由**：这是与 external-services.js 最本质的区别——不提供 SSRF 面。安装落盘时已做 safePackagePath 校验，托管时再做含 realpath 的双重 containment（files.js 同款）。

### D4 tide dashboard 构建产物作为 pack 资产提交

**选择**：`fleet-packs/tide/tide-coding-fleet/web/` 存放构建后的静态产物（HTML+JS+CSS），源在 `web-src/`（facet-components 构建）；提交产物（与站点的 generated/ 纪律一致——发布物随包走，不依赖构建机）。

**理由**：pack 分发是 tarball 快照语义；产物提交让「安装即用」成立，不要求安装方有构建工具链。

### D5 壹座 /tide 退役有信息不减的门

**选择**：退役前做对照验收（旧页任务/筛选/证据三项必须在新嵌入面存在），否则不删页。

**理由**：防止「新面漂亮但少了旧能力」的静默退化。

## Risks / Trade-offs

| 风险 | 缓解 |
|------|------|
| pack 携带可执行前端 = 供应链面 | CSP sandbox（无 same-origin）+ 安装预览知情 + 体积上限 + 内容哈希审计四门；资产内凭据字面量由既有 gitleaks/scrub 类扫描覆盖 |
| 沙箱 iframe 里 CORS 取数据 | dashboard 走同源相对路径（由 facet 托管时天然同源）或 facet 读端点开 CORS（已有 corsRead 先例，facet/tide-overview-routes.js :150） |
| 产物提交进 fleet-packs 仓导致仓变大 | 体积上限（maxDashboardBytes 默认 2MB）+ 压缩构建（单文件 HTML 或小 bundle） |
| 与 tide BOARD 现有本地看板（facet board #/fleets）重叠 | 不冲突：facet board 是本地操作面（派发/组织），本 dashboard 是跨宿主可嵌入的运行态与 pack 管理面；docs 写清分工 |
| 嵌入宿主的安全头覆盖 CSP | external-service 反代已有「注入 base href」先例；托管端与嵌入端各写一层 CSP，验证时看实际响应头 |

## Migration Plan

1. `lib/pack-dashboard-spec.js`（段 spec/校验）+ pack-manifest 接入 + 单测（穿越/凭据/体积三负例）。
2. pack-store 落盘 dashboard 资产（skill.files 同款）+ 安装预览知情 + 哈希。
3. facet `pack-dashboard-routes.js`（托管 + CSP + MIME + containment）+ 测试。
4. tide-coding-fleet：`web-src/`（facet-components 构成 SPA）+ 构建 + `web/` 产物 + manifest dashboard 段。
5. 三通道验证（standalone / facet embedded / 壹座 external-service catalog 条目）。
6. 壹座 /tide 退役（对照验收后）。
7. 端到端：装 tide pack → 三个宿主各打开一次 → 功能一致。
8. 归档。

## Open Questions

- dashboard 内若需写动作（如取消任务），首版走宿主面；后续「受控写通道」（dashboard 经宿主 postMessage 请求、宿主代发）是否要做——留给下一轮，本 change 不做。
- pack 更新时 dashboard 资产的增量替换与旧文件清理——按 skill.files 的更新纪律同款处理，实施时对齐。

## 实施记录（2026-12-11）

三处实施时落定的口径，写在这里以免下一个读者重推：

1. **字节通道 = `dashboard.files`**（路径→文本，键与 `entry`/`assetsDir` 同为 pack 根相对）。市场安装只交
   manifest（`skill.files` 同款先例），pack 能装上的东西必须在 manifest 里；`web/` 目录是同一份内容的
   可读/可打包副本，`build.mjs --check` 钉住不漂移。二进制资产（图片/字体）v1 不收，托管侧 MIME 白名单
   已为下一轮备好。
2. **托管路由允许匿名**：只读静态字节、零数据访问，standalone 通道必须能直开。数据面的鉴权留在
   `/api/tide/*` 自己身上——沙箱（无 same-origin）里页面拿到 401 就渲染「需要登录」的诚实态，
   绝不因为托管路由放行而把数据面开洞。
3. **`CSP: sandbox allow-scripts` 的代价是模块脚本要走 CORS**：托管响应带 `Access-Control-Allow-Origin: *`
   （公开字节，无凭据）。`/api/tide/*` 已有 `corsRead`；`/api/mypacks` 一类宿主读面未开 CORS，
   所以 pack 发现面在沙箱里按“不可达”诚实降级，而不是偷偷放宽 CSP。
