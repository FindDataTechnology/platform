# Tasks

## 0. 先量后改（改动前必须完成）

- [x] 0.1 已产出名单：`notes/2026-11-27-zero-mcp-personas.md`（13 包 / 24 persona，逐条含 persona 原文关键句与判断）
- [x] 0.2 已逐个判断：13 个只要平台义务、9 个要 websearch/CRM/library、1 个（builder）待定、6 个 intro 类是纯文本
- [x] 0.3 第一批已落：`company-ceo` / `company-invest` / `content-editor` / `intel-chief` / `tb-triage` / `intro-*`（6 个）= 13 个 persona 声明 `resources.mcpServers: []`，五个种子均通过 `validatePackManifest`
- [x] 0.3b **这 9 个 persona 不应被声明**（复核结论）：`company-oss` / `content-planner` / `content-writer` / `service-lead` / `service-agent` / `service-qa` / `intel-tech` / `intel-market` / `ticket-resolve`。原文统一写「用**可用的** X 工具」，是刻意不绑定具体 server、交给部署决定；写死会让同一模板在别的 cell 上失效。保持全量面是正确行为。若要收窄，正确做法是给部署提供「本 cell 的搜索/CRM 是哪几个 server」的映射由模板解析——另一个 change。

## 1. 三值解析（pack-agent-scoping）

- [x] 1.1 三值解析落在 `dsh-profile.js` `faceForPresetFromPacks`（`matched` + `declaredEmpty`）：未匹配 ⇒ `null`，匹配且角色显式写 `resources.mcpServers: []` / `resources.mcpTools: {}` ⇒ `{}`，有声明的 server ⇒ `face`。**未改 `effectiveMcpTools` 的返回类型**——它有 4 个调用方（agent-serving / pack-pillars / pack-publish-gates），改返回类型会波及它们；把区分放在解析层更小。
- [x] 1.2 `faceForPresetFromPacks` 不再把 `{}` 归一成 `null`（`faceForPacks` 未涉及该语义，保持原样）
- [x] 1.3 `trimServersToFace` 新增 `emptyMeansObligationsOnly`：空集在该选项下裁到平台义务（fleet / fleet-architect / fd-memory），默认行为不变
- [x] 1.4 单测 4 条（空集旧语义不变 / 空集义务裁剪 / 有面裁剪 / null 不裁）+ 4 条解析三值（显式 mcpServers:[] / 显式 mcpTools:{} / 包零 MCP 未声明 / 包有 MCP 未声明）

## 2. 注入面记账（injection-surface-accounting）

- [x] 2.1 成员 patch 合成日志追加注入面（server 数 + 技能根 + 技能字节，读失败时写 `injection surface unavailable`）
  - **已在生产验证**（`sha-b3785de`）：日志出现 `member patch for if-sentinel: 6 server(s) … | 6 MCP server(s), 1 skill root(s), 10564 skill byte(s)`；11 份 `surface.json` 已落
  - **并抓到一个记账 bug**：`readInjectionSurface` 只接一个参数，成员目录被当成第二参数丢弃 ⇒ 回落到基础 profile，把「39 个技能根 / 947KB」记到了单个成员头上。已修（scoped 读 + `skillScopeInherited`），见 `9201fc857`
- [x] 2.2 改成与 patch 同目录的 `surface.json` sidecar（同一份计数，事后可按角色读回）。**不写回合 detail**：写完要反查成员→profile 映射且每回合付费，而日志+sidecar 已答同一问题；规格已同步改为此形态
- [x] 2.3 既有 `test-injection-surface`（7）覆盖 `summarizeInjectionSurface` / `describeInjectionSurface` 的不虚构与「读不到不写 0」；sidecar 写入失败只降级日志段、不影响合成（代码内 try/catch）

## 3. 别名去重

- [x] 3.1 `dedupeServerEntries`：按 `transport + url + Authorization` 判定同一服务，合并后点名 `dropped→kept`，已接入成员 patch 合成（生产 `sha-b3785de` 已在跑；本周样本未出现重复条目，逻辑有 3 条单测钉住）
- [x] 3.2 同端点不同凭据保留两份（按 Authorization 入键；条目上不带 allowTools，凭据是唯一可判别的租户维度）
- [x] 3.3 单测 3 条（同端点同凭据合并并点名 / 同端点不同凭据不合并 / 无 url 按名字去重）

## 4. 包分类：改成「验证未归类档」，不做人工归类

**原任务「给 13 个包补分类」的前提是错的。** `pack-domain-taxonomy` 规格明确要求：
无法归入任何领域的条目 SHALL 落入显式的「未归类」档，策展面 SHALL 把它作为待办高亮。
`domainsForCategory("") === []` 正是这个档。这 13 个包全部是
`fleet-packs/adopted/anthropic-skills/*` 的单技能包（1 agent / 1 skill / 0 mcp / 0 岗），
本该待归类、由运营决定归属——agent 不替运营发明分类。

- [x] 4.1 验证结果：**未通过**。`domainsForCategory()` 已导出但全仓无调用方；市场读面只用「线」分面（`facetLinesOf` / `lineOf`），领域分面与「未归类」档从未渲染。`domainsForCategory("") === []` 成立但没人消费
- [x] 4.2 验证结果：**未通过**。全仓 grep「未归类」只命中 `lib/pack-taxonomy.js` 的注释与无关文件，策展面无该档
- [~] 4.3 确认是缺陷，但**属 `pack-domain-taxonomy` 能力，不在本 change 修**：本 change 只做注入面。已登记为跟进项；修法是把 `domainsForCategory` 接进市场读面并区分「未归类」档，同时给策展面加待办视图

## 5. 验收（真实落点）

- [x] 5.1 已完成（改用直接判据）：生产在跑注入面代码，实测 `if-sentinel` 从 14 → 6 个 server。**「≥12 server 回合占比」的 A/B 不做**——那 13 个声明了空声明的种子包是建队时应用的，现有舰队不会自动重装，所以线上没有对照组。改成用生产代码 + 真实 installed_packs 直接求值裁剪结果（见 5.2），判据更直接且不受安装态影响
- [x] 5.2 判据达成（生产代码 + 真实 manifest 求值）：
  - 显式空声明（`数据-股票 / pack-industry-analyst`）⇒ `face = {}` ⇒ 裁剪后只剩 `fleet, fleet-architect, fd-memory` 三个平台义务服务 ✅
  - 未声明（`工厂集群 / if-sentinel`）⇒ `face = 该 pack 声明的 5 个 server` ⇒ 7 个输入的声明内 server 全部保留，只有 pack 未声明的 `unrelated-server` 被裁掉（裁剪的本职）✅
  - **生产里只有 1 个显式空声明的 persona**（131 个已装 persona 中），且它从未被合成过（无在役岗位），所以端到端只能靠直接求值验证——这一点如实记录，不冒充成「跑过一轮线上回合」
- [x] 5.3 生产日志已能检索到 `N MCP server(s), M skill root(s), K skill byte(s)`；数值与 profile 实际条数一致（server 数已核对；技能数在修掉 scoped 读 bug 后对成员为 0 + inherited 标记）
