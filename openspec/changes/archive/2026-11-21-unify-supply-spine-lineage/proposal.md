# Proposal

## Why

供给域的四张脸（门厅 / 橱窗 / 素材目录 / 机器面）由**三台机器、两条导出链**拼出来，而它们读的是同一个库存。今天的实测：

- 库存真源只有一个——facet 进程的 `packs.db`（pack 141 / skill 108 / mcp 28 / facade 27 /
  official-data 483）。广场的 1067 张素材页与四个根机器面，是 `plaza-export.mjs` 现拉 facet 的
  `/api/*-catalog` 导出来的**静态副本**。
- 副本的刷新链住在第三台机器上：cheap1 主机 cron `17 4 * * *` → 一次性容器跑导出 → 落到另一台
  主机的 Caddy 静态目录。`fix-supply-machine-faces` 之前它漂了 13 天没有任何告警，`optimize-yizuo-packs`
  之前又因为执行位丢失漂了 7 天——**这条链的失败形态是静默**。
- registry 的脊柱适配器（`registry/repositories/spine/`，31 server + 238 skill 的只读副本，分钟级
  同步）已在生产运行。生产镜像 `sha-5a668e2` 出自**公开出片仓** `FindDataTechnology/fd-mcp-registry`
  的 `main`（GHA 2026-11-20T15:27Z 由该提交成功构建），该树内脊柱模块十个文件齐全，
  `1a78ace` 是它的祖先——**代码面是可重建的**。真正裂开的是**记录**：维护台账 §17.1 仍写
  「生产 registry = `sha-1a78ace`」，而部署清单已指向 `sha-5a668e2`；且本地工作副本
  `~/code/mcp-gateway-registry` 是另一个仓（上游 fork），按它判断谱系会得出「生产镜像解析不到提交」
  的错误结论。**「文档说已统一」与「代码已统一」这次都对，错的是「记录说生产跑的是哪个提交」。**
- registry 同时还挂着**产品面**：匿名根落地页、控制台三页目录浏览（server/agent/skill）、品牌串
  `壹座·智能体素材广场`。它现在把同一份库存渲染了第二遍，形状与谦面还不一样。
- 脊柱的完整状态**没有全覆盖备份**：`facet-packs-backup` 只拷 `packs.db` + 两个边车，
  `bindings.json` 与门厅落地目录都不在任何备份里。

## What Changes

- **门厅与机器面改由 facet 进程自己产出**：facet 从 `FACET_SITE_ROOT` 直供门厅静态物与四个根机器面；
  导出链从「第三台机器的 cron + 一次性容器」改为进程内（发布事件触发 + 有界周期），`plaza-export.mjs`
  的准入判据与对账门一字不改。导出失败仍是「上份快照继续服务 + 如实标 stale」，不是空白页。
- **机器面归属闸反转**：`machine-paths.js` 今天硬 404 这四条路径（因为「机器面归广场域」）。改后本域
  必须回答它们，且**答不上来要 503 不许回落 SPA**——软 200 的 index.html 对爬虫与真机器面完全不可区分，
  这个错比 404 更难发现。
- **脊柱适配器并入出片分支并钉住可重建性**：分支合入出片线，生产镜像 tag 必须能解析到一个存在于
  分叉仓的提交；registry 侧加一条「副本陈旧度可见」的诚实降级（拉不到就继续服务旧副本并标注）。
- **registry 退出产品面**：匿名根落地页与产品品牌串退役；控制台的目录浏览页标为弃用并指向谦面；
  操作员面（令牌、用户组、审计、virtual server、健康探测）原样保留。执行面职责不变。
- **facade 吸收 AgentCard 语义**：registry 里「注册了但可能没部署」的 agent 不升成第七个物种，而是并进
  `facade`，用 `runnable`（`installable` / `reachable`）与 `deployment`（状态 + 出处）两个字段区分。
  物种枚举仍是 v2 六项，不扩枚举。
- **脊柱状态全覆盖备份**：`bindings.json`、门厅落地目录、registry 副本的可重建输入纳入备份与恢复演练；
  恢复演练要真跑一次（不是「有作业」就算备上了）。

## Capabilities

### New Capabilities

（无）

### Modified Capabilities

- `agent-materials-plaza`: 机器面与门厅由 facet 进程直供（原为独立主机静态站）；机器面归属闸从
  「不拥有则 404」改为「拥有者必须回答、答不上 503」；导出执行者从主机 cron 改为进程内发布事件 +
  有界周期；三域一库存的门表在 C2 收口，本变更只动「谁产出、谁回答」。
- `supply-catalog`: facade 物种吸收 registry 的 AgentCard（`runnable` + `deployment` 两字段），
  物种枚举保持六项不扩；目录读路径不再存在「registry 控制台自成一套目录」的第二个呈现。
- `supply-store`: 脊柱完整状态（含 `bindings.json` 与投影重建输入）纳入备份覆盖面与恢复演练；
  registry 副本的陈旧度对消费面可见（诚实降级，不静默）。
- `registry-lineage`: 生产在跑的镜像必须可重建——每个钉版 tag 解析到的提交存在于分叉仓，脊柱适配器
  能力随出片线走；本变更把「已在运行的能力」钉进谱系契约。
- `registry-product-home`: registry 不再是产品面——匿名根落地页与产品品牌串退役，控制台目录浏览页
  弃用并让位谦面，操作员面保留。

## Impact

- **代码**：`facet/index.js`（静态直供 + 机器面 + 导出调度）、`facet/machine-paths.js`（闸反转）、
  `scripts/plaza-export.mjs`（不改判据，改调用方式）、`facet/supply-catalog.js`（facade 两字段）、
  `gateway/supply-store.js`（备份覆盖面所需的投影输入口径）。
- **分叉仓**：`~/code/mcp-gateway-registry` 分支 `fd-supply-spine-adapter` 合入出片线，重出镜像并
  记录 tag↔commit。
- **部署**：`fd-infra-deploy/all-services/prod/facet.yaml`（`FACET_SITE_ROOT` + 导出开关）、
  `fd-infra-deploy/mcp-registry/prod/landing-config.yaml`（落地页退役）、
  `facet-packs-backup.yaml`（补 `bindings.json` 与落地目录）。
- **运维**：cheap1 的 `plaza-refresh.sh` cron 下线（保留脚本与回滚说明）；`check_plaza_export_copy.py`
  的「副本闸」目标从主机文件改为 facet 落地目录。
- **不受影响**：域名（C2 负责）、`#/packs/<id>` 公开深链、壹座本体、萬星服务面、柏讯对 registry 的
  HTTP 契约。
- **风险**：C1 第一步是最高危动作——生产在跑一段没有分支归属的代码，出片前必须能重建出等价镜像。
