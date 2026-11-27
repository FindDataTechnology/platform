# Tasks

## 0. 先量后改（改动前必须完成）

- [x] 0.1 已产出名单：`notes/2026-11-27-zero-mcp-personas.md`（13 包 / 24 persona，逐条含 persona 原文关键句与判断）
- [x] 0.2 已逐个判断：13 个只要平台义务、9 个要 websearch/CRM/library、1 个（builder）待定、6 个 intro 类是纯文本
- [x] 0.3 第一批已落：`company-ceo` / `company-invest` / `content-editor` / `intel-chief` / `tb-triage` / `intro-*`（6 个）= 13 个 persona 声明 `resources.mcpServers: []`，五个种子均通过 `validatePackManifest`
- [~] 0.3b **需要 integration 的 9 个 persona 暂不声明**：`company-oss` / `content-planner` / `content-writer` / `service-lead` / `service-agent` / `service-qa` / `intel-tech` / `intel-market` / `ticket-resolve`。原因：kind 声明 server 但 manifest 没有对应 `mcpServers` 条目时，`effectiveMcpTools` 会返回 `{}` 而 `declaredEmpty` 为真 ⇒ 被裁到平台义务，反而丢掉它们真正要用的搜索/CRM。必须先补 manifest.mcpServers 条目（含 registryName + allowTools），再声明 resources。这是下一批。

## 1. 三值解析（pack-agent-scoping）

- [x] 1.1 三值解析落在 `dsh-profile.js` `faceForPresetFromPacks`（`matched` + `declaredEmpty`）：未匹配 ⇒ `null`，匹配且角色显式写 `resources.mcpServers: []` / `resources.mcpTools: {}` ⇒ `{}`，有声明的 server ⇒ `face`。**未改 `effectiveMcpTools` 的返回类型**——它有 4 个调用方（agent-serving / pack-pillars / pack-publish-gates），改返回类型会波及它们；把区分放在解析层更小。
- [x] 1.2 `faceForPresetFromPacks` 不再把 `{}` 归一成 `null`（`faceForPacks` 未涉及该语义，保持原样）
- [x] 1.3 `trimServersToFace` 新增 `emptyMeansObligationsOnly`：空集在该选项下裁到平台义务（fleet / fleet-architect / fd-memory），默认行为不变
- [x] 1.4 单测 4 条（空集旧语义不变 / 空集义务裁剪 / 有面裁剪 / null 不裁）+ 4 条解析三值（显式 mcpServers:[] / 显式 mcpTools:{} / 包零 MCP 未声明 / 包有 MCP 未声明）

## 2. 注入面记账（injection-surface-accounting）

- [x] 2.1 成员 patch 合成日志追加注入面（server 数 + 技能根 + 技能字节，读失败时写 `injection surface unavailable`）
- [ ] 2.2 把同一份计数挂到该角色后续回合的 detail（复用 `cron-runner.js` 已有的 `injectionSurfaceFacts` 位置）
- [ ] 2.3 单测：合成日志行格式、回合 detail 字段、以及「读不到时不写 0」

## 3. 别名去重

- [x] 3.1 `dedupeServerEntries`：按 `transport + url + Authorization` 判定同一服务，合并后点名 `dropped→kept`，已接入成员 patch 合成
- [x] 3.2 同端点不同凭据保留两份（按 Authorization 入键；条目上不带 allowTools，凭据是唯一可判别的租户维度）
- [x] 3.3 单测 3 条（同端点同凭据合并并点名 / 同端点不同凭据不合并 / 无 url 按名字去重）

## 4. 包分类：改成「验证未归类档」，不做人工归类

**原任务「给 13 个包补分类」的前提是错的。** `pack-domain-taxonomy` 规格明确要求：
无法归入任何领域的条目 SHALL 落入显式的「未归类」档，策展面 SHALL 把它作为待办高亮。
`domainsForCategory("") === []` 正是这个档。这 13 个包全部是
`fleet-packs/adopted/anthropic-skills/*` 的单技能包（1 agent / 1 skill / 0 mcp / 0 岗），
本该待归类、由运营决定归属——agent 不替运营发明分类。

- [ ] 4.1 验证：这 13 个包在市场读面里落在「未归类」档，而不是被静默混进某个领域
- [ ] 4.2 验证：策展面把它们呈现为待办（运营能看见并补齐）
- [ ] 4.3 若发现它们被静默漏出分面（而不是落进未归类档），那才是缺陷，按缺陷修

## 5. 验收（真实落点）

- [ ] 5.1 灰度一个 cell：改动前后各采一段，对比「≥12 server 的回合占比」与 context pressure 次数
- [ ] 5.2 判据：显式空声明的 persona 其 profile 只剩记忆服务；未声明 persona 的 profile 与改动前逐字节一致
- [ ] 5.3 生产日志能检索到 `N MCP server(s), M skill root(s), K skill byte(s)`，且数值与 profile 文件实际条数一致
