# Tasks

## 1. 三件技能正文

- [x] 1.1 写 `tide-repo-discipline`（≤70 行）：五类真实形态各一条「违规现象 / 正确做法 / 判据源指针」——①新测试必须进车道（`unit-shard.mjs` UNIT_DIRS；判据 `node --test scripts/test-unit-shard-coverage.mjs`）②Dockerfile COPY 白名单（新增源文件必须同步；指针 `AGENTS.md`「Gotchas」）③本机绿≠CI 绿（先查残留进程/符号链接；指针 `docs/runbooks/` 相应篇 + `AGENTS.md`）④冲突解决禁 `--theirs` 整文件回退（指针 `memory: revert-leaves-half-broken-files` 对应的 AGENTS.md 章节）⑤git add 禁 `-A/-u`、worktree 纪律（指针 `AGENTS.md`「多会话并发写同仓」） — **verify**: 五类齐、每类三列、指针均为「文件+章节标题」形态无行号
  - 验证：fleet-packs `tide/impl-knowledge` 58d657a（skills[8] tide-repo-discipline，63 行 ≤70）；五类齐、每类三列；指针闸 `check-skill-pointer-validity.mjs --skill tide-repo-discipline` → 7 处全解析绿。
- [x] 1.2 写 `tide-constraint-reflex`（≤60 行）：五条约束各一条「什么时候会踩 / 看到什么信号 / 停手做什么」——criterion-must-fire-on-real-data / verification-chain-must-reach-the-judge / closed-loop-must-have-probe-and-reader / crawl-through-platform-not-hand-rolled-jobs / subproject-task；每条指针到 `constraints/<name>.md` — **verify**: 五条齐、指针齐
  - 验证：58d657a（skills[9]，60 行 ≤60）；五条齐、与 persona 阻塞五类同序一一绑定；指针闸 1 处全解析绿。
- [x] 1.3 写 `tide-components-contract`（≤70 行）：造 UI 前读 `packages/facet-components/schemas/capability-index.json` 选组件、schema 校验配置、不 fork/手搓 table/card、宿主只注入 CSS 变量、`dataEndpoint` 类字段以 src 为准；与 tide-platform-map 互引一行（不存在则省略） — **verify**: 指针指向真实包路径；互引行条件正确
  - 验证：58d657a（skills[10]，59 行 ≤70）；与 tide-platform-map 互引一行在文末；指针闸 3 处全解析绿（含 `packages/facet-components/THEMING.md::Rules`）。
  - **内容 caveat（worker 实测）**： 正文已写（61 行；①–⑤ 五类齐、每类「违规现象 / 正确做法 / 判据」三栏、指针无行号），但 spec 点名的两处指针在本机立不住：②「`AGENTS.md`「Gotchas」」一节没有 Dockerfile COPY 条目（两仓 grep 零命中；真判据是 `scripts/check-facet-image-modules.mjs`，技能已改指它 + Dockerfile 白名单行原文），④要核 fd-memory 页 `revert-leaves-half-broken-files` 而本会话 fd-memory MCP 未接入。**解除**：一台装了 fd-memory 的机器核那页；并把 ② 的权威落成文（在 `AGENTS.md` 补一节，或把本 task 的指针改成 `scripts/check-facet-image-modules.mjs`）。详见 `notes/implementation-facts.md` §1/§5。
## 2. 指针有效性闸

- [x] 2.1 指针闸已由 `equip-proposer-product-blueprint` 先落（`scripts/check-skill-pointer-validity.mjs`，2026-12-11，commit 5b599db7e）：**复用不重写**——把三件新技能纳入扫描（`--pack fleet-packs/tide/tide-coding-roles` 已覆盖全 pack，确认输出含三件新技能名），失效报出 — **verify**: 对三件新技能首跑全绿；人为改一处指针 → 红
- [x] 2.2 顺带扫既有技能（tide-openspec-workflow、proposer 三件）的指针（若有） — **verify**: 输出覆盖报告；既有技能无指针则记为 n/a
- [x] 2.3 进 CI 或并入既有 check 批 — **verify**: 跑通
  - 现状（上一轮实测）：`DEFAULT_PACK` 落在 `<repo>/../fleet-packs/...`，GitHub runner 无此目录，裸跑 `✘ 找不到 pack manifest` **rc=2**——所以「加一行 run」不是解，先要定「无 pack 检出时判什么」（见 `notes/implementation-facts.md` §4.3）。
  - 落法（2026-12-11，implknow2）：gates job 新增 step `Skill pointer validity (real pack when checked out)`（`.github/workflows/ci.yml:462`）：①先跑 `--self-test`（15/15，闸自身红绿在 runner 上就有判据）；②`TIDE_PACK_DIR/manifest.json` 存在（本机 / 维护根，或将来的 pack 检出）→ 判真 pack，一处失效 rc=1；③不存在 → 打 `::warning title=Skill pointer gate skipped::` 后 rc=0——**缺检出是环境事实，明说跳过，不静默绿**。判定逻辑面另有夹具进 unit 车道（见 3.3）。
  - 验证（把 step 的 `run:` 原文抽出来跑三分支）：无 pack → self-test `15/15 OK` + warning，`rc=0`；有 pack（夹具）→ `✔ 指针全部可解析（2 处 / 2 件技能，1 件孤儿（警告））`，`rc=0`；塞一处 `missing/gone.js` → `✘ 1 件技能有失效指针，共 1 处`，`rc=1`。YAML：`python3 -c 'yaml.safe_load(...)'` 通过，新 step 位于 `jobs.gates.steps[24]`（共 40 步）。见 `notes/ci-wiring-implknow2.md`。
