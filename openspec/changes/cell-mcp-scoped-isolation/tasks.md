# Tasks

> 本变更先作者化、后逐批实现。Phase 1/2/5 已落地 gitee/main（见下）；Phase 3/4 已落地在 `integrate/cell-mcp-scope`（离线验收见各条）；Phase 6 未开始；Phase 7 等下一片部署后真机验收。批次 1–5 可逐 cell 用 `MCP_SCOPE_MODE=cell|tenant` 启用，批次 6 是 registry 侧后置工作。

## 1. `mcpScope` 声明 + `MCP_SCOPE_MODE` 开关（默认 off，逐字节不变）

> Phase 1 已由并行提交 `a5581b0` 落到 gitee/main：`MCP_SCOPE_MODE` 解析、`mcpScope` 兄弟谓词与 `scripts/test-mcp-scope-gate.mjs`。以下标注已落地项与剩余项。

- [x] 1.1 `extension_configs.config_json` 的 MCP 声明接受 `mcpScope ∈ {shared, cell, tenant}`；缺省/缺列 = `shared`（`a5581b0`；`addMcpServer` 原样携带，无新表列）。
- [x] 1.2 纯函数 `mcpScopeMode(env)`：只认 `cell`/`tenant`，缺失/`off`/未知一律 `off`；读取位置在 `fullModeToolScopeEnabled` 旁（`a5581b0`）。
- [x] 1.3 scope 归一化：未知值按 `shared`、`tenant` 缺 `required_groups` fail-closed（`a5581b0`，内联在 `mcpScopeKeepsRow`）。
- [x] 1.4 为非法 scope 与 `tenant` 缺组补**结构化告警**（当前只静默剔除/按 shared）；扩展 `scripts/test-mcp-scope-gate.mjs` 覆盖未知字面量与告警形状。（`63a066e40`；`warnMcpScope` 输出 `[mcp-scope] {"code":"invalid_mcp_scope"|"tenant_without_groups","server":…,"mcpScope":…,"reason":…}`，off 不输出；测试覆盖 invalid/tenant 缺组/valid 无告警/off 无告警）
- [x] 1.5 测试 `scripts/test-mcp-scope-gate.mjs`：off 回归、tenant 组相交、cell owner/cellId、absent=shared（`a5581b0`）。
- [x] 1.6 测试 `scripts/test-mcp-compose-off-snapshot.mjs`：off/缺失/未知开关下，含 mcp.json + DB + focus + overlay 的组合输出**逐字节**等于改动前。（`scripts/test-mcp-compose-off-snapshot.mjs:115` 三输入各断言 `mcp.patch.yml` 与 `tool-filter.json`；基线由改动前 `c133d686` 实跑捕获为 `scripts/fixtures/mcp-compose-off.golden.yml`、`mcp-compose-off-tool-filter.golden.json`；真红 `:130`/`:152` 一字节篡改必失败；`node --test scripts/test-mcp-compose-off-snapshot.mjs` → 5 tests / 5 pass）

## 2. Scope 过滤 + 传入 cell 身份

> Phase 2 已由 `a5581b0` 落到 gitee/main：merge 段的兄弟谓词 `mcpScopeKeepsRow` 与 cell 身份贯通；`scripts/test-mcp-scope-gate.mjs` 端到端覆盖。剩余见 2.5（与 1.4 同源的告警缺口）。
>
> 组合期活跃 session 私有并集（D4）已另行落地：`writeMcpPatch` 在非 off 下由 `composeScopedServers` 合成「稳定 shared 基线 ∪ 活跃 preset 私有并集」，活跃 preset 由 `dsh-bridge.js::activePresetIds()`（chat）与 cron/worker 驻留路径喂入；预算在写 patch 前执行。测试 `scripts/test-mcp-scope-compose-union.mjs`。preset park/switch 只改写私有集（3.5）因此仍待 3.x guard 一起验收。

