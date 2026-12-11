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

- [x] 3.1 重派生 `execution-module-attribution.json`（`derive_pure_modules.py`），diff 出新增/移出模块 — 验证：派生可重复、结果稳定
  - 落地位置：`fd-infra-deploy` **独立 worktree**（`.worktrees/attr-converge`，自 `origin/main@14034e43` 开分支 `tide/attribution-converge-2026-12-11`），commit **`a2d9766a`**。共享树 `lane-hi-reader-probes` 未动——它仍有 4 个 `UU`（`all-services/prod/{capability-attribution-reader,chain-probes-gate,fleet-bridge-run-snapshot-reader,fleet-workspace-reader}.yaml`），写入即污染他人合并。**该 commit 待该仓 owner 合并**；合并后第 67 项卫生闸才在 canonical 树转绿。
  - 派生可重复（钉死 sha，不再用 `HEAD`）：`PAAS_REPO=<本 worktree> python3 tools/derive_pure_modules.py --ref bd794a24561eb77826b165244893b3cab1e4d5cb --out /tmp/attr-converge/derive-{a,b}.json` 跑两遍 → 均 **93** 条，`diff` 无输出，两次 sha256 同为 `26a45af7e1e8fe94de267fdccc5c6ea865197a3889d17cc1eff095274487026f`。
  - diff 结果：**ADDED 5** = `lib/bench-config.js`、`lib/blueprint-rules.js`、`lib/subagent-metering.js`、`lib/tide-runner-lifecycle.js`、`lib/zero-output-warn.js`；**REMOVED 0**。
  - 旧记录两处纠正：①上轮「92 条 / ADDED 4 条」是 `5f422443e` 上的结论，本簇基线 `bd794a245` 实为 **93 条**，多出 `lib/blueprint-rules.js`（`ef62f5386` 去掉 `node:crypto` 后才变纯）；②`_meta.derived_from` 旧值只写 `paas@gitee/main` 无 sha，同一台账在两个 clone 会 derive 出两套集合（`facet-work-route` 报 2 条、本簇报 4 条就是这么来的），现改为 `paas@bd794a24561eb77826b165244893b3cab1e4d5cb`。
  - 合并规则：派生集 **∪ 既有 tier**，不覆盖——直接 `--out` 会把 30 条已分类（kernel 5 / host 9 / domain 16）打回 `undecided`。落地后 `_meta.pure_module_count=93`，tier 分布 kernel 7 / host 13 / domain 18 / undecided 55；既有 88 条中只有 3 条被改判，无其他条目被动。
  - 派生工具：`derive_pure_modules.py` 改为读 `PAAS_REPO` 环境变量（与 `check_execution_module_attribution.py` 同约定），否则默认 `/tmp/L7-paas` 在本机不存在、这条派生根本跑不起来。
- [x] 3.2 `lib/rhythm.js` → `kernel`（引 facet-work-route 9.1）；本轮涉及的 credential/settings/config 族补归类与理由 — 验证：`check_execution_module_attribution.py` 绿
  - 红绿对照（同一 checker、同一 `--ref bd794a24561eb77826b165244893b3cab1e4d5cb`、同一 `PAAS_REPO`）：基线台账（`origin/main@14034e43` 版本）→ `FAIL` + 5 条 `MISSING_IN_ATTRIBUTION`，rc=1；新台账（`tide/attribution-converge-2026-12-11@a2d9766a`）→ `PASS`，rc=0。
  - 归类（每条带理由 + `git grep` 取到的真实 consumers，见 `fd-infra-deploy@a2d9766a`）：`lib/rhythm.js` **kernel**（节奏/到期纯数学，零 import，work 路由 cadence 语义在 paas 侧由它承接）、`lib/subagent-metering.js` kernel、`lib/bench-config.js` host、`lib/tide-runner-lifecycle.js` host、`lib/platform-credential-keys.js` host、`lib/settings-keys.js` host、`lib/blueprint-rules.js` domain、`lib/zero-output-warn.js` domain。`undecided` 58 → 55。
  - 旧记录两处纠正：①引用的 `facet-work-route/notes/attribution-rhythm-2026-12-10.md` 不存在，实际文件是 `notes/attribution-rhythm-2026-12-08.md`；②该 patch 的 consumers 写 `cron.js`、`server/cron-runner.js`，与本树不符（两个文件对 `rhythm` 零引用），真实 consumers 是 `agent-runner/scheduler.js`、`agent-runner/rollover.js`、`lib/pack-manifest.js`。本批不照抄旧 patch，按本树实测写。
  - 判据钉死：checker 的 `--ref` 与台账 `_meta.derived_from` 现在都指向 `bd794a245…`；此前「卫生链读 `$ROOT/paas`、checker 默认读 `gitee/main`、本 worktree 又是第三个 clone」导致的同台账两结论，随 `derived_from` 记 sha 收口。
