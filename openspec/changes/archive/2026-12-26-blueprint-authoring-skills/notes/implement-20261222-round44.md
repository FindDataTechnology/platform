# blueprint-authoring-skills — 第四十四轮（基线 935c714c5b，分支 drive/blueprint-authoring-skills）

## 结论：重派复核，零功能 diff；全部判据全绿，唯一红仍为别簇 R6

工作树 `/Users/chengsishi/finddata/paas-tide-pump-wt-drive-blueprint-authoring-skills-wt` 在分支
`drive/blueprint-authoring-skills`，HEAD == 基线 `935c714c5b161248e312a38ca40c4991061598e0`
（`git status --short` 仅 `.facet-acp-sessions.json` 脏，非本轮改动）。`origin/main` 是 HEAD 的祖先
（`git merge-base --is-ancestor origin/main HEAD` → 0）。基线 `935c714c5b` 只含第四十三轮记录
（tasks.md + round43 notes；`git show --stat HEAD` → `files: 2`），change 的代码、测试与探针
改动均已在更早基线 → **零功能 diff**。

## 复跑（真实输出，活 pack HEAD `65fae67` / manifest sha256 `e57562dab337`）

| 判据 | 命令 | 输出 |
|---|---|---|
| strict | `openspec validate blueprint-authoring-skills --strict` | `Change 'blueprint-authoring-skills' is valid` / `RC=0` |
| 探针 | `node openspec/changes/blueprint-authoring-skills/notes/probe-scenarios.mjs` | `packs root = /Users/chengsishi/finddata/fleet-packs (exists=true)`，`pack sha256 = e57562dab337`，`scenarios=7 pass=7 fail=0` / `RC=0` |
| 聚焦套件 | `node --test --test-name-pattern="proposer's blueprint face\|blueprint_drafts_list\|server-scoped duty\|memory duty is pinned\|server list and mcpTools" server/tide-topology.test.js` | `tests 6 / pass 6 / fail 0` / `RC=0` |
| full 单文件 | `node --test server/tide-topology.test.js` | `tests 30 / pass 29 / fail 1` / `RC=1`（唯一红 = R6 别簇判据） |
| 车道闸 | `node --test scripts/test-unit-shard-coverage.mjs` | `tests 8 / pass 8 / fail 0` / `RC=0` |

## 变异红绿复证（2.13 命中面判官，`criterion-must-fire-on-real-data`）

备份 `server/tide-topology.js`（`/tmp/tide-topology.round44.js`）后，把 `:68` 的 proposer duty face
数组内追加 `"blueprint_export"`（`Object.freeze([... , "blueprint_drafts_list", "blueprint_export"])`）：

```
node --test --test-name-pattern="proposer's blueprint face" server/tide-topology.test.js
✖ pack: the proposer's blueprint face is one read-only leaf, and only the proposer has it
ℹ tests 1
ℹ pass 0
ℹ fail 1
  AssertionError [ERR_ASSERTION]: proposer duty face blueprint subset must be exactly the one read-only leaf
  actual: [ 'blueprint_drafts_list', 'blueprint_export' ]

node openspec/changes/blueprint-authoring-skills/notes/probe-scenarios.mjs
FAIL  R1S1  只读叶在案、写面零命中
FAIL  R3S1  第二 server 的叶不被记忆义务误判
scenarios=7 pass=5 fail=2
```

`cp` 还原后：`cmp` 一致（`RESTORED_IDENTICAL`）；`git status --short server/tide-topology.js` 输出为空；
聚焦命令回 `tests 1 / pass 1 / fail 0`，探针回 `scenarios=7 pass=7 fail=0` / `RC=0`。

## 负例复证（探针在真实 pack 形状上会红）

`/tmp/fp-negctl-44` 副本（只拷 `tide/tide-coding-roles` + `tide/tide-coding-fleet`）给 `tide-reviewer` 的
`resources.mcpServers` 与 `resources.mcpTools` 各塞 `blueprint-author: ["blueprint_drafts_list"]`
（活 pack 不动）：

```
mcpServers= ["fd-memory","blueprint-author"]
mcpTools.blueprint-author= ["blueprint_drafts_list"]

FP_PACKS_ROOT=/tmp/fp-negctl-44 node openspec/changes/blueprint-authoring-skills/notes/probe-scenarios.mjs
PASS  R1S1  只读叶在案、写面零命中
FAIL  R1S2  蓝图面只开给提案岗
PASS  R2S1  pack 先扩、topology 未跟上判红
PASS  R2S2  topology 先授、pack 未声明判红
FAIL  R2S3  server 清单与 mcpTools 必须同面
FAIL  R3S1  第二 server 的叶不被记忆义务误判
PASS  R3S2  记忆 server 掉工具仍判红
scenarios=7 pass=4 fail=3
PROBE_RC=1
```

活 pack 复读 sha256 `e57562dab3370a065640e147ab592f296d6986fa8b1ea9c282958756ca0697a7`（未被改）。

## 唯一红（别簇，不翻）

`real tide packs validate: 7 roles, 3 runtime presets, supervisor, 0 handoffs`
（`server/tide-topology.test.js:37` / 断言 `:52`）：`tide-reviewer.resources.skills` 实为 4 件
（`['tide-openspec-workflow', 'ponytail-review', 'ocr-code-review-delegate', 'tide-norm-carrier']`），
断言仍按 3 件写死。归属 `add-tide-norm-injection`，按 `subproject-task` 本簇不改；见 tasks.md 残余 R6。

## 改动文件（均在白名单内）

- `openspec/changes/blueprint-authoring-skills/tasks.md`（追加第四十四轮执行记录；checkbox 保持 17 勾 / 2 未勾）
- `openspec/changes/blueprint-authoring-skills/notes/implement-20261222-round44.md`（本文件）

`.facet-acp-sessions.json` 为会话状态脏文件，非本轮改动、未触碰。未提交（本轮规则，由 Tide 门
结算）；未跑全量单测（8GB 机器约束）。`server/tide-topology.js` 变异后已原样还原，零改动。
3.2 仍 BLOCKED(needs-environment)（五步真机链需活舰队运行时），3.3 归主理人，均未勾。