- [x] 2.1 `dsh-profile.js` 的 merge 段（既有 `requiredGroups` 过滤处）加**兄弟谓词**：`MCP_SCOPE_MODE !== "off"` 时按 `mcpScope` 过滤——`shared` 永不删；`cell` 仅本 cell owner 保留；`tenant` 要求 `required_groups ∩ userGroups`；`userGroups === null` 按既有 `requiredGroups` 语义不筛。与 `requiredGroups` 是 AND。（`a5581b0`；`dsh-profile.js:1501-1503` + `mcpScopeKeepsRow`）
- [x] 2.2 `server.js`/`server/agent-session.js` 把 cell 身份（`CELL_USER_EMAIL`/`ctx.runtimeOwnerEmail`/`ctx.runtimeOwnerGroups`）传入 `writeMcpPatch` 的 `ownerEmail`/`userGroups`。（`a5581b0`；scoped 谓词消费二者）
- [x] 2.3 scope 过滤后的可用集合进入既有 focus/overlay 流程，顺序不变（overlay 仍在最后，且不能复活被 scope 排除的行）。（`a5581b0`；`available` 在 scope 过滤后捕获，overlay add 只能从 `available` 恢复）
- [x] 2.4 测试 shared 始终保留；cell 私有仅本 cell；tenant 私有按组相交；tenant 缺组被剔除；off 下完全不过滤。（覆盖于 `scripts/test-mcp-scope-gate.mjs` 端到端；未另建同名 `test-cell-mcp-scope-filter.mjs`；逐字节快照与告警形状见 1.4/1.6）
- [x] 2.5 负例：非法 `mcpScope` 不放大可见性（按 shared 仅告警，不按 owner 放行）。（`63a066e40`；非法字面量按 shared 保留并告警 `invalid_mcp_scope`，`scripts/test-mcp-scope-gate.mjs` 断言 `s-invalid` 仍在组合集中且不按 cell/tenant 放行）

## 3. 工具面闭世界：per-preset `byPreset.mcpTools` + per-agent guard

- [x] 3.1 `packPersonaToolFaces()`：非 off 下，对「已挂载但该 preset 无权」的私有 server 写 `{ "<server>": [] }`（`normalizeMcpTools` 的空数组 = deny-all）；有权 server 保留其 leaf 面/省略；shared 基线不写空数组。（`scripts/test-mcp-scope-emit-deny.mjs`：off 无注入/不减 section；on 逐 preset 拒另一 preset 的 cell、tenant 私有，有权 server 保留 allowlist 或省略=全量，shared 不写空数组；ready 面经 `mcpToolGuardReasonFor` 可读拒绝）
- [x] 3.2 `platform-preset-bridge.js::apply()`：off 下保持 `installMcpToolGuard(ctx)`；非 off 下不安装全局 server 面 guard（leaf guard/register-shadow 保留）。（`dsh-profile-template/platform-preset-bridge.js:504` off-only 全局 guard、`:303` 非 off 改 per-agent；register-shadow `:510` 两模式都装。测试 `scripts/test-mcp-closed-world-guard.mjs:405` 断言 on 下 globalGuards=0 且 shadow 仍丢弃越界注册；off 回归见 `scripts/test-mcp-scope-closed-world.mjs:320`）
- [x] 3.3 `setup(agentCtx)`（296）：非 off 下安装 per-agent guard，读取 `readMcpToolFilterFor(presetId)`（`platform-tool-scope.js`），复用 `agentCtx.tools.guard` 与 session gate 形态；`applyMcpToolRestrict(agentCtx, presetId)` 继续把空数组面落到 roster。（`platform-preset-bridge.js:303-304`；`platform-tool-scope.js:212` 读面、`:257` 安装、`:364` roster restrict；测试 `scripts/test-mcp-closed-world-guard.mjs:130` 无权 server 拒绝、`:159` roster deny、`:405` setup 同时装 scoped-guard 与 session-tool-gate）
- [x] 3.4 降级路径：guard 安装/面读取失败 MUST NOT fail-open；按「拒绝非 shared 私有」处理并告警。（`platform-tool-scope.js:197` degraded body、`:212` 读面失败分支、`:257-276` 安装失败重试为 `.degraded` 并 warn；host 在非 off 下把 shared 基线写进 `tool-filter.json` 的 `scope.shared`，`dsh-profile.js:2045-2056`。测试 `scripts/test-mcp-closed-world-guard.mjs:207` 安装失败降级、`:237` 降级也失败则 propagates、`:246` 面损坏只放 shared、`:268` 整份不可读全拒、`:449` createSession 被拒）
- [x] 3.5 preset park/switch：patch 重写（`agent-session.js` 的 `writeMcpPatch` 调用）只改写私有集，shared 基线保持；per-preset 面按目标 preset 重算。（`dsh-profile.js:1830` 非 off 走 `composeScopedServers`，`:2799-2867` 基线/私有合成；`server/agent-session.js:1162,1250` 活跃 preset 与优先级贯通；`platform-preset-bridge.js:419` live select 重定向同一 guard。测试 `scripts/test-mcp-closed-world-guard.mjs:280` 断言切换后 shared 条目字节不变、两个 preset 的私有并集都在、面随目标 preset 解析）
- [x] 3.6 测试 `scripts/test-mcp-closed-world-guard.mjs`：session A 调 B 私有被拒且原因可读；调 shared 正常；无权 server 的工具不在 roster；delegated child 同样受管；leaf allowlist 行为不变；guard 失败不 fail-open。（`scripts/test-mcp-closed-world-guard.mjs` 11 条：`:130` A/B/shared、`:152` leaf 语义、`:159` roster、`:186` delegated child、`:207/:237/:246/:268` 四条降级、`:280` 切换、`:405/:449` bridge 装配；`node --test scripts/test-mcp-closed-world-guard.mjs` → 11/11 pass）

