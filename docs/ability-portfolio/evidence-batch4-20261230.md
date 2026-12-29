# Ability Portfolio Batch 4 证据（2026-12-30）：全局能力主账、唯一资产盘点与 RBAC 授权门模型

## 目标与范围

- 把 Ability 从「内嵌在某能力域的 abilities[]」迁移为**全局唯一主账** `abilityCatalog` + `domainBindings`（多对多绑定）；能力域只描述域本身，通过 binding 调用/拥有 Ability，不复制能力本体。
- 修正 `/api/ability-catalog` 的 summary 口径：`skills/toolkits/packs` 统计**唯一资产数**，引用次数单独放 `summary.refs`；新增 `GET /api/ability-inventory` 跨公开已发布 packs 统一盘点（统一走 `normalizeToolkits` / `normalizeDashboardDeclarations`，不改数据侧 pack）。
- 看板 `#/abilities/board` 新增「Global capability inventory（能力资产总账）」区，展示 Ability / skills / toolkits / packs / MCP / dashboards 的唯一资产数与覆盖缺口，并标注 RBAC 是授权门、不计入 Ability 数量。
- 纳入 dashboard / 工作台模型：看板是能力来源（计入 inventory，不计 Ability）；权限资源规划为 `dashboard:<key>`；每用户独特工作台是引用全局 Ability/看板的个人组合层。RBAC 两层门（挂载门+执行门）与角色模板模型见 `docs/capability-inventory-and-rbac-gate.md`。

## 本地验证

- `node scripts/check-domain-abilities.mjs` → `domain abilities gate: ok`（canonical catalog 57 abilities / 57 bindings，双份 domains.json 一致）。
- `node --test scripts/test-domain-abilities.mjs scripts/test-facet-solution-routes.mjs facet/dashboard-routes.test.mjs web/src/lib/domainsRender.test.ts` → 49 pass / 0 fail。
- `node --test test/domains-catalog-runtime.test.mjs` → 6 pass / 0 fail（含运行时双 ConfigMap 拆分合并用例）。
- `npm --prefix web run typecheck` → 通过；`npm --prefix web run build` → 通过。
- 本地看板预览（生产 48 个公开 pack 实测 inventory 做 mock）：`[data-testid="portfolio-inventory"]` 存在；17 张 domain card；能力资产总账显示 `57` abilities（57 domain bindings · 0 unbound）、`249` unique skills（covered 164 · uncovered 85 · 262 refs）、`18` unique toolkits（covered 16 · uncovered 2 · 21 refs）、`48` public packs、`16 / 166` MCP servers/tools、`40` dashboard declarations（across 38 packs）。
- 生产登录态与线上看板截图见「生产实证」；本地预览曾用 mock 身份绕过 SSO 登录页。

## 线上公开 packs 盘点基线（2026-12-30 抓取）

| 口径 | 数字 |
| --- | --- |
| 能力域 | 17 |
| 全局 Ability / 绑定 | 57 / 57（0 unbound） |
| 绑定 packs（去重） | 22 |
| 公开 packs | 48（with skills 43 / toolkits 9 / MCP 9 / dashboards 38） |
| 公开 packs 唯一 skills | 249（累计引用 262；covered 164 / uncovered 85） |
| 公开 packs 唯一 toolkits | 18（累计声明 21；covered 16 / uncovered 2） |
| 公开 packs MCP | 16 个服务 / 166 个唯一工具名 / 168 个 server::tool 对 |
| 公开 packs 看板声明 | 40 条 / 15 个唯一 id / 38 个 pack 含看板 |
| 独立 skills catalog | 112（与公开 packs 重名仅 8，名称并集约 353） |

## 运行时 Catalog 拆分（ConfigMap 256KiB 上限）

新增 `abilityCatalog + domainBindings` 后，单文件紧凑 JSON 从 259,245 B 增至 263,720 B，Docker 挂载的 `domains-catalog` ConfigMap 会超过 ArgoCD last-applied annotation 的 256KiB（262,144 B）上限。处理方式：

