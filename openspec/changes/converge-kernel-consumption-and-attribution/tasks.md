# Tasks

## 1. economic 路由宿主化

- [x] 1.1 新建 `paas/lib/kernel-economic-provider.js`：import 内核 `packages/facet-kernel/src/economic.js`，把 `lib/credential-resolve.js` 的级联包成 `{resolve, meter}` provider — 验证：既有凭证级联测试对同一 fixture 结论等价（tool>server>user>none）
- [x] 1.2 宿主消费点注入该 provider（`createEconomicRoute({provider})`）— 验证：LLM/MCP 两条车道解析行为不变
- [x] 1.3 `packages/facet-kernel/source-of-truth.json` economic 条目：`impl` 改指内核文件、consumers 加适配模块、`form: local-source` — 验证：`node scripts/check-kernel-consumption.mjs` 退出 0

## 2. 消费闸接 CI

- [x] 2.1 `paas/.github/workflows/ci.yml` 在内核检查同阶段加 `node scripts/check-kernel-consumption.mjs` — 验证：故意把一条路由改回 own-implementation 时 CI 红（可逆实验）
- [x] 2.2 `check-substrate-kernel.mjs` 的消费判据与 `check-kernel-consumption.mjs` 去重对齐（前者保留"有消费者"粗判，后者保留逐路由细判）— 验证：两脚本同时绿且职责在头注写明
  - 实现：`scripts/check-kernel-consumption.mjs` 头注写明分工（coarse = `scripts/check-substrate-kernel.mjs` 的「有没有消费者」、routes 表缺失时兜底；fine = 本脚本逐路由形态，冲突时以本判据为准），并把形态判据收紧为规格要求的闭集三值，`published` 须宿主 manifest 声明依赖。`check-substrate-kernel.mjs` 未改（不在本簇白名单；其判据本就是粗判，无需改码）。
  - 红绿对照（同一 fixture：`form:"own-impl"`，消费者确实 import 内核）：HEAD 版 `✓ memory: own-impl (consumed via server/memory-refs.js)` rc=0；新版 `✗ memory: form "own-impl" is not one of published/local-source/own-implementation` rc=1。
  - 真树两闸同时绿：`node scripts/check-kernel-consumption.mjs` rc=0（五路由全 ✓）、`node scripts/check-substrate-kernel.mjs` rc=0；`node --test test/check-kernel-consumption.test.mjs` 8/8 pass（新增 5 条：未知形态/缺形态/published 缺依赖/published 全绿/published 有依赖无 import）。
  - 2026-12-11 补齐分工的粗判一侧 + delta 场景「第二份等价路由仍判红…点名两个文件」：`scripts/check-substrate-kernel.mjs` 头注也写明 COARSE/FINE 分工（本簇白名单现含该文件，故不再留"未改"）；`scripts/check-kernel-consumption.mjs` 的 own-implementation 判词补上内核原件路径（`impl=<宿主文件>, kernel=packages/facet-kernel/src/<route>.js`，内核文件不存在时省略）。
    - 红绿对照（同一 fixture：`lib/economic-host.js` 只在注释提内核包名、import 指向自有模块；`packages/facet-kernel/src/economic.js` 存在）：HEAD 版 `✗ economic: own-implementation (impl=lib/economic-host.js)` 只点名 1 个；新版 `✗ economic: own-implementation (impl=lib/economic-host.js, kernel=packages/facet-kernel/src/economic.js)`，rc 均 1。
    - `node --test test/check-kernel-consumption.test.mjs` → 9/9 pass（新增 1 条：注释不算消费 + 点名两个文件）；真树细闸 rc=0（五路由全 ✓）、粗闸 rc=0、routes 闸 rc=0。

## 3. 归属台账收口

- [ ] 3.1 重派生 `execution-module-attribution.json`（`derive_pure_modules.py`），diff 出新增/移出模块 — 验证：派生可重复、结果稳定
  - 状态：**BLOCKED（越界 + 跨簇）**。解除条件：`fd-infra-deploy/tools/execution-module-attribution.json` 写入须由该仓 owner 授权——本簇白名单只列 `execution-module-attribution.{js,ts,tsx,jsx}`，无 `.json`；且该仓当前分支 `lane-hi-reader-probes` 有 4 个未解决 `UU`（`all-services/prod/{capability-attribution-reader,chain-probes-gate,fleet-bridge-run-snapshot-reader,fleet-workspace-reader}.yaml`），写入即改他人工作树。
  - 已取证（scratch，未写他人树）：`PAAS_REPO=<本 worktree> python3 fd-infra-deploy/tools/check_execution_module_attribution.py --ref HEAD` → `FAIL`，`MISSING_IN_ATTRIBUTION`：`lib/bench-config.js`、`lib/subagent-metering.js`、`lib/tide-runner-lifecycle.js`、`lib/zero-output-warn.js`（派生集 92 比台账 88 多 4 条，无 `STALE_IN_ATTRIBUTION`）。
  - 2026-12-11 派生侧验证已做完（落点仍阻塞）：`derive_pure_modules.py --ref HEAD` 跑两遍 → 92 条、逐字节相同（`diff` 无输出）；ADDED 恰为上列 4 条、REMOVED 0 条。完整 patch（4 条新增 + credential/settings 族归类与理由 + 合并规则 + ref 钉死要求）见 `notes/attribution-batch-2026-12-11.md`。**只剩 `.json` 写入这一步越界。**
  - 派生陷阱：`derive_pure_modules.py` 直接 `--out` 会以全 `undecided` 覆盖 30 条已分类条目（现 `_meta.pure_module_count=88`，tier 分布 kernel 5 / host 9 / domain 16 / undecided 58），须「派生集 + 既有 tier 合并」而非覆盖；两脚本硬编码 `PAAS_REPO=/tmp/L7-paas`（本机不存在），须 `PAAS_REPO=` 覆盖或建临时克隆。
