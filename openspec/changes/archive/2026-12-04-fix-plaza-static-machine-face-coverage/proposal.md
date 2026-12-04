# Proposal

## Why

静态机器面三处正确性缺口（`serve-marketplace-json-as-static-machine-face` 落地后暴露）：

1. **静态 marketplace 的 `source` 用 loopback base。** `scripts/plaza-export.mjs` 的 `marketplaceToStatic(mp, base)` 用 **catalog base**（生产是 `FACET_SELF_BASE_URL=http://127.0.0.1:3200`）把 `./packs/<id>/v<ver>` 绝对化，而非 `siteBase`。真机旁证：线上 `/generated/snapshot.json` 的 `"source": "http://127.0.0.1:3200"`。一旦该静态面部署，所有客户端的 plugin 拉取落到 loopback，市场安装全线失败；而「对 source 做 URL 解析」的验收在部署者机器上打 127.0.0.1 可能「本机可达」误绿。
2. **素材机器页/`infrastructure.md` 不在机器面守卫里。** `facet/machine-paths.js` 的 `MACHINE_SURFACE_PATHS` 只有 5 条根路径；`/generated/materials/*.md`、`/generated/infrastructure.md`、`/generated/counts.json` 落在 SPA catch-all。真机：存在的素材页 `200 text/markdown`，**不存在的素材页 `200 text/html 2034B`（SPA 壳）**——正是守卫要消灭的「软 200 冒充机器面」，只是漏了最大的一类（1031 个素材页）。规格 `agent-materials-plaza` 也要求这些是机器面且不得用 HTML 软 200。
3. **单点取数失败静默丢面、G1 不报。** mp 取数失败时 `marketplaceCount=null` → G1 packs 对账被整体跳过（`plaza-export.mjs:1029`），`marketplace.json` 不写（`:1203`），调度器又整目录原子换掉旧代 → 该面消失，其余 4 面照常刷新，无 gate 报警。

## What Changes

- **source 用公开基址**：`marketplaceToStatic`/`writeArtifacts` 的绝对化用 `siteBase`（公开面）或显式 `PLAZA_SITE_BASE`，不用 catalog loopback `base`；验收改为「source 是公开域且非 127.0.0.1/localhost」。
- **守卫覆盖素材面**：`machineSurfaceFile` 扩展到 `/generated/materials/<...>.md` 与 `/generated/infrastructure.md`；缺失返回 404（不存在素材 slug 直接 404），禁止落 catch-all 软 200。
- **mp 失败诚实**：mp 取数失败时要么非零退出/保留旧代，要么带 `stale` 标记并结转旧 `marketplace.json`；G1 在 mp 失败时也报警而非跳过。

## Capabilities

### New Capabilities

无。

### Modified Capabilities

无。修复静态机器面正确性，`.openspec.yaml` 设 `skip_specs: true`。其中 source 基址是对在途 `serve-marketplace-json-as-static-machine-face` task 2.2 的收紧（应并入其实现）。

## Impact

- `scripts/plaza-export.mjs`、`facet/machine-paths.js`、`facet/index.js`、`facet/plaza-export-schedule.js`。
- 影响人群：所有客户端（plugin source）、外部缓存/书签（素材页 404 诚实）、运营（G1 报警）。

**Non-goals**：不改机器面内容/物种；不改公开域选择（沿用 `siteBase`/`PLAZA_SITE_BASE`）。
