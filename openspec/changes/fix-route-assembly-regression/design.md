## Context

见 `proposal.md` — Why。设计上需要先承认两件事：

1. **塌方的形状是「文件在、导出在、测试绿、装配没了」**。`server.js` 是唯一装配点，
   它被整份替换时没有任何结构化对账。`check-import-integrity.mjs` 只证明「import 能解析」，
   而这次的 8 处里连 import 语句本身也一起被删了，它连看都看不到。
2. **「有没有被挂上」不能靠 grep 三个入口文件**。我实测：只搜 `server.js` /
   `gateway/index.js` / `facet/index.js` 会报 14 条，其中 7 条是假阳性
   （`registerFacetMcpRoutes` 等由条目文件转调、`createBlueprintRoutes` 由
   `facet/studio.js` 挂载）。先跑原型再定判据是这一步的必要动作。

## Goals / Non-Goals

**Goals**
- 7 条路由族恢复挂载，且每条都有可指认的调用点（不是「测试里挂了」）。
- 一条静态闸：以后再塌任何一种，CI 红并点名。
- 闸的假阳性率在引入当天就是 0（原型验证过才定稿）。

**Non-Goals**
- 不去赌「为什么那次提交能换掉父提交的 server.js」——那是流程事故，另立。
- 不把小写的 `server/routes/bot-events.js`（当前**未跟踪**的工作树文件）纳入本轮修复；
  它不是塌方产物，是别人在途的活。基线里如实标注。

## Decisions

### D1 判据用「从生产入口出发的 import 可达集」，不是「入口文件里 grep 符号」

- 做法：从 `server.js` / `gateway/index.js` / `facet/index.js` 三个入口出发，递归跟随相对
  import 求出可达文件集（实测 379 个文件），再在**这些文件**里找该符号的调用点。
- 理由：装配有两跳甚至三跳（`facet/index.js → studio.js → blueprints.js`；`server.js →
  misc.js → onboarding.js`）。只搜入口会给 14 条假阳性，而假阳性会让人关掉闸。
- 备选与否决：
  - 「在每个入口文件里 grep」——假阳性 7 条，否决。
  - 「运行时启动 server 再逐条打路径」——最真，但要起 dsh、要 DB、单测套件里每轮都太贵，
    且 `INPUT_REQUEST_MCP_TOKEN` 这类未配置即 404 的 lane 会天然判不出来。否决为本轮判据；
    它更适合做成一次性的出片后冒烟（记入 Open Questions）。
- 只在**导出的** `register*Routes` / `create*Routes` 上判定——这两个前缀是本仓既有的命名契约，
  路由族以外的导出（`registerAuth` 之类的 helper）不在射程。

### D2 豁免走带理由的基线文件，不做行内注释

- `scripts/route-assembly-baseline.json`，每条 `{path, symbol, reason, date}`。
- 缺 `reason` 或 `date` 即报红（spec 里写死了），且禁止目录级/通配条目。
- 理由：工作区已有先例（`maintenance-roots-baseline.txt` 逐行带理由与日期），团队认这个形状；
  行内 `// assembly-exempt` 注释会在文件被替换时一起消失——正是这次的失败模式。

### D3 恢复用定点插入，不 revert `44d551270`

- 实测：HEAD 在该提交之后还新增了 4 个注册（`registerMarketingEventRoutes`、
  `registerFlowRoutes`、`createTuningVerdictRoutes`、`registerOwnerInboxRoutes`），
  整块回滚会连它们一起删掉，制造第二轮塌方。
- 每处插入一律沿用该模块文件头注释里写明的挂载位置与顺序（例如 relay 必须在 bots 之前、
  `registerFleetArchitectRoutes` 的只读 runner 挂载紧随其 owner 挂载）。

### D4 `scheduleDshRuntimeRetry` 最后补，且单独验证

- 它是 8 处里唯一动到**启动路径**的。其余 7 处都是「加一条路由」。
- 恢复前确认 `server/runtime-boot.js` 的约定仍成立：`ctx.ready.dsh`、
  `ctx.dshBootRetry`、`ctx.onDshReady`、`DSH_BOOT_RETRY_MAX=0` 回滚开关。
- 若任何一个约定在 HEAD 已变，就只补路由那一半，把启动自愈拆到独立 change（不硬塞）。

## Risks / Trade-offs

- **[起点文件太长，替换时再次丢失]** → 缓解：闸在 `test:unit` 文件表里每轮跑，丢了就红。
  闸不解决「为什么会丢」，只保证「丢了立刻知道」。
- **[可达集随目录增长变慢]** → 实测 379 个文件、一次解析约百毫秒级；纯静态不改代码，
  单测套件里可接受。若日后涨到秒级，缓存到 `.tmp/` 即可（不在本轮做）。
- **[豁免基线腐化]** → `reason` + `date` 强制字段，加上禁止目录级条目，腐化可见。
- **[补回的面是「活功能」，会真的开始收流量]** → 这是预期行为（它们是 spec 里仍在描述的活功能），
  但要在真机上看一眼：`/fleets` 首屏 404 消失、`/api/teams/cards` 返回而不是 404。
- **[一条 lane 依赖未配置的 token 而静默 404]** → `mountInputRequestMcp` 在
  `INPUT_REQUEST_MCP_TOKEN` 未设时是惰性的；闸判的是**装配**不是**配置**，所以不冲突。

## Migration Plan

1. 先落闸 + 基线（此时闸应为绿：7 条全在基线里，带「待恢复」理由）。
2. 逐条恢复，每恢复一条就从基线删一条；最后基线只剩 `registerBlueprintAuthorRoutes`
   （已退役，带退役依据）与 `bot-events`（未跟踪在途）。
3. 红证：临时把某条恢复的调用注释掉 → 闸红并点名 → 还原。
4. 回滚：`server.js` 的恢复都是独立语句，逐条 revert 即可；闸本身单文件删除即可。
   启动自愈那一条有 `DSH_BOOT_RETRY_MAX=0` 作为运行时开关，不需要回滚代码。

## Open Questions

- 是否在出片后加一条**运行时**冒烟（起 cell，逐条打已装配路径，断言不是 404）：它比静态闸真，
  但要 dsh + DB。等出片线有空位再议，不阻塞本 change。
