---
story: none
story_exempt_reason: "纯工具/测试基建：蓝图工具面机制（提案岗技能接线），产品故事由 tide 蓝图另行承接"
---

# Proposal

## Why

`blueprint-authoring-skills` 这个 change 在**根 openspec（finddata 仓）**里是完整的三段变更：①`hc-assembler` 纪律技能化、②对话式蓝图共创技能 `blueprint-brainstorm`、③提案岗只读引用在写蓝图草案。其中**只有第 ③ 段的代码面落在本仓**（`server/tide-topology.js` 的 proposer 工具面），且已由 `77c69f5b3` 落盘。

但本仓 openspec 里没有这条 change 的记录——目录下只有验证岗的 `notes/verify-*.md`，没有 proposal / specs delta / tasks。实测后果有两个，都不是措辞问题：

1. **gate 的 openspec 检查永远红**：`openspec validate` 报 `Change must have at least one delta. No deltas found`（`node scripts/tide-regate.mjs bl-blueprint-authoring-skills --dry-run` 的 openspec 检查 `status: "fail"`，2026-12-12 实测）。这不是「还没有 delta」的中间态，而是「这条 change 在本仓不存在契约」——任何一次结算都无法把它判成 pass。
2. **契约只活在提交信息里**：只读叶为什么安全（双书一致、写面关闭、记忆义务钉 `fd-memory`）写在 `77c69f5b3` 的 commit message 与代码注释里，读者在 `openspec/specs` 找不到可判据的 Requirement；下一个人改 `TIDE_ROLE_TOOLS` 时，没有一条 spec 告诉他「只改一处必红」是契约而不是巧合。

## What Changes

- **在本仓登记 `blueprint-authoring-skills` 的平台侧 delta**：三条 Requirement——提案岗持有蓝图草案只读叶、pack 与 topology 双书一致、记忆义务只钉 `fd-memory`（第二个 server 的叶不被记忆义务误判）。三条 Requirement 的 Scenario 逐条对拍 `server/tide-topology.test.js` 的既有用例；唯一原本没有套件判官的 R3 S2（记忆 server 掉工具仍判红）在本变更补一条用例，判据指向 `server-scoped` 分支自己的措辞（`must keep`），不让 duty-face 兜底伪装成通过。
- **不复制另两段的正文**：`assembler-discipline` 与 `blueprint-brainstorm` 属于 fleet-packs 仓与宿主技能目录（`~/.claude/skills/`），本仓只登记落点与状态（fleet-packs main `1cc4847` 已合入 `tide/blueprint-authoring`）。复制一份正文等于造第二个真源，必然漂移。
- **补一处缺失判官，不重写实现**：平台侧契约已在 `77c69f5b3` 落盘（`server/tide-topology.js:44,48,297-303` + `server/tide-topology.test.js:104-134,281-299`）。本轮先补仓库内可校验的记录与复跑证据（`node --test server/tide-topology.test.js`），随后发现「两处同时声明」的清单面未判（tasks 2.11），在 `validateTideTopology` 内补 server 清单 × `mcpTools` 同面判官；活 pack 输出不变（`ok=true`）。

## Capabilities

### New Capabilities

- `blueprint-authoring-skills`: 提案岗对在写蓝图草案的只读引用契约——一条 `blueprint_drafts_list` 叶、pack/topology 双书一致、写面（`blueprint_save`/`blueprint_validate`）关闭、记忆义务钉在 `fd-memory`。

### Modified Capabilities

- `tide-proposer-recon`: 其「职责与工具面的边界」Requirement 的 `工具面不超范围` Scenario 原文写死「MCP 新增仅有 eco-mcp-fetch 的 fetch」——本变更授予 `blueprint_drafts_list` 后该 THEN 主动为假，必须先改它，否则同一问题会有两个相反答案。delta 以 `## MODIFIED Requirements` 整块替换该 Requirement：保留 `工具面不超范围` 原名，THEN 改为「blueprint-author 面恰为只读叶；写面零命中」。

## Impact

