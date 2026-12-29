# Ability Portfolio Batch 2 证据（2026-12-30）

## 范围与结果

- 目标：把 7 个 capability-only 领域的 blueprint solution capabilities 转换为可绑定、可发布的 versioned abilities。
- 结果：7 个领域各建并发布 1 个公开工作台 pack，共 **12 条** ability（全部 `@1.0.0`）；线上 `/api/abilities` 总数 37 → **49**，覆盖领域 10 → **17**。
- 审计（`node scripts/ability-portfolio-audit.mjs --online https://facet.finddatatech.cloud`）：**17 domains · 17 live · 0 capability-only · 0 blank**；abilities declared=49 / online=49；solution capabilities 71（59 declared / 12 planned）。
- 未转换的 planned 能力仍留作蓝图路线：`entity-graph-build`、`unified-domain-console`（data-ontology）、`domain-unit-drilldown`（bench）、`overseas-signal-fetch`、`signal-lead-campaign-loop`（marketing）——各 skill 明确标注未实现/未验证，不冒充已交付。

## 新发布 pack 与 ability 对照

| 领域 | pack（公开） | packId | ability | 覆盖的已声明 solution capabilities | digest | apply | resolve |
| --- | --- | --- | --- | --- | --- | --- | --- |
| data-ontology | 数据本体工作台 | `8b7pwPfqEjyXk4VkzZAvfQ` | `ontology-entity-query@1.0.0` | ontology-declaration, unit-quality-gate | `9aa15057bf1e35841fc2921ef19b539a1598252e67818fd9e10a738612f0b849` | 201 | 200 |
| data-ontology | 数据本体工作台 | `8b7pwPfqEjyXk4VkzZAvfQ` | `legal-kg-citation-trace@1.0.0` | legal-kg-citation | `da54be7c606b0f5820cd00fe6a31eb51c2faf105ac3774394c4389c57a514a78` | 201 | 200 |
| serious-social | 智语 · 同场分身工作台 | `UMS1dhAD6eeFe4HEkZf9kQ` | `zhiyu-coattend-room@1.0.0` | co-attend-voice-room, presence-read | `c66657168ffc53ba8740c920bf0397686a201e0db12a3c22cc4326d2103d9fd5` | 201 | 200 |
| serious-social | 智语 · 同场分身工作台 | `UMS1dhAD6eeFe4HEkZf9kQ` | `zhiyu-bridge-guest@1.0.0` | im-bridge-dedup, guest-lane | `9a8b6feff5393800fa45225735b59247fadfff7542cfcf9dfaa08d0db5e1a8bd` | 201 | 200 |
| bench | 知验台评测工作台 | `ffhc7HMhtG7sDBXJvg5elQ` | `bench-eval-query@1.0.0` | eval-batch-query, eval-mcp-access | `6564b1a11591cf957e51acda955d9d78414f5a2324ea25afeccb0aa8a35a231d` | 201 | 200 |
| marketing | 营销信号与落地页工作台 | `eAsx-RYwIdUGWG2Pufz0dA` | `marketing-landing-catalog@1.0.0` | public-landing, entity-catalog-query | `fa56cadc91fa6f5539bc14353ea445f333893b4d869ee71be8d544c17b66da1a` | 201 | 200 |
| marketing | 营销信号与落地页工作台 | `eAsx-RYwIdUGWG2Pufz0dA` | `marketing-signal-watch@1.0.0` | signals-recent-provenance | `893a713a39c2374b01b8dc36dca11a40fb0d55b15e8a323c49510c556d5761ea` | 201 | 200 |
| wanxing | 万星 · 云端运行工作台 | `z63scmeO7gW0JqkCDaxh8A` | `wanxing-declare-run@1.0.0` | declare-to-run, multi-form-delivery | `46e379b38ba97d79c0da4f194b065e8cb495dfb00ae6a83eecd247f1d7045ee6` | 201 | 200 |
| wanxing | 万星 · 云端运行工作台 | `z63scmeO7gW0JqkCDaxh8A` | `wanxing-control-plane@1.0.0` | unified-control-plane, infrastructure-adoption | `21113a9dd1f8ab1b6c1ba01d657bc47c4d10b853d674c34a16abf74f3abf1d68` | 201 | 200 |
| yizuo-platform | 壹座 · 建队与验收工作台 | `L7xkQ1zHY5XnMHdtw9Dcgg` | `base-workspace-assembly@1.0.0` | role-workspace-assembly, team-template-instantiation, work-surface-audit | `f517da4633ccf867555a03c0b1c3dd01a46638a21a92ea664425ed6f43fe9650` | 201 | 200 |
| yizuo-platform | 壹座 · 建队与验收工作台 | `L7xkQ1zHY5XnMHdtw9Dcgg` | `base-story-acceptance@1.0.0` | story-acceptance-aggregation, story-change-trace, blueprint-co-creation | `ad57a452bb52b90e7abbbb7e2fbf11e2104f0607f596ba9f3c8630a8efabc2e3` | 201 | 200 |
| ecommerce | 电商店面工作台 | `hvOuQgfSFZzJWYeUHkOxPQ` | `ecommerce-storefront-catalog@1.0.0` | public-catalog, tenant-path-isolation, commerce-source-sync | `8af5b4317a1b5b6a231b3da696f8595a2febfd8511a9141e8b11c379027db9ba` | 201 | 200 |

