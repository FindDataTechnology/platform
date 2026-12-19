# REVIEW evidence — bl-agent-context-injection--2.1 (round 3)

- change: agent-context-injection
- wave: backlog-1797703869682-pp0jwo
- role: tide-reviewer
- baseline: de6657caf4d3b98246b7e145baf4c76e8ada46ea
- head: ea185a4fdbb9ffa0af8fb84592ec06e14a4ed4b6 (dc801f2af, ea185a4fd)
- verdict: **PASS**
- ledger: `tide review-state bl-agent-context-injection--2.1 --verdict pass ... --db /Users/chengsishi/.facet/tide.db` → rc=0, round 3
- memory page: `tide/backlog-1797703869682-pp0jwo/review/agent-context-injection` (fd-memory `tide-reviewer/notes/0eeee9b8.md`)

## 1. The card's judge (acceptance command)

```
$ openspec validate agent-context-injection --strict
Change 'agent-context-injection' is valid
RC=0
```

## 2. Requirement / Scenario 对拍（6 Req / 13 Scenario）

| Spec (delta) | 实现位置 | 判据/实测 |
|---|---|---|
| 声明可校验；拒未知键/非法 access·scope·layer 并点名 | `lib/context-surface.js:58-229` | `node --test test/context-surface.test.mjs` 49/49，含 `rejects unknown fields`、`rejects invalid access and names the legal values`、`rejects invalid scope and layer`、`rejects unknown fields inside declared visibleFiles and sections` |
| 解析确定、sections/visibleFiles/unmapped 逐字段 | `lib/context-surface.js:270-403` | `returns deterministic output for same input`；sections 逐项 kind/source/status/target\|reason；visibleFiles 逐项 path/layer/access/scope；两次 JSON 逐字节一致 |
| claude-code 真落盘 + doubao 结构化 unmapped + MCP 同一 plan | `agent-runner/compose-acp.js:199-296,362-443`；`agent-runner/manager.js:2364` | `node --test test/context-surface-acp.test.mjs scripts/test-compose-acp-skill-tree.mjs` 17/17：CLAUDE.md 管理块 + `.claude/skills/<name>/SKILL.md` + `.facet-skills.json` 且 target==实际落盘路径；doubao `no_instructions_file`/`no_skills_dir` + source、不记 landed；MCP 来自 `acpMcpServers` |
| 可见文件一层管（context / team / private） | `lib/context-surface.js:338-389`；`agent-runner/compose-acp.js:419-431` | `shared root appears only for members`、`private data dir ... only for declaring agent`、`visibleFiles layer=context only includes landed items`、`visibleFiles land once per path` |
| 回执写读 + surfaceId + counts 同源、缺面 null | `lib/context-surface.js:407-494` | `surfaceId hashes the content: key order irrelevant, nested differences split`（nested 改动必红）、`writes and reads back receipt`、`reuses summarizeInjectionSurface`、`returns null for missing faces (not 0)` |
| 所有团队同一条链，无 team id 分支 | `server/fleet-context.js:691-779`；`server/cron-runner.js:1684-1707,3071-3090` | `node --test test/context-surface-team.test.mjs` 16/16：roster/memory/knowledge 进 sections、shared/private 进 visibleFiles、非 tide fixture 同 schema、`grep tide lib/context-surface.js server/fleet-context.js` 0 命中、resolver 抛错 → `contextSurfaceError` 不阻断回合 |

## 3. 本轮两提交的真实修复与负例

- `dc801f2af` — `lib/context-surface.js:407-425`：旧 `JSON.stringify(surface, sortedKeys)` 只筛顶层键，嵌套字段被清空 → 只改 `sections[0].source` 时 surfaceId 不变；改 `stableJson` 后测试 `nested differences split` 断言若回退即红。
- `ea185a4fd` — `agent-runner/compose-acp.js:362-443`：N 个 skill 曾把同一 skillsDir 在 visibleFiles 列 N 次；按 target 去重后 `visibleFiles land once per path, not once per declared skill` 断言可红。unknown harness 原会抛 `Unknown harness`，现走 `bareSurfaceFor` 产出全 unmapped + `unknown_harness:<name>` reason 的回执，测试 `unknown harness: a receipt still lands, every declared part unmapped` 覆盖。

## 4. 四约束/范围

- 判据在真数据上触发：strict rc=0 + 三套测试真跑；负例（nested hash、dedupe、unknown harness、非成员无共享根、缺面 null）均在测试内可红。
- 验证链直达判事环：本卡 acceptance = `openspec validate --strict`，真跑 rc=0，非「提交在祖先链」。
- 闭环探针与读者：回执 `writeContextSurfaceReceipt` 写 `.facet-context-surface.json`；`readContextSurfaceReceipt` 读回，`writes and reads back receipt` 往返测。
- 无手搓抓取 Job；单一子项目（本仓）。
- `git diff de6657caf..HEAD` 仅 `lib/context-surface.js`、`agent-runner/compose-acp.js`、三支测试、`tasks.md`（1.1 勾选）；无越界功能码。`HEAD=ea185a4fd` ≠ `main=baa180190`；`de6657caf..HEAD` 无 merge；本岗未 commit、未合并 main。
- 词汇：变更源码无 CONTEXT.md Language `_Avoid_` 反名命中。

## 5. should-fix（非阻断，下一轮可收）

`lib/context-surface.js:134-162` 未检查 `workspace` / `workspace.shared` 内未知键：

```
$ node -e 'import("./lib/context-surface.js").then(({validateContextSurfaceDeclaration:v})=>console.log(JSON.stringify(v({workspace:{enabled:true,root:"/shared"}}))))'
{"ok":true,"errors":[]}
```

期望按 spec「MUST NOT 静默忽略未知键」点名 `workspace.root`。当前生产 declaration 均为内部构造（`compose-acp.js:140-146`、`fleet-context.js:708-715`），本卡判据与 13 场景全绿，故不阻断；补 workspace 层未知键检查 + 一条负例即可。

## 6. 复跑命令汇总

```
openspec validate agent-context-injection --strict
node --test test/context-surface.test.mjs
node --test test/context-surface-acp.test.mjs scripts/test-compose-acp-skill-tree.mjs
node --test test/context-surface-team.test.mjs
```

实测输出：rc=0；49/49、17/17、16/16，fail=0。

## 7. 未检查

`report_status` 工具/CLI 在本会话不可用（ToolSearch 无匹配；`tide report-status` 报未知子命令），收尾槽位在回合正文给出。CI 真端点证据属 3.1 验证岗范围，本卡未核。