- **openspec 目录**：`openspec/changes/blueprint-authoring-skills/` 由「只有验证 note」补成完整 change（proposal / design / specs delta / tasks）。
- **代码**：契约实现见 `77c69f5b3`（`server/tide-topology.js` 24 行改 + `server/tide-topology.test.js` 55 行新增用例）。2026-12-12 实施复核发现「两处同时声明」的第三面（角色 `resources.mcpServers` 清单）原本无判官：两个单边形状 `validateTideTopology` 均判绿而 `effectiveMcpTools` 一面丢叶、一面放行整份 allowlist。本变更补这处判官（tasks 2.11，活 pack 仍 `ok=true`）与四条 review 判官（2.4 / 2.7 / 2.8 / 2.9）。
- **pack**：本仓不改；只读叶声明见 `fleet-packs` main `1cc4847`（Merge `tide/blueprint-authoring`）。该仓后续进到 `f7d0b81`，并声明了 dispatch/proposer 的 `resources.cliVerbs`（`drive` / `status` / `blueprint`），平台侧 `TIDE_ROLE_CLI_VERBS` 的授予已进基线 → **套件现 `tests 60 / pass 60 / fail 0`**（2026-12-24 第七十八轮实测 `notes/implement-20261224-round78.md`，第七十九、八十轮复跑同读数；更早第七十四轮 `57/57`、第七十三轮 `55/55`、第七十二轮 `54/54`、第七十一轮 `53/53`、第七十轮 `52/52` 及更早记的 `tests 48`、`tests 40`、`tests 39`、`tests 37`、`tests 34`、`tests 30 / pass 29 / fail 1` 均已过期）。R6 由 tasks 2.21 收掉（reviewer skills 改为「下限 + 独占」），残余 R1 的 CLI-verb 授予面也随基线进树。
- **判据**：`openspec validate blueprint-authoring-skills --strict` rc=0；本变更的判据用例 `node --test --test-name-pattern="real tide packs validate|proposer's blueprint face|blueprint_drafts_list|server-scoped duty|memory duty is pinned|server list and mcpTools|absent resources.mcpServers|no mcpTools narrowing|browser-class tool|registry-search|blueprint leaf on any server|SHADOWED duplicate|SHADOWED fd-memory|exactly one read-only leaf|non-roster role carrying|unresolvable built-in tool face|named only by the proposer's declaration|not a string is booked|must not swallow the rest of the same verdict|synthetic pack|on a synthetic pack" server/tide-topology.test.js` → `tests 24 / pass 24 / fail 0`；同轮整套单文件 `tests 60 / pass 60 / fail 0`（2026-12-24 第七十八轮，干净 pack 副本 `git archive HEAD` / manifest sha256 前 12 位 `90065df2b165`；第七十九、八十轮复跑同读数）。**CI 形状**（同一文件 + `FP_PACKS_ROOT` 指向不存在的目录，即单仓检出）：`tests 60 / pass 15 / fail 0 / skipped 45`，判据 pattern 下 `tests 24 / pass 4 / fail 0 / skipped 20` —— 每条 skip 都点名缺 `fleet-packs checkout`。探针 `notes/probe-scenarios.mjs` → `scenarios=21 pass=21 fail=0`、两份 delta `14/14 + 6/6 covered`、`coverage=OK`、`probe-exit=0 (GREEN)` / `RC=0`；单仓形状（`FP_PACKS_ROOT` 指向不存在的目录）→ `pass=0 fail=0 skip=21`、`coverage=NOT-JUDGED`、`probe-exit=2 (NOT_JUDGED)` / `RC=2`，且 `.github/workflows/ci.yml` 的 `gates` job 每提交读这个四态码（state `3 ANCHOR_BROKEN` 在无 pack 也红，即 delta↔判块的锚定真被判）。**仍未闭环的是读者面（残余 R4）**：第七十四轮把测试文件从 `// workspace-only:` 摘出车道、活 pack 用例改按 `PACK_SKIP` 逐条跳过、并加内存夹具 `syntheticTidePack()` 让校验器的四条蓝图/记忆分支在 CI 输入上各自可判红；第七十五轮又给探针补了四态退出码与 `gates` 读者。于是「零读者」不再是事实，但还有两半没闭：①单仓 CI 形状下 21 个 Scenario **一个都没判**（它们要 fleet-packs 检出，探针只到 `state 2`）；②`validateTideTopology` 仍无生产调用方（`grep -rn "tide-topology"` 排除自身后零 importer，复证未变），把它接进 gate 属改调度/可靠性行为，需蓝图故事授权 —— 所以只报「校验器判词与探针都有 CI 读者」，不宣称闭环。
- **与根 openspec 的关系**：根 change 是这条能力三段的总账，本仓 change 只承载平台侧 delta；归档以根为准，本仓按 `openspec` sync/archive 通道单独结算。
- **Non-goals**：不重新实现、不扩写技能正文、不给 proposer 增加任何写面工具、不伪造端到端真机演练（需舰队运行时，本机 8GB 没有）。
