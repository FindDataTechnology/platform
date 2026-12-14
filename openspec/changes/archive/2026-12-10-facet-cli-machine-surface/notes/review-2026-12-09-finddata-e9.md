# 复核记录 · 2026-12-09 · 会话 finddata-e9（跨会话独立核验，两轮）

## 第一轮核验（commit 0a1f2edaa）后修订 → b456f7c1d

前提核实：
1. ✅ install 不存 manifest（`recordInstall` facet.js:1760 无 manifest 字段）——真。
2. ✅ pack commands 只落 harness 目录不执行——真（`writeRouterCommandStubs` facet.js:852；`facet run` 是 A2A 派活不吃 commands 槽）。
3. **半过时**：裸 `tide` 已 exit 0（`process.exit(cmd ? 2 : 0)`）；但 `tide help`/`--help` 仍 exit 2、无 `--json`。→ 已改为"在既有六命令面上增量对齐"。
4. ✅ help 手写 USAGE、无逐命令 help——真。
5. ✅ 两处硬编码（tide.mjs:120 / tide-run-backlog.mjs:219 `facet/cli/facet.js`）。

边界定论：
- `add-pack-executable-modules` 位于 **proposal/mobile-delivery-changes 分支**（commits 3a2e79a6d / e8feb96ab），不在 integrate/tide 工作树。含"pack 可执行模块（node/python runtime）+ ADR 前置"争议。
- 本 change 的 `facet cmd` 已钉：commands 是**声明式文本 {name,description,prompt}**，作会话首轮 prompt 跑，不 shell/node/python 执行——与那个 ADR 边界不冲突，两条 change 并行无碍。

## 第二轮（commit b456f7c1d）——通过，无异议

- tide 事实纠正接受；增量对齐方向对。
- COMMANDS 表（只重构 help、不动 dispatch/parseArgs、逐字 diff 闸、长文案进 GLOBAL_NOTES）对；`help --json` == dispatch 集合断言是要的一致性证。
- install 精简 manifest 投影对；旧行回落在线取 + 标 manifestSource 对。

## 实施期提醒（e9 提出，落地必须遵守）

1. `scripts/tide.mjs` / `scripts/tide-run-backlog.mjs` e9 刚改过（--runner facet / --work / --resume / 稳定 db）。改 FACET_BIN 两处硬编码时**基于当前 HEAD（291ccfc4c 之后）**，不得基于旧版，否则回退其改动。
2. 改动后跑 `node scripts/tide.mjs status --db /tmp/x.db` 确认未破坏。
