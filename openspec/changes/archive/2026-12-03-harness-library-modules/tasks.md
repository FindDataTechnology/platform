# Tasks

## 1. Applied 台账（前置，其余依赖它）

- [x] 1.1 新增 `paas/lib/applied-ledger.js`：记录形状 `{harness, kind, path, hash, marker, packId, version}`；读写 API（`list(filters)` / `record(entry)` / `drop(key)` / `hashOf(bytes)`）。零依赖、网关与 CLI 均可 import。
- [x] 1.2 单写者 + 原子写 + last-good：`filelock` 互斥、临时文件 rename、变更前复制 `applied.json.lastgood`、读失败回退 lastgood 且**不以空台账覆盖**。文件落 `~/.facet/applied.json`（0600）。
- [x] 1.3 撤回原语 `retract(entry)`：按 `hash` 核对当前内容，一致则删区块/目录，不一致返回「需确认」而**不删**；无台账记录的片段绝不删。
- [x] 1.4 单元测试（`node --test`）：并发写不互相覆盖、损坏回退 lastgood、被改区块先警告、无记录字节不删、多写面记录不互相冲掉。
- [x] 1.5 只读读面：按 `harness`/`kind`/`packId` 列出记录 + 摘要；不携带凭据明文。

## 2. catalog 落点扩字段

- [x] 2.1 `lib/harness-catalog.json` 的 `install` facet 加可选 `commandsDir` / `rulesDir` / `subagentsDir` / `instructionsFile`；**只对已核实真实落点的 harness 填值**（先做 claude-code / codex / opencode / gemini-cli 四个有把握的，其余缺省）。
- [x] 2.2 `lib/harness-catalog.js` 的 `validateHarnessCatalog` 扩充：新字段非空须为合法路径串；未声明即视为该 harness 不支持该模块。
- [x] 2.3 catalog 单元测试：声明了落点的 harness 通过；非法路径被拒不崩；未声明字段不报错。

## 3. manifest 四类模块

- [x] 3.1 `lib/pack-manifest.js` 新增四类模块校验：形状（见 design D5）、条数上限（`maxInstructions` 等 policy ceiling）、引用只指向同 pack skills / 已注册 MCP。publish 与 install 两处共用同一校验函数。
- [x] 3.2 未知键、未声明技能引用、未注册 MCP 引用、夹带可执行/enva/凭据字段——逐条拒绝并指名条目。
- [x] 3.3 **拒绝 `hooks` / `envVars` 章节**，给出信任边界理由。
- [x] 3.4 缺失全部四类模块时行为逐字节不变（回归测试：老 manifest 校验/安装/卸载输出不变）。
- [x] 3.5 草稿（`pack_drafts` / 草稿 API）承载四类模块：读写、发布冻结进 manifest。

## 4. facet CLI 写入与撤回

- [x] 4.1 `facet install` 在 skills 之后按 catalog 落点写四类模块：区块类用 `<!-- facet:<kind>:begin/end -->` 托管区块，幂等；每次写入登记台账。
- [x] 4.2 skills 写入后补台账记录（path + 聚合 hash）。
- [x] 4.3 未声明落点的模块：安装报告如实标「该 harness 不支持 <kind>」并跳过，绝不猜路径。
- [x] 4.4 新 `facet uninstall <packRef> --target <t>`：读台账 → 逐条 `retract` → 清条目；MCP 配置不删；被改区块先警告需确认。
- [x] 4.5 `facet update` 按台账记录解析来源（base + version），不再回落市场默认基址。
- [x] 4.6 CLI 测试（`node --test`，隔离 `FACET_APPLIED_PATH` 指向临时文件）：安装→台账→撤回往返；区块外字节不变；被改区块警告；不支持模块跳过。

## 5. 永忆合流

- [x] 5.1 `fd-memory/src/connect/import/deliver.ts` 改用共享台账（若 `~/.facet` 不可用则回退自有 pending，保持独立可用）；保留 `<!-- yongyi:memory:begin/end -->` 标记不变。
- [x] 5.2 测试：facet 与永忆写同一指令文件的两个区块 → 两个区块并存，任一方撤回只动自己，另一方与区块外逐字节不变。

## 6. hosted 执行面物化（harness-adapter）

