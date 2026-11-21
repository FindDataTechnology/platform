# Proposal

## Why

谦面的主流程断成两截：**在谦面造，跳去壹座管，管的界面回不去造。**

实测（2026-11-20）：
- `facet/web/src/StudioView.tsx` 的 `deployTeam()` 用 `window.open(RUN_ORIGIN + "/packs?deployCastPack=...")` 把用户**弹出到另一个域名**；
- 谦面**没有任何舰队视图**——`grep -ri fleet facet/web/src` 只命中两处注释和一个 `window.open`；
- `/api/fleets` 在谦面是 **404**，在壹座是 401（存在但未认证）。

而另一边，谦面是**独立发行物**：CLI 支持 6 个 harness 安装目标；`facet-platform` spec 明文要求「壹座全停，谦面仍须工作」。所以「把舰队面代理回壹座」这条捷径不能走——它会让谦面在任何非壹座部署上缺功能。

## What Changes

- **谦面养自己的舰队数据**：新增 `facet/fleets-db.js`（照 `facet/studio-docs.js` 的先例——谦面已有 `studio-docs.db`，schema/语义与壹座 `blueprints.db` 逐字相同、各自落库）。
- **谦面自己的舰队 API**：`/api/fleets*` 挂载在谦面进程内，**不代理**。读写都落本侧库。
- **谦面舰队视图**：复用壹座的共享组件（`TeamConsole` 已证明这条路：同一组件、两个宿主、surface 参数分读写）。
- **只管不跑**：本期谦面**不派发回合**。舰队的组织、节奏、模型、启停、决策都在谦面完成；真正跑回合的 runner 在外部（平台 / 用户机器 / 其他 harness runtime），按既有的拉模式接入（`agent-runner/fleet.js` 的 at-least-once 回报形态）。
- **执行层不绑 dsh**：沿用既有的 `agent-runner/harness/adapter.js` 契约（`dsh.js` 与 `acp.js` 两个实现已在生产）。谦面侧只声明「这个岗位由某 harness 执行」，不实现执行。

## Capabilities

### New Capabilities

- `facet-fleet-plane`: 谦面自有的舰队组织面——舰队的声明、成员（岗位）、节奏、KPI 槽位、编排边、决策项的读写，全部落谦面本侧数据库，不依赖任何其他进程在线。明确「只管不跑」的边界：本能力不派发回合、不持有 runner、不产生 agent 输出。

### Modified Capabilities

- `facet-platform`: 独立性要求扩写——把「舰队组织面」加进「壹座全停时仍须工作」的清单，与既有的浏览/详情/下载/登录并列。

## Impact

- **新增代码**：`facet/fleets-db.js`、`facet/fleets-routes.js`、`facet/web/src/FleetsView.tsx`、`facet/web/src/StudioView.tsx`（造完不再跨域弹出）。
- **复用**：`web/src/components/console/TeamConsole.tsx` 及舰队相关展示组件；`agent-runner/harness/adapter.js` 契约（只作声明，不引入运行依赖）。
- **数据**：新增 `FACET_DATA_ROOT/fleets.db`。**不动** 壹座的 `fleets` 表。
- **跨域行为变更**：谦面「造完去管」不再是跳转，而是在本域完成；`RUN_ORIGIN` 深链保留为「在平台打开」的可选出口。
- **风险**：舰队数据两地各一份，同一个团队可能在两边都存在。design 里要定清「谁是权威」——建议谦面侧记录 `origin` 字段（`facet` / `platform`），从平台导入的团队标记来源、只读镜像其结构。
