# 验证记录 · gate-command-shell-dialect（VERIFY 卡）

- 卡片：`bl-gate-command-shell-dialect--verify`（wave `backlog-1797085209343-tpb928`，本轮 round 2）
- 验证岗：tide-verifier（只产证据；不改代码、不合并、不改验收标准）
- 本树：`/Users/chengsishi/finddata/paas-tide-drive-gate-command-s-wt` @ `7b0c9737d`（baseline = HEAD；实现全在工作树：`M server/tide-task-plan.js`、`M lib/story-evidence-decl.js`、`?? server/gate-command-shell-dialect.test.js`、`?? tmp/verifier-m1-probe.mjs`）
- 环境：macOS 26.5 / node v26.13.0 / js-yaml 4.3.2 / openspec 2.1.0
- 时间：2026-12-12T23:23+08:00
- 详细证据（命令 + 真实输出）：`openspec/changes/gate-command-shell-dialect/notes/verify-20261212-232321.md`

verdict: block

结论一句话：**acceptance 六条判据全部打到真判点（6/6 测试、4 拼写探针、真文件两态 pass→fail、acceptance.yaml 第二车道、全仓 1126 个 yaml 0 命中），但「CI 绿」拿不到——公开仓对 `7b0c9737d` 没有任何 run（`[]`），该 sha 不在 github/main，gate 自己的 ci 探针同样 unknown。按完成判据（CI 绿 + acceptance 真判点）不满足，保持 block，不写通过判定行。**

## 判定要素

| 检查 | 结果 | 证据 |
|---|---|---|
| CI | BLOCKED(ci-no-run) | `gh run list --repo FindDataTechnology/platform --commit 7b0c9737d5b1879fabab5af2597d289987fa0814 --limit 5 --json headSha,conclusion,status,databaseId` → `[]`；`gh api repos/FindDataTechnology/platform/commits/7b0c9737d... --jq .sha` → 422 `No commit found`；`git merge-base --is-ancestor 7b0c9737d github/main` → rc=1；gate 探针 → `{"status":"unknown","reason":"no CI run for commit 7b0c9737d yet (nor for its pushed base 09e7f609c)"}` |
| acceptance（真判点） | PASS | `node --test server/gate-command-shell-dialect.test.js` → tests 6 / pass 6 / fail 0；`node tmp/verifier-m1-probe.mjs` → 4 拼写具名拒绝（line 7/8/5/6）+ 引号版保留 `!` + acceptance.yaml 同形拒绝/引号版 ok + pack-form `pass`；真实数据：1126 个 `*.yaml` 命中 0、41 个 tasks.yaml 40 ok + 1 基线 `yaml_invalid`（ledger-repo-repoint 27:30，基线同红）、7 个 acceptance.yaml 全 ok |
| openspec strict | PASS | `openspec validate gate-command-shell-dialect --strict` → `Change 'gate-command-shell-dialect' is valid`，rc=0（skip_specs） |
| file-whitelist | pass（advisory） | 改动均在白名单内；仅 `.facet-acp-sessions.json`（会话状态）在白名单外，change-bound 卡不阻塞 |
| 核心流程（ego-browser） | N/A（无 UI 路径） | 判点是 `evaluateAcceptance → execFileSync("sh",["-c",…])` 的真进程 + 真文件，已用 clean→pass / dirty→fail 两态打穿；无页面/登录态可复用 |

## 解除条件

把含本实现的分支推成公开快照（或让 gitee/main 前进到含它的提交并被 snapshot 覆盖），等对应 run 出 `success`，再复跑本卡。

复跑：`node scripts/tide-regate.mjs bl-gate-command-shell-dialect--verify --role verifier --db /Users/chengsishi/.facet/tide.db`
