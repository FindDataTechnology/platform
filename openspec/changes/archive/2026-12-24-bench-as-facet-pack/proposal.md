---
stories: [us-tb-bench-facet-pack]
---

## Stories

- us-tb-bench-facet-pack — 知验台成为 facet 基础 pack，可下载到本地长期使用和管理

# Proposal: bench-as-facet-pack — 知验台做成 facet 官方 pack：可下载到本地、长期使用与管理

> 用户 2026-12-19：「把之前的知验台的能力做为 facet 的一个基本能力，能够和其他 pack 一样直接下载到本地进行长期的使用和管理」。

## Why

- `packs/` 14 个官方 pack（memory / knowledge / zhiyu / audit-ledger / mcp-local / proxy-local / exec-k8s …）里**没有 `bench`**：知验台的能力只以平台内建面存在——`lib/pack-bench.js` 只定义 manifest 顶层 `bench` 契约（`mode use|fork|share`、`assets ontology|ruler|gold|eval-suite`、`source` 定版本+digest、`store.home` 枚举），`facet-bench-resources` 只是 facet 的只读客户视图（未配 `VITE_BENCH_BASE_URL` 时只说「未接入知验台」）。
- facet 插件宿主（`facet/plugin-host.js`，ADR-0007）已有 4 个真插件在 `packs/*/facet-plugin/`（mcp-local / proxy-local / exec-k8s / audit-ledger）；`facet plugin list` 当前为空——知验台不是可装卸的 facet 基本能力。插件宿主把插件包整目录拷进 `plugins/<id>/<hash>/`（`cpSync(sourceDir, …)`），因此插件入口能读回自己包里的 `manifest.json` 的 `bench` 声明。
- 蓝图 `product-blueprints/team-builder.yaml` 的 `us-tb-bench-facet-pack`（A1/A2/A3）要求：本地装 bench pack 出资产清单（ontology/ruler/gold/eval-suite，各带 version+digest）且断网可读；`store.home=customer` 无绑定 → `awaiting-store-binding` 不回落；卸载后入口消失、资产保留、重装读回同版本。

## What Changes

1. **新增 `packs/bench/` 官方 pack 声明**：`manifest.json`（id `bench`）+ `skills/bench-admin/SKILL.md`
   - `bench` 块：`mode: use`、`assets: [ontology, ruler, gold, eval-suite]`、`source: { tier: official, name, version, digest }`、`store: { home: platform }`；
   - `facetPlugin` 段：`id: bench`、`provides.routes: ["/bench/*"]`、`provides.surfaces: ["bench-assets"]`、`contributes: ["service", "skill"]`、`requires: { core: ">=0.5" }`；
   - `bench-admin` 技能：入口自检（`GET /bench/status` / `/bench/assets`）与本地长期管理用法，不编不存在的命令。
2. **`packs/bench/facet-plugin/index.mjs`：facet 本地 bench 能力面**
   - `GET /bench/status` → `{ plugin: "bench", surface: "bench-assets", state, store, assets }`，`state` 取自闭集（`bound` / `awaiting-store-binding` / `missing` …，与 `lib/pack-bench.js` 的 `BENCH_REPORT_STATES` 同词表）；`store.home=customer` 且本地无客户存储绑定时 MUST 回 `awaiting-store-binding`，MUST NOT 回落平台存储；
   - `GET /bench/assets` → 本地资产清单：四类各带 `version` + `digest`，从插件 `stateDir` 台账读，**断网可读**（不发起网络请求）；
   - 装 → 面出现；卸 → 宿主摘面（`/bench/*` 404），台账保留；重装同版本读回同一版本资产。
3. **测试（两份）**
   - `test/bench-pack-manifest.test.mjs`：`packs/bench/manifest.json` 通过 `validatePackManifest` + `validateBench`，且 `facetPlugin` 声明合法；负例：删 `bench.assets` 的 `ontology` 或 `eval-suite` → 报错并点名；`store.home` 写地址 → 地址先于枚举拒绝。
   - `test/bench-pack-plugin.test.mjs`：用 `createPluginHost` 在临时 root 真装/卸 `packs/bench`，断言 A1/A2/A3（装后 `/bench/assets` 200 且四类带 version+digest、断网可读；`customer` 无绑定 → `awaiting-store-binding`、`platform` → `bound`；卸后 404 且台账保留、重装读回同版本）。

## 判据（负例自证）

- `node --test test/bench-pack-manifest.test.mjs test/bench-pack-plugin.test.mjs` exit 0；
- `node --test scripts/test-pack-surfaces.mjs` 不回归；
- `node scripts/check-product-blueprint.mjs --strict product-blueprints/team-builder.yaml` exit 0 且 `us-tb-bench-facet-pack.links.changes` 含 `bench-as-facet-pack`；
- 负例：从 manifest 删 `ontology`（或 `eval-suite`）→ 校验红指名；`store.home: "postgres://…"` → 地址先于枚举拒绝。

## 不做

- 不搬/不改 paas 侧知验台后端与 `bench-ops` / `bench-proposal` MCP；
- 不改 `facet/web` 的「已发布本体」只读视图（`facet-bench-resources`）；
- 不做远程下载器 / HTTP 客户端（`lib/bench-store.js`、`lib/bench-ability.js` 的安装报告路径保持不动）；
- 不新建第二套 pack 台账（复用 facet 插件宿主 registry + `stateDir`）。