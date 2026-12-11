# Tasks

## 1. 插件声明校验

- [ ] 1.1 `lib/plugin-contribution-spec.js` 增 `validateFacetPlugin(entry)`：`id`（kebab）、`provides.routes/surfaces/exec`（前缀 `/<id>/`）、`contributes ⊆ ALLOWED_CONTRIBUTIONS`、`requires.core`（semver 范围） — **verify**: 三负例（无前缀 / 覆盖核心路由 `/api/*` / contributes 含 tool）各可独立红；合法声明绿
- [ ] 1.2 `lib/pack-manifest.js` 接入 `facetPlugin` 段（与 `dashboard` 段并存）；pack 校验回归（无该段的 pack 零影响） — **verify**: 既有 pack 全量校验绿

## 2. 插件宿主

- [ ] 2.1 `facet/plugin-host.js`：staging 装载（校验→落 staging→注册表原子切换→事件）、启停（挂/摘路由组，热生效）、列表（id/版本/声明/启停态）、失败回滚 — **verify**: 装载即生效（无重启）；disable 后面不可达 enable 恢复；落盘失败夹具回滚且注册表不动
- [ ] 2.2 路由注册表：核心 14 组路由先注册、插件路由后挂；插件覆盖核心前缀 → 拒绝装载；核心不静态 import 任何插件（entry 动态 import + 包内 containment） — **verify**: 装载覆盖 `/api/packs` 的插件被拒；`git grep "import.*plugins/" facet/index.js` 零命中
- [ ] 2.3 审计：add/remove/enable/disable 事件（time/operator/pluginId/声明哈希）落既有台账模式；审计读面 — **verify**: 一次 add + 一次 disable → 两条事件、字段齐

## 3. 核心启动序列与 CLI

- [ ] 3.1 `facet/index.js` 启动序列改造：核心路由顺序不变（回归哨兵全绿），插件路由在核心之后挂载 — **verify**: 既有全部路由测试绿（零行为漂移）
- [ ] 3.2 `facet/cli/facet.js`：`plugin add|remove|list|enable|disable`（人读 + `--json`） — **verify**: 四命令对真实本地 facet 可用
- [ ] 3.3 功能级宿主分支禁令自检：`git grep -nE 'hosted|isCloud|PAAS_MODE' -- facet/ lib/plugin-contribution-spec.js` 零命中（配置级鉴权分支白名单除外并注明） — **verify**: 命令零命中或全部在白名单行内注明（蓝图 ac-oct-2 判据）

## 4. 执行适配器插件化

- [ ] 4.1 `exec-local` 适配器插件：注册到 facet-kernel harness registry（`ADAPTER_CAPABILITIES`），承载 spawn 执行 — **verify**: 本地装该插件后执行链路可用
- [ ] 4.2 `exec-k8s` 适配器插件（可选落盘，部署侧验证）：同接口，承载 Job/CronJob 调度 — **verify**: 接口契约测试（假 k8s 客户端）；真集群轮留环境门

## 5. 首个实例与验收

- [ ] 5.1 tide-coding-fleet pack 双段声明（`dashboard` 资产段 + `facetPlugin` 登记段）；安装后 `plugin list` 含 `tide-dashboard`；三通道（standalone/facet embedded/壹座 external-service）行为不变 — **verify**: 三通道各打开一次
- [ ] 5.2 蓝图判据对齐自检：对照 `product-blueprints/facet-core.yaml` 的 ac-oct-1/ac-oct-2/ac-pad-1/ac-pad-2 逐条跑 — **verify**: 四条判据各给出 pass 证据（或 BLOCKED 并注明缺什么）
- [ ] 5.3 `openspec validate facet-plugin-host --strict` + 归档 — **verify**: 退出码 0

## Workflow follow-up

- ac-pad 判据依赖 audit 类插件实例（可作为 5.x 的演示夹具——用一个最小 audit 插件验证「装即多面、卸即 404、核心 git status 空」）。
- `decouple-local-from-registry` 可与本 change 并行；本地目录源落地后可迁为 `mcp-local` 插件（留 follow-up）。