- [x] 6.1 `agent-runner` composition 在既有 persona/skills/MCP/workspace 之后，按 catalog 落点物化四类模块；dsh 默认路径不变。
- [x] 6.2 无落点模块：recorded warning 指名，绝不静默丢弃、绝不猜路径。
- [x] 6.3 契约测试：ACP harness 带一个 command + 一个 rule 物化到声明落点；无 subagents 落点时 subagent 降级并记警告。

## 7. 验证装置（真数据，不是绿测试）

- [x] 7.1 对每个声明了落点的 harness 跑真实 turn：装一个带 instructions/commands/rules/subagents 的公开 pack，在该 harness 里确认模块真实可读（命令可 `/name` 调用、规则被读到、子代理可选）。复用 `unify-harness-capability-domain` 的 双读数 rig 思路。
  - **2026-12-03 完成（claude-code 真 turn；其余如实未验）**：新装置 `scripts/verify-harness-library.mjs` 从桩市场装进隔离 `HOME`，跑真实 headless turn 读四项。实测结果（三次采样，每项最多 3 次以避开模型复述差异）：instructions ✓（模型复述只有 `CLAUDE.md` 才有的 marker）、commands ✓（`/hl-probe` 实际派发并回 `CMD-READ-OK`）、rules ✓（复述 `RULE-<marker>`）、subagents ✓（真委派，harness 回 `Agent ID …`）。**过程中查出并修掉两个真缺陷**，都不是测试能发现的，是跑真 turn 才暴露的：
    - **子代理文件装在托管注释块里 ⇒ harness 根本不认**。Claude Code 只在文件首字节是 `---` 时发现子代理；原渲染把 frontmatter 包在 `<!-- begin -->` 内，文件存在但名册里没有。已改为 frontmatter 在前、marker 仍包住提示正文（`lib/harness-modules.js`）。
    - **上面那个修复引出的撤回缺陷**：ledger 记录的 hash 含 frontmatter，而 retract 只对 marker 区块重算 ⇒ 判成「被手改」拒绝删。新增 `ledgerText`（marker 区块）供 ledger 记账，装/撤两端同源。
    - codex / opencode / gemini-cli **未验，且有具体原因**：codex 二进制在本机是坏的 shim（vendored arch 目录 ENOENT）且 catalog 未声明 execute；opencode 的免费档要求 ≥1.18 且隔离 HOME 无模型凭据；gemini 在隔离 HOME 无 `GEMINI_API_KEY`/Vertex 认证。不是「没跑」，是跑不了，装置对这三个报 blocked 而非假装读过。
- [x] 7.2 撤回真实 turn：撤回后该 harness 文件逐字节回到装入前（`hash` 对照），用户自有内容与 MCP 配置仍在。
  - **2026-12-03 完成**：同一装置在装后对每个被写文件取字节快照，跑真 `facet uninstall`，再比字节：`retractExact: true`，四个文件（`CLAUDE.md` / `commands/hl-probe.md` / `rules/hl-rule.md` / `agents/hl-agent.md`）全部消失、无残留。用户自有内容与 MCP 配置的存活由 `scripts/test-facet-cli-modules.mjs` 的第 2 例一并钉（预写用户 `CLAUDE.md` 段与 `~/.claude.json` 的 mcpServers，撤回后仍在）。
- [x] 7.3 反例自证：装一个带 `hooks` 的 pack 必须被拒；装到无 commands 落点的 harness 时 commands 必须如实跳过。
  - **2026-12-03 完成**：`validatePackModules({hooks:[…]})` 返 `hooks_not_allowed`（文案点明「会在订阅者机器上执行命令或写环境值」，只允许四类声明式模块）；`{envVars:[…]}` 同样被拒；纯 `commands` 的清单零错。落点缺失一侧：`moduleTarget("cursor","commands") === null`，安装报告如实标「该 harness 不支持」，不猜路径（`test-facet-cli-modules.mjs` 第 3 例）。

## 8. 验收与归档