## 3. pack 挂载与 persona

- [x] 3.1 manifest skills[] +3；implementer `resources.skills` +3（与原 tide-openspec-workflow 共四件） — **verify**: pack 校验绿；其余五岗 skills 逐字段不变
- [x] 3.2 implementer persona 增开工前置句（repo-discipline 与 constraint-reflex 开工必读、components-contract 做 UI 任务时读）；阻塞五类与 constraint-reflex 触发信号对齐 — **verify**: persona 含三技能名；两处信号一一对应
- [x] 3.3 孤儿技能 warn：技能声明了但无岗位引用时输出警告（不硬红，D 设计 Open Question 起步档） — **verify**: 夹具一条
  - 判定在 `scripts/check-skill-pointer-validity.mjs:180` `orphanSkills()`：`skills[]` 声明名 − 所有岗位 `resources.skills` 引用集的差集；`resources` 缺失 / 非数组 / 条目为非字符串都不抛。pack 模式每次打印 `! 孤儿技能「X」：…（警告，不判红）`，**不翻转退出码**；`--strict-orphans` 是留给硬闸档的开关（同一夹具 rc=1）。
  - 夹具（本条 verify）：`scripts/test-skill-pointer-validity.mjs` **11 例全绿**——孤儿 warn（rc=0 + 点名词 + 汇总计数）、`--strict-orphans`（rc=1）、全引用时无 warn 行、`resources` 畸形不抛、坏指针点名、改章节名被抓、空正文判红、零指针 rc=2、缺 manifest rc=2、纯文件名跳过而带章节仍核验、pack 相对指针走第二根。红绿对照：把 `orphanSkills` 改成恒 `return []` → 恰好 3 例红，还原 → 11/11 绿。
  - 顺带补一处：`orphanSkills` 现在也认字符串形态的 `skills[]` 条目（原来这种声明会被静默漏出普查）。
## 4. 真跑验收

- [ ] 4.1 跑一轮真 implementer 任务：notes 留至少一条「技能规则 → 实际行为」证据（如新测试进车道并跑绿 / 提交前查残留进程 / UI 引用 capability-index） — **verify**: 证据可直接对读技能条目；零证据判红
  - `env_gated_pending`：需调度岗派一轮带新技能的 implementer 真任务（与 equip-proposer 4.1 同款环境门）。本回合 worker 死在 runner 层（连续 4 例），产物已人工收编（58d657a）。
- [ ] 4.2 `openspec validate equip-tide-implementer-knowledge --strict` + 归档 — **verify**: 退出码 0；主 specs 出现 tide-implementer-knowledge
  - 前半：validate 绿（待跑）；归档**未做**（4.1 环境门未关，按 spec 不假勾）。
  - **内容 caveat（worker 实测）**： 需要真 harness 跑一轮真 change（调度面 + 真实施岗），本机无调度面，无法自己造这轮运行。**解除**：主理人开一轮真实施任务，把「技能规则 → 实际行为」一条落进 notes。
## Workflow follow-up

- 与 `equip-tide-proposer-recon`、`platform-blueprint-catalog` 的 manifest 合并顺序：先落者入库，本 change 在其 HEAD 上追加 skills[]（条目零重叠，见 design D4）。
- 指针有效性闸的 CI 接入点与既有 check 批同流（避免新 workflow）。
- 「技能声明无引用」的硬闸档位留下轮（本 change 以 warn 起步）。
