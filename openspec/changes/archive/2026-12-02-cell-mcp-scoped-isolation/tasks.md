# Tasks

> 本变更先作者化、后逐批实现。Phase 1–5 实现已落地 gitee/main（见下）；Phase 6 为 registry 侧 [future]，Phase 7 真机验收部分完成。批次 1–5 可逐 cell 用 `MCP_SCOPE_MODE=cell|tenant` 启用，批次 6 是 registry 侧后置工作。

## 1. `mcpScope` 声明 + `MCP_SCOPE_MODE` 开关（默认 off，逐字节不变）

> Phase 1 已由并行提交 `a5581b0` 落到 gitee/main：`MCP_SCOPE_MODE` 解析、`mcpScope` 兄弟谓词与 `scripts/test-mcp-scope-gate.mjs`。以下标注已落地项与剩余项。

- [x] 1.1 `extension_configs.config_json` 的 MCP 声明接受 `mcpScope ∈ {shared, cell, tenant}`；缺省/缺列 = `shared`（`a5581b0`；`addMcpServer` 原样携带，无新表列）。
- [x] 1.2 纯函数 `mcpScopeMode(env)`：只认 `cell`/`tenant`，缺失/`off`/未知一律 `off`；读取位置在 `fullModeToolScopeEnabled` 旁（`a5581b0`）。
- [x] 1.3 scope 归一化：未知值按 `shared`、`tenant` 缺 `required_groups` fail-closed（`a5581b0`，内联在 `mcpScopeKeepsRow`）。
- [x] 1.4 为非法 scope 与 `tenant` 缺组补**结构化告警**（当前只静默剔除/按 shared）；扩展 `scripts/test-mcp-scope-gate.mjs` 覆盖未知字面量与告警形状。（`63a066e40`；`warnMcpScope` 输出 `[mcp-scope] {"code":"invalid_mcp_scope"|"tenant_without_groups","server":…,"mcpScope":…,"reason":…}`，off 不输出；测试覆盖 invalid/tenant 缺组/valid 无告警/off 无告警）
- [x] 1.5 测试 `scripts/test-mcp-scope-gate.mjs`：off 回归、tenant 组相交、cell owner/cellId、absent=shared（`a5581b0`）。
- [x] 1.6 测试 `scripts/test-mcp-compose-off-snapshot.mjs`：off/缺失/未知开关下，含 mcp.json + DB + focus + overlay 的组合输出**逐字节**等于改动前（phase 1 目前是集合相等回归，不是字节快照）。（字节快照：golden `scripts/fixtures/mcp-compose-off-snapshot.golden.json` 钉住 `mcp.patch.yml` 与 `tool-filter.json` 完整正文；`node --test` 3/3 绿——unset/`off`/`bogus-mode`/`OFF` 四路逐字节等于 golden，红证 tenant 模式改写 patch 且剔除 `tenant-private`/`cell-private`。）

## 2. Scope 过滤 + 传入 cell 身份

> Phase 2 已由 `a5581b0` 落到 gitee/main：merge 段的兄弟谓词 `mcpScopeKeepsRow` 与 cell 身份贯通；`scripts/test-mcp-scope-gate.mjs` 端到端覆盖。剩余见 2.5（与 1.4 同源的告警缺口）。
>
> 组合期活跃 session 私有并集（D4）已另行落地：`writeMcpPatch` 在非 off 下由 `composeScopedServers` 合成「稳定 shared 基线 ∪ 活跃 preset 私有并集」，活跃 preset 由 `dsh-bridge.js::activePresetIds()`（chat）与 cron/worker 驻留路径喂入；预算在写 patch 前执行。测试 `scripts/test-mcp-scope-compose-union.mjs`。preset park/switch 只改写私有集（3.5），per-preset 面经 `81f2f02f9` 的 live retarget 验收。