- `lib/domains-catalog.js` 支持 companion 文件：`ABILITY_CATALOG_FILE`（缺省为挂载目录下 `ability-catalog.json`），逐请求与 `domains.json` 合并后经 `/domains.json` 返回；单文件（本地 / 离线 fallback）保持兼容。
- 运行时拆成两份 ConfigMap：`domains-catalog`（保留 legacy inline `domains[].abilities` 投影，~259 KiB，让当前 pin 住的 platform 镜像继续可用）+ `ability-catalog`（canonical `abilityCatalog` + `domainBindings`，~42.7 KiB）。facet 挂载 companion 并注入 `ABILITY_CATALOG_FILE`，由其逐请求合并；platform 镜像本轮不滚，仍读 legacy 投影。后续 platform 滚新镜像后可改为纯 base + companion 双挂载，为细分领域 Ability 增长完全留出余量。

## 后续项（模型已定，运行时下一批）

1. `dashboard:*` 资源接入 `/api/dashboards` 可见性过滤与 pack dashboard 数据面执行门。
2. 个人工作台持久化（按 principal 保存 Ability/看板引用、布局）与挂载门快照联动。
3. 角色模板 viewer/reviewer/approver/admin 的可配置绑定、影子/强制档与 `#/rbac` 管理面。

## 生产实证（2026-12-30）

- 生产镜像：`facet-a8eb3d0`（公开快照 `a8eb3d0`，对应 `gitee/main 8e87e81954`）；CCR digest `sha256:80fe135686968a96f3e3db57f33f59faf6b49094db7ac717a1016e286707a95c`；回滚 `facet-ff2b2d3`。
- 部署方式：GitOps `fd-infra-deploy` 提交 `7f1aec9e`（facet 滚 tag + `domains-catalog` legacy 投影 + 新增 `ability-catalog` ConfigMap + facet 挂载/`ABILITY_CATALOG_FILE`）；`all-services-prod` 同步完成，`deploy/facet` 1/1 Running。
- `/api/health` → `{"ok":true,"service":"facet","webAsset":"assets/index-D_4G3akw.js"}`（薄 SPA 已换新资产）。
- `/domains.json` → `domains=17`、`abilityCatalog=57`、`domainBindings=57`、inline legacy abilities=57（companion 合并成功；platform 侧 `/domains.json` 仍保留 inline 57）。
- `/api/ability-catalog` → `schema_version=2`；summary：`domains=17, packs=22, packs_ready=22, abilities=57, bindings=57, skills=164, toolkits=16, unassigned_skills=0, unassigned_toolkits=1, issues=0`；`refs={packs:23, abilities:57, skills:188, toolkits:23}`。
- `/api/ability-inventory` → `schema=ability-inventory/v1`：packs `48`（with skills 43 / toolkits 9 / MCP 9 / dashboards 38）、skills `unique=249`（refs 262 / covered 164 / uncovered 85）、toolkits `unique=18`（refs 21 / covered 16 / uncovered 2）、mcp `16/166/168`、dashboards `40/15/38`、abilities `57 bound / 0 unbound / 57 bindings`。
- 线上看板 `https://facet.finddatatech.cloud/#/abilities/board`（1440px，已登录）：`[data-testid="portfolio-inventory"]` 存在、17 张 domain card；显示 Global abilities 57（57 domain bindings · 0 unbound）、Unique skills 249（Covered 164 · uncovered 85 · 262 refs）、Unique toolkits 18（Covered 16 · uncovered 2 · 21 refs）、Public packs 48、MCP 16 / 166、Dashboard declarations 40（Across 38 packs · visibility gated by RBAC）。390px 移动端无横向溢出（scrollWidth=390=clientWidth）。控制台唯一错误为既有的 wanxing 线路 CORS 跨域，无 page error。
- 线上截图：桌面 `https://aka.doubaocdn.com/s/7uYo5ntc0y`；移动端 `https://aka.doubaocdn.com/s/NwHRuDwBZL`。
- 已知遗留：`unassigned_toolkits=1`（facet 下 `catalog-ops`，既有）；`video-creation` backing 展示名简繁差异（既有）；public skills 中 85 个唯一未覆盖仍如实显示在总账，不强行折算成 Ability。