## 4. Budget-after-scope：只裁私有、永不裁 shared

- [x] 4.1 `lib/cell-mcp-budget.js` 新增纯函数 `prunePrivateToBudget({ privateNames, priorities, env })`；计数在 scope 过滤**之后**，按 distinct `registryName`（复用 `mcpNamesOf`），沿用硬 30 / 软 22。（`lib/cell-mcp-budget.js:117-140` 纯函数、`:27` `mcpNamesOf`、`:51-57` 30/22；测试 `scripts/test-cell-mcp-budget-scoped.mjs:41` 默认值、`:46` distinct+shared 豁免、`:115` registryName 去重）
- [x] 4.2 优先级确定性：在跑/流式回合的 session 私有 > 默认 preset 私有 > 其他活跃 session 私有 > 非活跃；同档按名字。丢弃逐个点名并记原因；shared 永不参与。（`lib/cell-mcp-budget.js:127-139` 按 `priorities` 降序 + 名字升序、逐条 `{name,reason}`；调用方分档：`dsh-profile.js:2824-2850`（显式 tier / 默认 2 / 其他活跃 1）、`server/agent-session.js:1162-1174`（streaming session 的 preset=3，其余留空由 writer 分 2/1）。测试 `scripts/test-cell-mcp-budget-scoped.mjs:67` 档位压过名字顺序、同档按码点；`:46` 丢弃点名与 reason；集成 `scripts/test-mcp-scope-compose-union.mjs:161` 默认 preset 档 > 其他活跃档、显式 streaming 档最高）
- [x] 4.3 组合期调用：`writeMcpPatch` 在得到 private 集后、写 patch 前调用裁剪；增量 hot-add 前也调用（新增不得越限）。（已接线：`composeScopedServers` 在 off 之外先并活跃 preset 私有集、再 `prunePrivateToBudget`，然后写 patch；hot-add 走同一 patch 重写，同样受裁剪。）
- [x] 4.4 测试 `scripts/test-cell-mcp-budget-scoped.mjs`：私有 31 → 只丢 1 个最低优先级、shared 不少；软限只告警；基线自身超限只告警不裁；装包入口 `installBudgetVerdict` 行为不变。（`:46` 31→只丢 p-30、shared 0 参与；`:87` 软限 23→0 丢；`:94` 31 shared 不计不裁；`:125` `installBudgetVerdict` 原策略；`:67` 档位/名字确定性；`node --test scripts/test-cell-mcp-budget-scoped.mjs` → 7/7 pass；回归 `scripts/test-cell-mcp-budget.mjs` 26/26 pass）

