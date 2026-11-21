# Design

## Context

见 `proposal.md` — Why。影响做法的现状事实（均已实测）：

1. **谦面已有「自持数据」的先例且可直接照抄**：`facet/studio.js` 用 `createBlueprintDatabase({ file: FACET_DATA_ROOT/studio-docs.db })`——schema 与壹座 `blueprints.db` 逐字相同，各自落库，不跨库。本次的 `fleets.db` 是同一模式的第二次应用。
2. **共享渲染面已存在**：`web/src/components/console/TeamConsole.tsx` 接受 `endpoint` prop。注释原话：「the facet share page MUST pass the facet's own proxy path, because on the facet domain `/api/*` is the facet's API and knows nothing about fleets」。**今天它传的是代理路径；本次改成传谦面自己的直连路径，组件零改动。**
3. **`TeamConsole` 只渲染只读控制台**（`surface="share"`），不是完整管理面。写操作面需要另建。
4. **执行层抽象已就绪**：`agent-runner/harness/adapter.js` 定义契约，`dsh.js` 与 `acp.js` 两个实现，生产在用 `acp-claude-code`。本次**只作声明引用，不引入运行依赖**。
5. **壹座舰队数据模型有 3191 行**（`server/routes/fleets-db.js`），含委托、判例、事项域等大量概念。**本次不整搬**。

## Goals / Non-Goals

**Goals:**
- 谦面能读、能编自己的舰队组织数据，壹座全停也不受影响。
- 造完停在谦面，跨域出口降为可选。
- 读面与壹座同构（同组件、同视图模型）。

**Non-Goals:**
- 不派发回合、不持有执行进程（明确「只管不跑」）。
- 不搬 `fleets-db.js` 的全部概念（委托、判例、事项域留待后续）。
- 不做「两个库自动同步」。导入是一次性拷贝，之后各管各的。
- 不改壹座的舰队面。

## Decisions

### D1：谦面自持 fleets.db，schema 只取「组织」子集

照 `studio-docs.db` 的先例，但**不照抄 3191 行**。第一版只取读面与管理动作真正用到的列：舰队（id/name/state/createdAt/origin）、岗位（ref/title/parentRef/cadence/kpiSlots/harness）、编排边。

**为什么不全搬**：壹座那 3191 行里，委托策略、判例等级、事项域路由都是「壹座作为深度管理面」的能力；谦面本期是「看+管」，搬过来是第一年用不上的复杂度。

**替代方案**：完整复制 schema，靠迁移脚本对齐。否决：两份 3191 行的 schema 必然漂移，而且是无声漂移。

### D2：`origin` 字段决定可写性

从平台导入的舰队标 `origin: "platform"`，谦面只读展示其结构，写操作 409 + 说明原因；谦面本域创建的标 `origin: "facet"`，可写。

**为什么需要它**：同一个团队可能在两边都存在。没有来源标记，用户会以为在谦面改的就是平台那支。

### D3：读面复用 `TeamConsole`（零改动），写面另建

`TeamConsole` 已经支持 `endpoint` prop，谦面传 `/api/fleets/:id/console` 即可。它在谦面已有一个挂载点（`TeamConsoleView`，走代理）。本次把那个挂载点改成直连。

写面（启停、改节奏、换模型、答决策）是新代码。

**替代方案**：改写 `TeamConsole` 让它支持写。否决：它当前的设计承诺是「两个宿主同一份渲染」，加写会让分享面也带上写路径的风险。

### D4：执行 harness 是声明字符串，不是依赖

岗位记录一个 `harness` 字段（如 `dsh` / `acp-claude-code` / 未来其他）。谦面**不 import** `agent-runner/harness/*`——那会把整个 runner 拉进谦面进程。

**为什么**：谦面要能装进任何部署。真要在谦面进程里跑回合是下一相的事，且应该由一个独立的 runner 侧组件承担，不是谦面服务本身。

### D5：跨域深链保留但不再自动触发

`StudioView.deployTeam()` 现在 `window.open(RUN_ORIGIN + ...)`。改为：铸造后留在本域，给「进入团队管理」主按钮；「在平台打开」降为次级动作。

## Risks / Trade-offs

- **两份舰队数据会漂移** → 缓解：`origin` 标记 + 读面明示来源；不承诺双向同步（写进 Non-Goals，避免用户误期望）。
- **`fleets.db` 的 schema 与壹座不同步演进** → 缓解：schema 只取子集，且每次壹座加字段时由本 change 的后续增量决定是否跟进，不自动跟。
- **写面的权限模型**：壹座有委托/判例那套，谦面本期只有「创建者/管理员」两档。→ 明确记录为已知简化，避免用户以为委托在谦面也生效。
- **`TeamConsoleView` 从代理改直连**会让现有分享页在「谦面有库但没有某个 slug」时 404（以前是代理到平台查）。→ 缓解：分享链接的 slug 查本侧库，查不到时降级说明「该团队不在本域」，**不要**再回落代理（回落会让独立部署行为不一致）。

## Migration Plan

1. 建 `facet/fleets-db.js`（组织子集 schema）+ 迁移脚本目录。
2. 建 `facet/fleets-routes.js`，挂进 `facet/index.js`；先把只读接口接上，让 `TeamConsoleView` 能直连。
3. 建 `FleetsView.tsx` + 写动作。
4. 改 `StudioView` 的跨域弹出为可选。
5. 从平台导入的通道：**本期先不做自动导入**，只留 `origin` 字段与手工导入脚本的口子。
6. 出片上产。

回滚：删 `fleets.db` 与挂载点即回到现状（无数据迁移、不动壹座）。

## Open Questions

- 从平台「导入一支团队到谦面」的入口要不要做？本期 proposal 把它列在范围外，但如果实际使用里用户强烈需要，可能得提前。