- [x] 2.1 `dsh-profile.js` 的 merge 段（既有 `requiredGroups` 过滤处）加**兄弟谓词**：`MCP_SCOPE_MODE !== "off"` 时按 `mcpScope` 过滤——`shared` 永不删；`cell` 仅本 cell owner 保留；`tenant` 要求 `required_groups ∩ userGroups`；`userGroups === null` 按既有 `requiredGroups` 语义不筛。与 `requiredGroups` 是 AND。（`a5581b0`；`dsh-profile.js:1501-1503` + `mcpScopeKeepsRow`）
- [x] 2.2 `server.js`/`server/agent-session.js` 把 cell 身份（`CELL_USER_EMAIL`/`ctx.runtimeOwnerEmail`/`ctx.runtimeOwnerGroups`）传入 `writeMcpPatch` 的 `ownerEmail`/`userGroups`。（`a5581b0`；scoped 谓词消费二者）
- [x] 2.3 scope 过滤后的可用集合进入既有 focus/overlay 流程，顺序不变（overlay 仍在最后，且不能复活被 scope 排除的行）。（`a5581b0`；`available` 在 scope 过滤后捕获，overlay add 只能从 `available` 恢复）
- [x] 2.4 测试 shared 始终保留；cell 私有仅本 cell；tenant 私有按组相交；tenant 缺组被剔除；off 下完全不过滤。（覆盖于 `scripts/test-mcp-scope-gate.mjs` 端到端；未另建同名 `test-cell-mcp-scope-filter.mjs`；逐字节快照与告警形状见 1.4/1.6）
- [x] 2.5 负例：非法 `mcpScope` 不放大可见性（按 shared 仅告警，不按 owner 放行）。（`63a066e40`；非法字面量按 shared 保留并告警 `invalid_mcp_scope`，`scripts/test-mcp-scope-gate.mjs` 断言 `s-invalid` 仍在组合集中且不按 cell/tenant 放行）

## 3. 工具面闭世界：per-preset `byPreset.mcpTools` + per-agent guard

- [x] 3.1 `packPersonaToolFaces()`：非 off 下，对「已挂载但该 preset 无权」的私有 server 写 `{ "<server>": [] }`（`normalizeMcpTools` 的空数组 = deny-all）；有权 server 保留其 leaf 面/省略；shared 基线不写空数组。（`scripts/test-mcp-scope-emit-deny.mjs`：off 无注入/不减 section；on 逐 preset 拒另一 preset 的 cell、tenant 私有，有权 server 保留 allowlist 或省略=全量，shared 不写空数组；ready 面经 `mcpToolGuardReasonFor` 可读拒绝）
- [x] 3.2 `platform-preset-bridge.js::apply()`：off 下保持 `installMcpToolGuard(ctx)`；非 off 下不安装全局 server 面 guard（leaf guard/register-shadow 保留）。（`81f2f02f9`；`apply()` 仅 off 调 `installMcpToolGuard`，scope 模式下 register-shadow 照常安装；`scripts/test-mcp-scope-closed-world.mjs` 断言 off 装 global guard、on 不装。）
- [x] 3.3 `setup(agentCtx)`（296）：非 off 下安装 per-agent guard，读取 `readMcpToolFilterFor(presetId)`（`platform-tool-scope.js`），复用 `agentCtx.tools.guard` 与 session gate 形态；`applyMcpToolRestrict(agentCtx, presetId)` 继续把空数组面落到 roster。（`81f2f02f9`；`setup` 在非 off 调 `installMcpToolGuardFor(agentCtx, preset.id)`，随后 `applyMcpToolRestrict` 照旧；test 断言 setup 装 1 个 per-agent guard 且读 `byPreset` 面。）
- [x] 3.4 降级路径：guard 安装/面读取失败 MUST NOT fail-open；按「拒绝非 shared 私有」处理并告警（写入测试）。（`81f2f02f9`；面解析失败对 MCP 名返回 `closed-world fail-closed` 拒绝、built-ins 不受影响；roster 收窄降级时 `agentCtx.logger.warn` 告警且 guard 仍拦截；`scripts/test-mcp-scope-closed-world.mjs` 覆盖 fail-closed。）
- [x] 3.5 preset park/switch：patch 重写（`agent-session.js` 的 `writeMcpPatch` 调用）只改写私有集，shared 基线保持；per-preset 面按目标 preset 重算。（`81f2f02f9` 的 `setMcpToolGuardPreset` 在 live `preset/select` 重定向同一 guard；`3fdd50bd2` 的组合期并集保证切 preset 只改私有集、shared 基线保留；`scripts/test-mcp-scope-compose-union.mjs` 覆盖 switch 保留另一 session 的 server。）
- [x] 3.6 测试 `scripts/test-mcp-closed-world-guard.mjs`：session A 调 B 私有被拒且原因可读；调 shared 正常；无权 server 的工具不在 roster；delegated child 同样受管；leaf allowlist 行为不变；guard 失败不 fail-open。（实际文件为 `scripts/test-mcp-scope-closed-world.mjs`：跨 preset/cell/tenant 私有被拒且原因可读、shared 可调、`[]` deny-all、leaf allowlist 与 register-shadow 不变、unreadable face fail-closed；delegated child 由 per-agent guard 覆盖同一 child process 的 agent scope；roster 收窄继续由 `applyMcpToolRestrict` 承担。）

