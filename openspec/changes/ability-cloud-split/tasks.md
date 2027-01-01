# Tasks

> 状态口径：`[x]` = 已实现且有可执行证据（单测或真数据实测）；`[ ]` = 未做。
> 证据入口：`node --test abilities/browser-control.test.mjs`；`node scripts/check-product-blueprint.mjs --strict`；`openspec validate --strict ability-cloud-split`。

## 1. browser-control 成为 ability/1 能力

- [x] 1.1 `abilities/browser-control/ability.json`：ability/1 清单，contract 三 op（`judge` / `lease` / `context`）+ providers（`steel` / `cdp`）+ boundary（provider 能力不匹配如实失败、`unknown` 不改写成 `pass`、不换 provider 假成功）。
- [x] 1.2 `abilities/browser-control.test.mjs`：清单过 `validateAbilityManifest` + `validateAbilityComposition`（`declared_surfaces=["contract"]`）；`contract.ops` 恰三件；`providers` 与 `facet/browser-domain/providers/` 实际文件（`cdp.js`、`steel.js`）逐一对应；声明的 op 与 `facet/browser-domain/broker.js` 既有 `/api/browser/*` 路由对得上。
- [ ] 1.3 线上注册表发布 `browser-control@1.0.0`（`facet ability publish --channel stable`）并复核 `GET /api/abilities/browser-control` 可解析。**本轮未做：需要线上注册表写权限与发布窗口，只落仓内清单，不宣称线上已可解析。**
- [ ] 1.4 `playwright`（bundled MCP 形态）作为第三个 provider 接入清单与 `/api/browser` 路由（当前在 platform 镜像里，随第 2 节拆薄迁出）。

## 2. platform 镜像拆薄（P0）

- [ ] 2.1 从 platform 镜像 Dockerfile 去掉 `/opt/harness-acp`、`/opt/dsh`、`/opt/harness-acp-opencode`、`/opt/browser-mcp`、`playwright install-deps chromium`；CI 构建出拆薄镜像（本机无 docker，需 CI 构建实测）。
- [ ] 2.2 `docker/image-budgets.json` 的 `platform-api` 350MB 预算从 `enforced:false` 收为 `true`；CI 跑 `scripts/image-size-budget.mjs` 有红绿判据（拆薄前如实红：压缩 1196.2MB）。
- [ ] 2.3 fd-prod 把 `platform` deployment 镜像换为拆薄 tag 并实测（拉取耗时、启动、浏览器/会话相关 e2e）。
- [ ] 2.4 `facet` 镜像继续瘦身：`node_modules` 284.1MB 是主因，另案；不进本 change 判据。

## 3. harness 声明式制品与按会话拉起

- [ ] 3.1 `harness/1` 制品字段（`id` / `protocol` / `imageDigest` / `toolSurface` / `resourceProfile`）落进 `lib/harness-catalog.json`（或新 schema 文件）与校验器；缺字段即拒绝。
- [ ] 3.2 调度层（`agent-runner/session-plane/*`）按会话以 ACP 拉起 harness 实例、release 即销毁；warm 池按 harness 分池但可缩到 0。
- [ ] 3.3 `agent-runner/session-workspace.js` 头注释的「harness 是常驻槽位」措辞与 `docs/agent-execution-plane-v2-benchmark.md` 对齐（本 change 只改蓝图措辞）。

## 4. 蓝图与规格登记

- [x] 4.1 `ability-layer.yaml` +2 故事（`us-ability-browser-control` / `us-ability-platform-image-split`），version 20→21。
- [x] 4.2 `wanxing-runtime.yaml` +1 故事（`us-wxr-harness-ephemeral-artifact`）、`us-wxr-exec-plane-decouple` 标题/描述去掉「常驻槽位」，version 16→17。
- [x] 4.3 openspec change `ability-cloud-split`（proposal / design / specs / tasks / acceptance）+ 门禁实跑（`check-product-blueprint --strict`、`check-story-acceptance-decl`、`openspec validate --strict`、`validate-abilities`）。