- [x] 3.3 核实卫生链第 ㉒ 项（归属闸）有真扫描读者；无则接上 — 验证：`./scripts/fd_hygiene_check.sh --only ㉒` 真跑出结论而非仅 --self-test
  - 更正：归属闸是第 **67** 项（`scripts/fd_hygiene_check.sh:2911-2928`），㉒ 是 ERP 租户标识契约（`:1748`）；任务里的编号已过时。
  - reader 是真的、非 self-test：`PAAS_REPO="$ROOT/paas" python3 "$ROOT/fd-infra-deploy/tools/check_execution_module_attribution.py"`。实测 `./scripts/fd_hygiene_check.sh --only 67` → `[67] 执行模块归属 / FAIL` + 4 条 `MISSING_IN_ATTRIBUTION`，真扫描真出结论，无需接线（红因 3.1/3.2 的台账欠账，非读者缺失）。

## 4. 收口

- [ ] 4.1 工作区 openspec：`substrate-kernel`/`kernel-host-consumption` 的「四路由」措辞随 `facet-work-route` 归档更新（本 change 不重复）— 验证：归档后 spec 不再出现「四路由」
  - 2026-12-11 复核：前置条件**未成立**，故未改。取证：①`openspec/changes/facet-work-route` 仍在途（`changes/archive/facet-work-route` 不存在）；②四→五的改名是它的 delta：`changes/facet-work-route/specs/kernel-host-consumption/spec.md:5-6` 与 `.../substrate-kernel/spec.md:5-6` 各有一条 `RENAMED`（`四路由各自有唯一实现归属→五路由…`、`四路由各自独立成接口→五路由…`）；③`openspec validate facet-work-route --strict` → `Change 'facet-work-route' is valid`，rc=0，正是因为它对着**仍写四路由**的活 spec（`specs/kernel-host-consumption/spec.md:8,12`、`specs/substrate-kernel/spec.md:16,28`）。
  - 因此此刻改活 spec 会让 `facet-work-route` 的 `RENAMED` 失去 FROM 目标、归档被拒——属跨 change 冲突，按岗位纪律不自行拍板。解除条件：`facet-work-route` 走完 sync/archive；届时若它已把措辞改成五路由，本任务自然满足，本 change 无需补丁。
  - 另：本仓（paas worktree）`openspec/specs/` 无 `substrate-kernel` / `kernel-host-consumption` 两个能力（只有 `substrate-session-runtime` 等），任务说的「本仓对应文件」在本根不存在，这也是 4.2 那条 INFO 的同一根因。
- [x] 4.2 `openspec validate converge-kernel-consumption-and-attribution --strict` — 验证：通过
  - 实测（2026-12-11，`openspec` 在 `/opt/homebrew/bin`）：`Change 'converge-kernel-consumption-and-attribution' is valid`，rc=0。
  - **但带一条 INFO，需主理人裁决**：`kernel-host-consumption/spec.md: Archive would refuse this delta: kernel-host-consumption: target spec does not exist`。原因：本 worktree（paas 仓）`openspec/specs/` 只有 `substrate-session-runtime`，`kernel-host-consumption` / `substrate-kernel` 两个能力只在工作区根 openspec 仓（`/Users/chengsishi/finddata/openspec/specs/`）。即本 change 的 delta 目标不在本根内，**在本根 archive 会被拒**。要么 change 迁到工作区根 openspec 仓，要么在本仓建该能力——两条都越本簇白名单，报回。
- [ ] 4.3 CI 全绿 — 验证：公开仓 CI run
  - 状态：本回合不可验证：任务约束 `Do NOT git commit`（Tide gate 收口），无 push 即无 run。解除条件：gate 提交后看公开仓 run；本地已验部分 = 两道内核闸真树绿（见 2.2 证据）+ fixture 8/8。