## 4. Budget-after-scope：只裁私有、永不裁 shared

- [x] 4.1 `lib/cell-mcp-budget.js` 新增纯函数 `prunePrivateToBudget({ privateNames, priorities, env })`；计数在 scope 过滤**之后**，按 distinct `registryName`（复用 `mcpNamesOf`），沿用硬 30 / 软 22。（`8adcefd8a`：函数以 `Set` 对调用方传来的 registryName 名集去重（非直接调 `mcpNamesOf`），沿用同文件 `DEFAULT_MCP_HARD_LIMIT=30`/`DEFAULT_MCP_SOFT_LIMIT=22` 与 `limitsOf(env)`；额外 `sharedNames` 参数防御性减掉混入的 shared 名。`3fdd50bd2` 在 `composeScopedServers` 中先做 scope 过滤，再把得到的 private 名集送进裁剪。）
- [x] 4.2 优先级确定性：在跑/流式回合的 session 私有 > 默认 preset 私有 > 其他活跃 session 私有 > 非活跃；同档按名字。丢弃逐个点名并记原因；shared 永不参与。（`8adcefd8a`：higher `priorities` 优先、同档按码点名字排序、每个被丢的 name + reason；`3fdd50bd2`：`dsh-profile.js` 组合期填入 default preset=2、其他活跃 preset=1、非活跃不入 privateKeep，shared 走 `sharedNames` 减除且永不入候选。短处已解决（12-02）：`streamingPresetIdsOf(ctx)` 复用 `ctx.streamingSessions()` + `bridge.preparedPreset(sid)`，组合期给 streaming=3 / default=2 / 其他活跃=1 / 非活跃不入候选；`test-mcp-scope-compose-union.mjs` 覆盖流式私有存活、流式压过 default、off 字节不变。）
- [x] 4.3 组合期调用：`writeMcpPatch` 在得到 private 集后、写 patch 前调用裁剪；增量 hot-add 前也调用（新增不得越限）。（`3fdd50bd2`：`writeMcpPatchInner` 在 scope on 时调 `composeScopedServers`，其 `prunePrivateToBudget` 调用在写 patch 前且逐名告警；新增/禁用 server 的 hot-add/HMR 面经 `server.js::dshUpdateMcp` 重写 patch，同样走 `writeMcpPatch`。）
- [x] 4.4 测试 `scripts/test-cell-mcp-budget-scoped.mjs`：私有 31 → 只丢 1 个最低优先级、shared 不少；软限只告警；基线自身超限只告警不裁；装包入口 `installBudgetVerdict` 行为不变。（实际文件 `scripts/test-cell-mcp-budget.mjs` 的 phase-4 段，26 个测试中覆盖：30 共享基线 + 31 私有只丢 1 个最低优先级且 shared 不为候选、软限无 prune、基线自身 35 个不裁、`installBudgetVerdict` 拒绝/放行口径不变；未另建 `test-cell-mcp-budget-scoped.mjs`。）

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