- [ ] 3.2 `lib/rhythm.js` → `kernel`（引 facet-work-route 9.1）；本轮涉及的 credential/settings/config 族补归类与理由 — 验证：`check_execution_module_attribution.py` 绿
  - 状态：**BLOCKED**（同一 `.json`，越界）。解除条件同 3.1；`lib/rhythm.js` 的 patch 已由 `facet-work-route` 9.1 备好并同样 BLOCKED，本 change 不重复（见 `openspec/changes/facet-work-route/notes/attribution-rhythm-2026-12-10.md`）。
  - 事实：`lib/rhythm.js` 仍 `undecided`（reason `需人工判定：检查是否引用宿主私有概念`、consumers 空）；credential/settings/config 族待判条目含 `lib/platform-credential-keys.js`、`lib/settings-keys.js`（均在 58 条 undecided 内）。
  - 2026-12-11 归类已判定（只差写入）：`lib/bench-config.js` host、`lib/subagent-metering.js` kernel、`lib/zero-output-warn.js` domain、`lib/tide-runner-lifecycle.js` host、`lib/platform-credential-keys.js` host、`lib/settings-keys.js` host，每条带理由与真实 consumers（`git grep` 取得），条目 JSON 见 `notes/attribution-batch-2026-12-11.md` §2。
  - 判据不稳：卫生链第 67 项读 `$ROOT/paas`（另一个 clone）、checker 默认读 `gitee/main`，与本 worktree `ea39329a` 派生集不同——`--only 67` 报 4 条缺失（多 `lib/tide-runner-lifecycle.js`）。解除时须把 ref 钉死，否则同一台账两种结论。
- [x] 3.3 核实卫生链第 ㉒ 项（归属闸）有真扫描读者；无则接上 — 验证：`./scripts/fd_hygiene_check.sh --only ㉒` 真跑出结论而非仅 --self-test
  - 更正：归属闸是第 **67** 项（`scripts/fd_hygiene_check.sh:2911-2928`），㉒ 是 ERP 租户标识契约（`:1748`）；任务里的编号已过时。
  - reader 是真的、非 self-test：`PAAS_REPO="$ROOT/paas" python3 "$ROOT/fd-infra-deploy/tools/check_execution_module_attribution.py"`。实测 `./scripts/fd_hygiene_check.sh --only 67` → `[67] 执行模块归属 / FAIL` + 4 条 `MISSING_IN_ATTRIBUTION`，真扫描真出结论，无需接线（红因 3.1/3.2 的台账欠账，非读者缺失）。

## 4. 收口

- [ ] 4.1 工作区 openspec：`substrate-kernel`/`kernel-host-consumption` 的「四路由」措辞随 `facet-work-route` 归档更新（本 change 不重复）— 验证：归档后 spec 不再出现「四路由」
  - 状态：**BLOCKED（跨 change / 跨仓）**。目标在工作区 openspec 仓 `openspec/specs/kernel-host-consumption/spec.md:8,12`（仍写「四路由」），只能走 sync/archive 通道；本簇白名单只有 `openspec/changes/converge-.../`，且本 change 明文「不重复五路由定义」。解除条件：`facet-work-route` 归档。
- [x] 4.2 `openspec validate converge-kernel-consumption-and-attribution --strict` — 验证：通过
  - 实测（2026-12-11，`openspec` 在 `/opt/homebrew/bin`）：`Change 'converge-kernel-consumption-and-attribution' is valid`，rc=0。
  - **但带一条 INFO，需主理人裁决**：`kernel-host-consumption/spec.md: Archive would refuse this delta: kernel-host-consumption: target spec does not exist`。原因：本 worktree（paas 仓）`openspec/specs/` 只有 `substrate-session-runtime`，`kernel-host-consumption` / `substrate-kernel` 两个能力只在工作区根 openspec 仓（`/Users/chengsishi/finddata/openspec/specs/`）。即本 change 的 delta 目标不在本根内，**在本根 archive 会被拒**。要么 change 迁到工作区根 openspec 仓，要么在本仓建该能力——两条都越本簇白名单，报回。
- [ ] 4.3 CI 全绿 — 验证：公开仓 CI run
  - 状态：本回合不可验证：任务约束 `Do NOT git commit`（Tide gate 收口），无 push 即无 run。解除条件：gate 提交后看公开仓 run；本地已验部分 = 两道内核闸真树绿（见 2.2 证据）+ fixture 8/8。
