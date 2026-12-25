# Implement round — review fixes（2026-12-12）

- change: `blueprint-authoring-skills`（本仓平台侧 delta）
- branch: `drive/blueprint-auth` @ `506e06a7fb3f3fc993295d5c6a817c02e553c4ed`（基线，未提交；Tide 门结算）
- 依据：`notes/review.md` 的四条 + `notes/verify-20261212-170102.md` 的 block

## 改了什么

| review 条目 | 动作 | 落点 |
|---|---|---|
| §1 `tide-proposer-recon` 被留成矛盾契约 | 新增 `## MODIFIED Requirements` delta，整块替换 `职责与工具面的边界`；保留旧 Scenario 名 `工具面不超范围`，THEN 改为只读叶 + 写面零命中 | `specs/tide-proposer-recon/spec.md` |
| §2 R3 S2 无套件判官 | 新增用例：删 `fd-memory` 的 `memory_query`，断言 `must keep 'memory_query'`（只由 `server/tide-topology.js:297` 收窄分支发出） | `server/tide-topology.test.js:104-131` |
| proposal 事实错 | `proposal.md:14` 改为「三条对既有用例 + R3 S2 补一条」；`:24-26` 的「Modified Capabilities（无）」改为 `tide-proposer-recon` 的实际修改；Impact 的「代码零改动/27-27」按实况改写 | `proposal.md` |
| §4 fetch 漂移只在 design | 挪进 `tasks.md` 残余 R2，并在替换后的 Requirement 里不复述假陈述 | `tasks.md`、`spec.md` |

## 真实输出

```
$ openspec validate blueprint-authoring-skills --strict
Change 'blueprint-authoring-skills' is valid
RC=0

$ node --test --test-name-pattern="proposer's blueprint face|blueprint_drafts_list|server-scoped duty" server/tide-topology.test.js
ℹ tests 4 / pass 4 / fail 0 / skipped 0

$ node --test server/tide-topology.test.js
ℹ tests 28 / pass 25 / fail 3
✖ real tide packs validate: 6 roles, 3 runtime presets, supervisor, 0 handoffs
✖ cli verbs: today's pack declares none — the gate reports the cross-repo half as pending
✖ cli verbs GREEN the day the pack declares the same set (both sides agree)
```

3 条红的实际 errors（`real tide packs validate`）：

```
[{"code":"TIDE_ROLE_CLI_VERB_WIDEN","error":"role 'tide-dispatch' pack declares CLI verb 'drive' that the topology does not grant"},
 {"code":"TIDE_ROLE_CLI_VERB_WIDEN","error":"role 'tide-dispatch' pack declares CLI verb 'status' that the topology does not grant"},
 {"code":"TIDE_ROLE_CLI_VERB_WIDEN","error":"role 'tide-proposer' pack declares CLI verb 'blueprint' that the topology does not grant"}]
```

根因：`fleet-packs` 从 `1cc4847` 进到 `0d9dfdb`，新增 `resources.cliVerbs`
（dispatch `drive`/`status`、proposer `blueprint`）；本仓 `TIDE_ROLE_CLI_VERBS`
（`server/tide-topology.js:68-79`）只授予 reviewer `review-state` / steward `admit`。
属另一变更的「平台侧授予 CLI 动词」面（`subproject-task` 越界），本簇不改。

## 变异红对照（R3 S2 的判据真的指到该分支）

```
$ perl -pi -e 's/if \(server === TIDE_MEMORY_SERVER\) \{/if (server === "__mutated_away__") {/' server/tide-topology.js
$ node --test --test-name-pattern="server-scoped duty" server/tide-topology.test.js
ℹ pass 0 / fail 1
✖ red: the memory server dropping memory_query is booked REQUIRED by the server-scoped duty
$ cp /tmp/tide-topology.orig.js server/tide-topology.js && git diff --stat server/tide-topology.js
(空)
```

## 未做 / 阻塞

- 3.2 端到端五步真机链：BLOCKED(needs-environment)，本机无舰队运行时（`fleet_draft` / `propose_action` / owner 批准面）
- 3.3 归档：归主理人（合并后、先备份 `openspec/specs`）
- 残余 R1~R5 见 `tasks.md`