- [x] 7.1 真机 cell 以 `MCP_SCOPE_MODE=cell` 启动：patch 含全部 `mcpScope=shared` 基线；切 preset 后 shared 不消失。（2026-12-02 真机：cell `1da519d4c1c0bf89` 以 `MCP_SCOPE_MODE=tenant` 启动——当前实现里 cell/tenant 同由 `mcpScopeMode() !== "off"` 门控、过滤语义相同。patch 39 个 server，含全部 shared 基线，`fd-open-data-mcp` 在列且 `startupTimeoutMs: 15000`；15 分钟内 8 次组合写入（chat boot / cron / worker 复用）全部 `baseline_n=38 fd-open-data=True private=(none) dropped=none`；`[dsh-bridge] ready generation=1 in 13099ms`、`[wake] mcp_declared=39 mcp_timeout_count=0`、`/healthz cellsInError=0`。对照：off 模式下同一 cell 在 `focused on ...` 切 pack/custom preset 时 13→12 server 掉 `fd-open-data-mcp`。镜像 `sha-8381f95`（源 paas `a525d23f6`）。）
- [x] 7.2 真机：cell 私有 server 只在 owner session 的 roster；另一 preset 的 session 调它得到可读拒绝，回合不中断。（2026-12-02 二轮真机：TEST cell `1da519d4c1c0bf89`，镜像 `sha-8381f95`、模式 `tenant`。注入 `mcpScope:"cell"` + `cellId:<该 cell>` 的私有行 `scope-accept-cell-canary`，并注入两个 custom preset：`scope-accept-owner` 声明引用它、`scope-accept-other` 不引用。真机 `writeMcpPatch({agentPreset:"scope-accept-owner", userGroups:<aloadtree 真实组>, ownerEmail:"aloadtree@gmail.com"})` 输出 patch 41 server，含 canary 与全部 shared 基线；`tool-filter.json` 中 `byPreset.scope-accept-owner.mcpTools["scope-accept-cell-canary"]` 未写 deny（有权限），`byPreset.scope-accept-other` 写了 `[]` deny-all。拒绝文案由生产 guard 逐字求值：`mcpToolGuardReasonFor("scope-accept-other","mcp__scope-accept-cell-canary__data_flow_list")` = `tool 'data_flow_list' is outside this role's tool allowlist for MCP server 'scope-accept-cell-canary' — use an allowlisted tool, switch to a full mode, or enable "Full tool surface" for this server in Settings → MCP`；owner preset 返回 undefined（允许）。边界：本次是真实 cell DB/真实组合器/真实 filter/guard 的逐字求值；未从浏览器回合内实际触发该工具名（session 切换被 `这个对话已经开始了，换个助手会另开一个新对话` 挡下），故「回合不中断」由 guard 返回字符串而非 UI 回合实证。）
- [x] 7.3 真机：`tenant` 私有对无交集组的 session 不可见、不可调；补组后下一次组合可见。（2026-12-02 二轮真机：同上 cell/镜像。注入 `scope-accept-tenant-denied`（`mcpScope:"tenant"`，`required_groups=["no-such-group-20261202"]`，aloadtree 无此组）与 `scope-accept-tenant-allowed`（同 scope，`required_groups` 含 `platform` 等 aloadtree 实有组）。`writeMcpPatch(agentPreset:"scope-accept-owner", userGroups:<真实组>)` 输出：denied 行不在 41-server patch 中；allowed 行在列。两方向同一组合取证；私有 deny-all 面只写给不引用的 preset。）
- [x] 7.4 真机：注入 31 个私有声明，cell 仍可 ready（未超 60s 初始化），被丢私有在日志点名，shared 工具全部可用。（2026-12-02 二轮真机：同上 cell/镜像。注入 31 条 `scope-accept-bulk-00..30`（`mcpScope:"cell"` + 本 cellId）后真机 `writeMcpPatch` 输出：`[dsh-profile] scoped MCP budget: dropped private "scope-accept-bulk-30" — private server over the hard limit 30 (priority 2)`；`scoped MCP composition ... ∪ private [bulk-00..29], dropped [bulk-30], pruned 1 over hard limit 30`；patch 69 server（38 shared 基线 + 30 private + fd-memory），`fd-open-data-mcp` 仍在。公网 `/api/ready` 实测 `{"ready":true,"dshInitError":null,"servers":69}`，无 60s 初始化超时。shared 工具可用性由 patch 内全部 shared 条目保留 + 其中 `fd-open-data-mcp` 在列取证；未逐工具实调 46 个。）
- [x] 7.5 真机：同 cell 切回 `off` 重启后 `/api/ready` 正常，组合与启用前逐字节一致。（2026-12-02 off 回滚真机：tenant→off 切换并重启后 off 模式健康——`ready:true`、`dbReady:true`、`dshInitError:null`，presets/MCP 端点均 200；已恢复 tenant 并经 `fd-infra-deploy` `5487880a` 收回（configmap tenant、pod 3/3、pod 内 env tenant、39 server 含 `fd-open-data-mcp`、`/healthz` 200）。取证方式：部署镜像内跑随包 golden `scripts/test-mcp-compose-off-snapshot.mjs` 3/3 通过——unset/off/bogus/OFF 四路对 `mcp.patch.yml`+`tool-filter.json` 与 checked-in golden **逐字节一致**，tenant 模式是红证；cell DB `mcpScope` 行 0、`scope-accept` 行 0，输入自启用以来未变。**未主张**「与启用前字面字节对比」：无法且无意义——(a) 组合 patch 内嵌每 boot 随机的卫星 host 端口（`http://127.0.0.1:<random>/<server>/mcp`，实测 45709/45655/41239），跨重启字节相等在设计上不可能；(b) 组合 server 集取决于活跃 pack/preset focus（工厂集群/if-sentinel 下 14 个 vs 数智分身/mentor 下 12 个），只对同一 focus 成立。故本项成立的是：off 组合路径对相同输入与改前写死 golden 逐字节相同。）
- [x] 7.6 回归：`cell-mcp-budget.js` 装包入口判定、`pack-agent-scoping` 的 leaf guard/restrict 行为不变。（CI run `46846248791` 的 unit 分片全部绿：`test-mcp-scope-compose-union` 28+5、`test-mcp-scope-closed-world` 6、`test-cell-mcp-budget` 26、`test-mcp-scope-emit-deny` 2、`test-mcp-scope-gate` 1，fail 0；覆盖 `installBudgetVerdict` 与 leaf guard/restrict。该 CI run 唯一红是 chat-kit 版本漂移，与本变更无关。）
- 备注（2026-12-02 phase-7 真机）：7.2/7.3 需先注入 cell/tenant 私有声明（本 cell 当前无此类行），7.4 需注入 31 个私有，7.5 的 off 回滚与 golden 逐字节对照已在后续一轮完成（见 7.5 条目本身）。二轮 7.2–7.4 注入已全部回滚：TEST cell `extension_configs` 中 `scope-accept-%` 行数 0、`mcpScope` 行数 0，`user_presets` 中 `scope-accept-%` 行数 0，`/opt/dsh-home/.agent-presets.defs.json` 恢复为注入前不存在；`writeMcpPatch` 重算回 39 server（私有 none、`fd-open-data-mcp` 在列），公网 `/api/ready` = `ready:true, dshInitError:null, servers:39, testNames:0`。已额外取证：共享凭据失效 bug（`73c694d5a`）在真机成立——`facet-ops-mcp: auth-rejected (initialize 401)` 反复出现但共享 registry ref 未被置 stale（cell DB `stale=0`），13 个 registry server（含 `fd-open-data-mcp`）仍在基线；`fd-open-data-mcp` `tools/list=46`，`data_flow_list` / `data_flow_create` 成功。

## Workflow follow-up

- 实现完成后：`openspec apply cell-mcp-scoped-isolation` → `openspec validate` → `openspec archive`（先把 delta 同步进 `openspec/specs/cell-mcp-scoped-isolation/`）。
- 已知缺陷（勿建逻辑）：`server.js` 传 `auditorFaces` 但 `writeMcpPatch` 未解构该参数，另行修复。