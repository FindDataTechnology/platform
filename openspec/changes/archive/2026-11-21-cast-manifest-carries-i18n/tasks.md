# Tasks — cast-manifest-carries-i18n

## 1. 修生产者的断链

- [x] 1.1 `server/blueprint-validate.js` 的 `assembleManifest` 增加透传：
      `content.i18n` 为非数组对象时 `manifest.i18n = content.i18n`；否则不加键。
      验证：单测——含合法 i18n 的 content 产出 manifest 带同一对象；无 i18n / 非对象 的 content
      产出的 manifest 无 `i18n` 键（逐字节等于旧产物）。

- [x] 1.2 `buildCastManifest` 自动受益（它调 `assembleManifest`），确认无额外改动需要。
      验证：单测——`buildCastManifest({content:{...带 i18n...}})` 的 `manifest.i18n` 在位。

## 2. 门处闭环

- [x] 2.1 回归证明：透传前官方 en 门拒绝、透传后放行。
      验证：单测构造 orgSurface 三字段（name/description/agents[x].name）的 content，
      ① 不带 i18n → `officialEnGateBody(assembleManifest(c))` 非 null（拒）；
      ② 带正确 en 覆盖的 i18n → `officialEnGateBody(...)` 为 null（放行）。

- [x] 2.2 反向证明门仍生效（不是被放松）：带**不完整** en 覆盖（缺 agents 项）的 i18n，
      门仍返回非 null 且 `missing` 点名那条路径。
      验证：单测——`coverage.missing` 含 `agents['x'].name`。
      **CI 实跑（run 44862063572，公开仓 ci-i18n 分支）**：`scripts/test-cast-manifest-i18n.mjs`
      7 条全 `✔`（透传/不加键/守卫/buildCast/门闭环/门未放松）。该 change 零新增红。

## 3. 真机复核

- [x] 3.1 上产后，用官方账号在创作台铸造一份带 JSON 轨 en 覆盖的团队蓝图，确认不再 422
      `official_en_coverage_incomplete`，且产物 manifest 带 i18n 块。
      验证：真机铸造返回 packId/version；从产物 manifest 读回 `i18n.en`。
      **真机通过（2026-11-21，生产镜像 sha-a9355cf，facet.finddatatech.cloud，登录 aloadtree 官方号）**：
      对蓝图 `bp_1794921060473_51e7ba`（status=approved，content.i18n.en 三字段齐）调 `POST /cast`
      → **200**（此前恒 422 `official_en_coverage_incomplete`）；castPackId=`Gc5grJnYAc_HRWAh5ts4Bw`、
      version=1、blueprint.status=`cast`。从产物 `GET /api/packs/:id/versions/1` 读回
      **manifest.i18n = {en:{name:"5.3 Walkthrough Team",description,agents:{brief-agent:{name}}}}**，
      `_casting` 追溯段在位。验证后已 unpublish 测试包，不在市场留垃圾。
      → 断链闭合：官方作者经创作台铸团队模板不再被 en 门拦。

## 4. 文档

- [x] 4.1 在 `fleet-blueprint-studio` 主 spec 的铸造 requirement 增一句：铸造产物 SHALL 保留蓝图
      的 i18n 块（归档时经 delta 合入）。
      **由 `openspec archive` 合入**：delta 的 MODIFIED Requirement 含该条，归档即写入主 spec。
