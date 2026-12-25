# 实施记录 · 第五十三轮（2026-12-22）

- 波次：`backlog-1797933441493-ulloeb`
- 基线：`cf19b4a16197350478f8b36ad9bb366e9fd3b7e6`（本簇 lane worktree `paas-tide-pump-wt-drive-blueprint-authoring-skills-wt`，分支 `drive/blueprint-authoring-skills`）
- 活 pack：`fleet-packs` HEAD `f7d0b81`，roles manifest sha256 前 12 位 `e57562dab337`
- 未提交（本轮规则：只落盘，由 Tide 门结算）；3.2 BLOCKED(needs-environment)、3.3 归主理人

## 一、派单树与真实树不一致（先处置再动手）

派单写的仓库根 `paas-tide-pump-wt` 当前 checkout 在 `ba79d49507`（detached HEAD，archive-sweep 线），
`git merge-base --is-ancestor cf19b4a161 HEAD` → 非 0，两树对本簇文件差 3298 行（含 `notes/implement-*round26..52`、
493 行的 `probe-scenarios.mjs`、`server/tide-topology.js` 176 行）。按仓库纪律 ⑤，作业改在专用 lane worktree
`paas-tide-pump-wt-drive-blueprint-authoring-skills-wt`（HEAD == 基线、分支 == `drive/blueprint-authoring-skills`、
`openspec context --json` 的 `root.path` 即它）；**共享树零写入**（曾在该树误改 4 个本簇文件，已 `git checkout --`
原样还原，`git status --short` 对本簇只剩未跟踪的别轮 verify note）。

## 二、本轮补的真实缺口：编制外 pack 角色逃过 R1 S2 的排他判官

**发现（真实 pack 副本，只读）**：

- 把 `tide-verifier` 的 id 换成 `tide-ghost`（名册人数仍 7 → 不触发 `TIDE_ROLE_COUNT`），给它
  `resources.mcpServers = ["fd-memory","blueprint-author"]`、`mcpTools["blueprint-author"] = ["blueprint_drafts_list"]`；
- `validateTideTopology` → `ok=false codes=["TIDE_ROLE_MISSING"]`，错误文本是 `roles pack is missing permission role 'tide-verifier'`；
- `effectiveMcpTools` → `{"fd-memory":[…三件],"blueprint-author":["blueprint_drafts_list"]}`，**叶真的下发了**；
- 探针 R1S2 的循环用 `TIDE_PERMISSION_ROLES.includes(a.id)` 过滤 → `in probe R1S2 loop? false`，该形状**被整段跳过**；
  覆盖闸仍把 R1S2 记成「已判」。

即：唯一红说的是「verifier 不见了」，不是「有人拿到蓝图叶」——判据没走到它自己那一环
（`verification-chain-must-reach-the-judge`）。

## 三、处置

1. `notes/probe-scenarios.mjs` R1S2：扫**每一个** pack 非提案岗。编制内仍判「duty face = 记忆三件 + 生效面只有 `fd-memory`」，
   编制外只判「生效面不得出现 `blueprint_`」并标 `(non-roster)`；名额断言只对编制内角色计数。
   内置**非编制植入自证**：用同一个 `judgeRole()` 判 `tide-ghost` 形状，必须转红。
2. `server/tide-topology.test.js` 的 `pack: the proposer's blueprint face is one read-only leaf, and only the proposer has it`：
   同一循环改为两条——编制内判 duty face、编制内外都判「不得持叶」。原先编制外角色会以 `[...undefined]` TypeError
   失败，现在点名断言。
3. `specs/blueprint-authoring-skills/spec.md` R1 S2：WHEN/THEN 写清「编制内外都算」，并说明编制外角色按名册另判
   `TIDE_ROLE_MISSING`，但「不得持蓝图叶」由本 Scenario 自己判。

## 四、证据

| 判据 | 命令 | 真实输出 |
|---|---|---|
| 缺口（改前） | `node /tmp/hole2.mjs` | `C: ok=false codes=["TIDE_ROLE_MISSING"]`；`effective tide-sneaky={…,blueprint-author:[blueprint_drafts_list]}`；`in probe R1S2 loop? false` |
| 活包套件 | `node --test --test-name-pattern="only the proposer has it" server/tide-topology.test.js` | `tests 1 / pass 1 / fail 0` |
| 活包探针 | `node openspec/changes/blueprint-authoring-skills/notes/probe-scenarios.mjs` | `scenarios=13 pass=13 fail=0`；`blueprint-authoring-skills=10/10 + tide-proposer-recon=3/3 covered`；`coverage=OK`；`RC=0`；`[R1S2] planted non-roster 'tide-ghost': materialized=true judge reds=1` |
| 红对照①（真实形状） | `FP_PACKS_ROOT=/tmp/fp-ghost node --test --test-name-pattern="only the proposer has it" server/tide-topology.test.js` | `tests 1 / pass 0 / fail 1`；`AssertionError: tide-ghost (outside TIDE_PERMISSION_ROLES) carries a blueprint leaf` |
| 红对照①（探针同形状） | `FP_PACKS_ROOT=/tmp/fp-ghost node …/probe-scenarios.mjs` | `FAIL R1S2`、`scenarios=13 pass=11 fail=2`、`RC=1`（另一条 R3S1 是该副本缺 verifier 的连带面） |
| 红对照②（判据自身变异） | 备份后把 R1S2 改回 `if (roster) expect(…)` | `FAIL R1S2`、`scenarios=13 pass=12 fail=1`、`RC=1`；`cp` 还原 `cmp` → `RESTORED_IDENTICAL`，回 `13/13` + `coverage=OK` |
| full 单文件 | `node --test server/tide-topology.test.js` | `tests 34 / pass 34 / fail 0` |
| strict | `openspec validate blueprint-authoring-skills --strict` | `Change 'blueprint-authoring-skills' is valid` / `RC=0` |
| 车道闸 | `node --test scripts/test-unit-shard-coverage.mjs` | `tests 8 / pass 8 / fail 0` |

## 五、未做 / 归别人

- 3.2 端到端真机演练：BLOCKED(needs-environment)——需活舰队运行时（`fleet_draft` / `fleet_turns_read` /
  `propose_action` + owner 批准面），本机 8GB 无在跑会话，不伪造证据。
- 3.3 归档：归主理人（合并后先备份 `openspec/specs`，走 `openspec archive`）。
- R4（双书 gate 无生产调用方 / 公开 CI 无读者）：仍不闭环，只报未闭环。
- R12（清单缺席是否也记 REQUIRED）：契约变更，待提案岗裁决，本轮不动。