## 5. 卫星跨租户边界

> Phase 5 已由 `dc970a6c4` 落到 gitee/main：`isShareableSatellite` 在 mode on 时排除 `cell`/`tenant`；`mcp.shared.json` 由同一谓词派生，两调用点不分歧。

- [x] 5.1 `isShareableSatellite`（`dsh-profile.js:1022`）：`config.mcpScope ∈ {cell, tenant}` 返回 false；shared 维持原判定。（`dc970a6c4`）
- [x] 5.2 同步两个调用点：patch 重写与 host 的 `mcp.shared.json` spawn 列表（既有注释要求两处不得分歧）。（`dc970a6c4`；单一谓词，`dsh-profile.js:1686` 写 `mcp.shared.json`，`server/mcp-satellite-wiring.js:44` 读取）
- [x] 5.3 测试：cell/tenant 私有卫星不被共享；shared 卫星仍按原逻辑共享；off 保持原共享。（覆盖于 `scripts/test-mcp-satellite-sharing.mjs`，`dc970a6c4` 扩展；未另建同名 `test-mcp-satellite-scope-boundary.mjs`）

## 6. 平台共享收敛（registry 侧，后置，不阻塞 1–5）

- [ ] 6.1 [future] 把平台 shared 引用从 29/30 个 `/<server>/mcp` 收敛到 7 个 `/virtual/<face>` 聚合（erp 37、quant 52、info 6、lex-ops 13、sentiment 10、zhengxin 6、zhesi 6），paas 只发出 URL。
- [ ] 6.2 [future] registry entitlement：token → owner/groups，只返回有权 server/tool；客户差异由 token/组表达，不新增按 cell 部署。
- [ ] 6.3 [future] 测试：两租户经同一 shared 端点访问，互看不到对方 server/tool；cell 连接的 shared 条目数下降。
- 备注：未落地前 shared 条目仍逐个挂载但**不计预算、不被 focus 裁掉**，隔离由 token 认证成立。

## 7. 验收（对真实落点求值，非接口 200）

> 本轮只完成离线可验部分（3.x/4.x 单测已绿）。以下 6 条需真机 `MCP_SCOPE_MODE=cell`，**等下一片部署**后验收，本轮保持未勾。

- [ ] 7.1 真机 cell 以 `MCP_SCOPE_MODE=cell` 启动：patch 含全部 `mcpScope=shared` 基线；切 preset 后 shared 不消失。
- [ ] 7.2 真机：cell 私有 server 只在 owner session 的 roster；另一 preset 的 session 调它得到可读拒绝，回合不中断。
- [ ] 7.3 真机：`tenant` 私有对无交集组的 session 不可见、不可调；补组后下一次组合可见。
- [ ] 7.4 真机：注入 31 个私有声明，cell 仍可 ready（未超 60s 初始化），被丢私有在日志点名，shared 工具全部可用。
- [ ] 7.5 真机：同 cell 切回 `off` 重启后 `/api/ready` 正常，组合与启用前逐字节一致。
- [ ] 7.6 回归：`cell-mcp-budget.js` 装包入口判定、`pack-agent-scoping` 的 leaf guard/restrict 行为不变。

## Workflow follow-up

- 实现完成后：`openspec apply cell-mcp-scoped-isolation` → `openspec validate` → `openspec archive`（先把 delta 同步进 `openspec/specs/cell-mcp-scoped-isolation/`）。
- 已知缺陷（勿建逻辑）：`server.js` 传 `auditorFaces` 但 `writeMcpPatch` 未解构该参数，另行修复。