## 发布链路实证

- Pack 发布：`POST https://facet.finddatatech.cloud/api/packs`（`x-facet-token` + `x-facet-user`，creators/owner 身份），7 个 pack 均 `POST /api/packs/validate` 通过后创建 v1，返回 `id`。
- Ability 发布：`node scripts/ability-domain-import.mjs --base-url https://facet.finddatatech.cloud --apply`，本地 `packs/facet-*/skills` 解析 skill 内容，dry-run `ready 12 / blocked 0 / missingSkills 0`；apply 12 条全部 HTTP 201。
- 解析验收：RBAC viewer agent（`finddata` team）bearer 调 `POST /api/abilities/resolve`，12 条全部 HTTP 200 且 `ok:true`。
- 快照：`node scripts/ability-portfolio-audit.mjs --write` 后 `web/public/ability-portfolio.json` 与 `facet/web/public/ability-portfolio.json` 同步为 49 declared；`domains.json` 两处同步更新 `abilities` 与 `backing.packBindings`。
- 本地门禁：`node scripts/check-domain-abilities.mjs` 通过（17 个领域均报告 packs/abilities；无 legacyPackBindings）。
- 看板口径修正：0-Ability 领域不再显示为 `0/0`，改为「未构造 · 蓝图 N 项待落地」；`wanxing`/`yizuo-platform` 的 `backing.packs` 计数修正为 `pack/1`。
- 生产发布实证（2026-12-30）：paas `gitee/main` `7430569a98` → 公开快照 `6daf338`；GitHub Actions `facet-image` run `52615253534` success；cheap9 relay `OK finddata/zhiyantai-facet:facet-6daf338 (106s)`，CCR digest `sha256:3848bf2483fbd9db46e91a3edc75459f513305950f65fd302a8c5cf1103705d8`；`fd-infra-deploy` `921be706` 滚 tag + 同步 `domains-catalog` ConfigMap；ArgoCD `all-services-prod` 已 sync 到 `921be706`，`deploy/facet` 1/1 Ready，运行镜像 `ccr.ccs.tencentyun.com/finddata/zhiyantai-facet:facet-6daf338`。
- 线上复核：`/api/health` ok（webAsset `assets/index-E7EZ6qZx.js`）；`/domains.json` 49 条 ability；`/api/abilities?limit=300` 49 条；`/api/ability-catalog` summary `domains=17 packs=23 abilities=49 skills=162 issues=0`；7 个原 capability-only 领域的 `/api/solutions/<id>/abilities` 均 `ok=true` 且 packs/abilities 与声明一致；线上 `#/abilities/board` 实测显示 `17 / 17`、`49 / 49`、`0 domains pending`，无 console/page error，移动端 390px 无横向溢出。
- 遗留（非本批引入）：`node scripts/check-domain-abilities.mjs --live` 仍报 1 条 `video-creation` backing 展示名简繁不一致（`万星 · 视频创作与发布工作台` vs 公开 pack `萬星 · 视频创作与发布工作台`，packId `Zlq2Nry7UxydjLuML14SYQ` 指向同一 pack，不影响 ability 解析与看板），后续顺手修正。

## 边界与后续

- 12 条 ability 的 skill 均为「按现有 MCP/控制台口径的只读查询或操作手册」，并明确写出无工具/无凭据时的 blocked/unverified 语义；尚未逐条做端到端工具调用回执的能力（尤其是万星 control plane、壹座 workspace/story、智语房间/访客、知验台 pipeline 实调）应在后续用真实调用补 test-evidence，不把本次「发布+resolve 200」当作端到端业务验收。
- 原 7 个 capability-only 领域的 25 条 declared capability 已全部映射到上述 12 条 ability；5 条 planned capability 保持 planned 并在对应 skill 中明示未实现。