- [x] 8.1 `openspec validate harness-library-modules --strict` 绿；本地只跑受影响单文件红绿 + `check-locales`（若涉文案）+ 相关 `node --test`，全量交 GitHub CI。
  - **2026-12-03 部分完成**：`openspec validate --strict` 通过；§1–§6 的本地单测全绿（applied-ledger 9、catalog-modules、pack-modules、facet-cli-modules 4、agent-runner modules 3、shared-ledger 1，另回归 20/22/14）。**「全量交 GitHub CI」不成立**：本 change 的提交从未被公开 CI 判过。该次判到代码的 run `47108309020` 里，`unit 5`/`unit 7` 恰红在本 change 的连带处——`test-blueprints.mjs` 钉着下限规则的旧文案，本 change 把它扩成「or declarative module」；已随 `6b70b006d` 修正，未被判定。
  - **2026-12-03 §7 落地时的本地判据**：`openspec validate --strict` 通过；新增/受影响的单测全绿 —— `applied-ledger` 9、`applied-ledger-backfill` 4、`pack-modules` 10、`facet-cli-modules` 4、`harness-catalog-modules`、`agent-runner modules` 3、`shared-ledger` 1（合计 31 例），biome 对全部改动文件零 error。「全量交 CI」仍以 8.1 原有的说明为准：本 change 尚未被公开 CI 判过，下一次 mirror 发布后才有结论。
- [x] 8.2 `applied.json` 回填路径在真实旧 `installed.json` 上跑一次，确认回填记录 `origin: backfilled`、不可回填项如实标来源未知。
  - **2026-12-03 完成**：`applied-ledger.backfillFromInstalled()` 已实现并跑真机。真机 `~/.facet/installed.json` 有 8 条安装，**backfilled 0 / unknown 8**，两个原因分别计数：2 条是「skills 目录里不止一个条目，归属无法确定」，6 条是「磁盘上没有可归属的字节」（非 claude-code 目标或已清理）。这是诚实结果而非失败——回填只能凭字节，凭名字猜归属就成了"不是我的也算我的"。4 例单测（含两条负向对照 + 断链 symlink 不中断扫描）全绿：`scripts/test-applied-ledger-backfill.mjs`。
- [ ] 8.3 sync delta 进 `openspec/specs/`（`harness-library-applied-ledger`、`harness-library-modules` 新建；`facet-editor-cli`、`pack-authoring`、`harness-adapter` 更新），随后归档。

## Workflow follow-up

- 本 change 依赖 `unify-harness-capability-domain` 的 catalog 已落地（`lib/harness-catalog.json` 存在即满足）；两者不抢同一 spec。
- 归档前跑 `openspec validate harness-library-modules --strict`。

## 执行记录（2026-12-03，§4–§6）

- §4：`facet install` 在 skills 之后按 catalog 落点写四类模块；区块标记带 packId（`facet:<kind>:<packId>`），两个 pack 写同一文件互不覆盖。`facet uninstall <packRef> [--force]` 只撤台账登记过且哈希仍一致的字节，MCP 配置与用户自有内容不动。`--force` 才删被手工改过的区块。`facet update` 走同一写入面。不支持落点的模块在安装报告里如实列出并跳过。
- §4.6：`scripts/test-facet-cli-modules.mjs` 4/4（真实 CLI + 隔离 FACET_HOME + 桩市场）；`lib/applied-ledger.test.js` 9/9 仍绿。
- §5：`deliverAndRecord()` 在既有 `deliverToTarget()` 之上登记共享台账，动态 import（永忆脱离谦面仍可独立安装）；台账不可达即回退，不阻塞送达。`dist/test/shared-ledger.test.js` 证明两个区块并存、撤一个只动自己、用户自有内容逐字节不变。
- §6：`lib/agent-serving.js` 把非空的四类集合放进 descriptor；`agent-runner/compose-acp.js` 按 catalog 落点物化到私有 workspace（`~/` 重挂到 workspace 下，保留 harness 自己的尾部布局），无落点即 recorded warning 并返回 `unmappedModules`。`agent-runner/test/modules.test.mjs` 3/3；`memory.test.mjs` + `workspace.test.mjs` 22/22 无回归。
- 已知限制：`gemini-cli` 的 commands 为 TOML 形状取自其文档，未在本机真机验证（§7.1 覆盖）；`agent-runner` 只有 claude-code / cursor 两个 ACP harness 有 execute facet，其余落点未声明 = 不支持，属如实降级。
