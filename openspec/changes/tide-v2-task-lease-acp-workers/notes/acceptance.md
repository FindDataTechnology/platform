# Acceptance（2026-12-08）

change：`tide-v2-task-lease-acp-workers`；lane：`/Users/chengsishi/finddata/paas-tide`，分支 `integrate/tide`。
paas HEAD：`88a42ad45`（另有台账 `eae835686`、派发/ACP/槽 `8c2b628f9`、拓扑/gate `0277077cf`、真机/回滚 `32bebb046`）。
openspec 提交：`fd030ad6`（tasks.md + baseline）→ `bfc1261f`（本次勾选 30 项 + 真机/回滚记录）。

## 8.1 测试清单与数字

```bash
cd /Users/chengsishi/finddata/paas-tide
node --test lib/task-ledger.test.js lib/wave-ledger.test.js server/tide-dispatch.test.js \
  server/tide-slot.test.js agent-runner/acp-task-runner.test.js \
  server/tide-gate.test.js server/tide-topology.test.js
```

真实输出：`tests 60 / pass 60 / fail 0 / cancelled 0 / skipped 0`（`duration_ms 988.648667`）。

> 本工作树 `tide/consume4` @ `67c5e380d` 复跑为 `tests 67 / pass 67 / fail 0`（用例数已增至 67）；逐文件数字与本树 `path:line` 见 `tasks.md` §10.1。
> 2026-12-10 第 2 轮补齐分簇锁与读面三态后为 `tests 70 / pass 70 / fail 0`（`lib/task-ledger.test.js` 17/17）；红/绿证见 `tasks.md` §11。

| 测试文件 | tests | pass | fail | 覆盖 |
|---|---:|---:|---:|---|
| `lib/task-ledger.test.js` | 11 | 11 | 0 | 三表/唯一索引/状态机/心跳过期/幂等/workbench/旧库回滚 |
| `lib/wave-ledger.test.js` | 18 | 18 | 0 | 既有 wave 台账无回归（基线 18） |
| `server/tide-dispatch.test.js` | 9 | 9 | 0 | 卡片往返/WIP/任务派发/重复 busy/role 拒/assign/中断重派/真 ACP+槽 |
| `server/tide-slot.test.js` | 3 | 3 | 0 | 外部槽 cap/FIFO/watchdog/drain |
| `agent-runner/acp-task-runner.test.js` | 4 | 4 | 0 | 每任务 session/FIFO/并行隔离/release 后新建 |
| `server/tide-gate.test.js` | 9 | 9 | 0 | 四类 gate 红绿/unknown 非 pass/conductor merge/审核独立 attempt |
| `server/tide-topology.test.js` | 6 | 6 | 0 | 六岗/三 preset/supervisor/0 handoff/负例 |

脚本：

| 命令 | 真实结果 |
|---|---|
| `node scripts/test-tide-task-claim-concurrent.mjs` | 双进程 5 轮，每轮一胜一 `busy`、`active=1`；删 `uniq_task_claims_active` 后红证 `active=2` |
| `node scripts/test-tide-ledger-rollback.mjs` | `ok=true`，回滚下 `wave_claims=1/task_claims=0`，drop 新表后旧行可读，重开新表空建 |
| `node scripts/test-tide-real-runner.mjs` | 真 ACP 单任务对照：manual/tide token 均 `TIDE-ECHO-OK-42`；重复派发 `SQLITE_CONSTRAINT_UNIQUE`；过期重派 attempt=2 |

## 8.2 勾选分布

- 已勾选 DONE：**32** 项（0.1–0.2、1.1–1.6、2.1–2.6、3.1–3.3、4.1–4.4、5.2–5.3、6.1–6.2、7.1–7.4、8.1–8.3；2.5/2.6 为 2026-12-10 第 2 轮补齐）。
- PARTIAL：**3** 项（5.1、5.5、5.7）。
- BLOCKED_EXTERNAL：**6** 项（5.4、5.6、5.8、5.9、5.10、5.11）。
- 合计 41 项：32 DONE + 3 PARTIAL + 6 BLOCKED_EXTERNAL。

> 2026-12-10 在本工作树 `tide/consume4` 复验后，5.7 由 BLOCKED_EXTERNAL 降为 PARTIAL（桥行 filter 已落地），分布随之从 2/7 改为 3/6；见 `tasks.md` §10。

### PARTIAL

- **5.1** 六岗 `resources.mcpTools`、`resources.skills`、技能内联、implementer `serving.harness=claude-code` 已完成；`resources.toolFace` 依赖平台 change `acp-readonly-role-tool-face` 的 pack 字段，当前 manifest 无该字段可写。
- **5.5** 六岗 mcpTools 已按职责写入并通过 `check_tool_names.py`；`effectiveMcpTools` 消费侧依赖 `scope-fleet-bridge-by-role`，paas 未实现。
- **5.7** 桥行逐岗 filter 已在 paas 侧落地（`agent-runner/fleet-bridge-rows.js:95/166/186/246`，`scripts/test-fleet-bridge-by-role.mjs` 16/16）；仍缺 roles pack 内联声明 bridge server 的 `resources.mcpTools`，桥面现由 `DEFAULT_ROLE_TOOLS` 兜底。

### BLOCKED_EXTERNAL 与解除条件

- **5.4** 依赖 `acp-skill-package-trees` 的 `materializeAcpWorkspace` 整树物化。解除：平台变更合入并发布后，装包临时工作台验证 `SKILL.md` + frontmatter，删技能负例 `MISSING_SKILL`。
- **5.6** 依赖 `acp-readonly-role-tool-face` 的内置工具面物化；本包无 `resources.toolFace`。解除：平台 3.1–3.3 通过后验证 reviewer 拒 Edit/Write/push、proposer 仅写 `openspec/changes/**`、conductor/steward 不写代码、worker 完整。
- **5.7** 依赖 `scope-fleet-bridge-by-role` 的桥行 filter。解除：平台 3.1–3.3 合入后 `effectiveMcpTools` 与矩阵一致、worker 调 `fleet_apply` 被拒。
- **5.8** 依赖浏览器 lane + 桥行 filter。解除：lane 可用且 filter 合入后，三岗 effectiveMcpTools 含/不含 playwright 子集；lane off 时 verifier 负例不产出 pass。
- **5.9** 依赖 `acp-skill-package-trees`。解除：平台 3.2 合入后 `webapp-testing` 的 `scripts/with_server.py`+`references`+`examples` 逐字节落地，`python scripts/with_server.py --help` 可执行。
- **5.10** 依赖 5.9 的整树物化与 license/pin 流程。解除：5.9 通过后按 `notes/open-source-skill-packs.md` 逐个 pin commit、保留 license 头，并验证 `skills[].files`。
- **5.11** 依赖 `fd-memory-dev-domain` 与 `pack-memory-scope-runtime`。解除：两平台变更 3.x/5.x 合入后 conductor 写 shared 成功、worker 写 shared 403，按 wave 召回不混波。

## 额外 BLOCKED_EXTERNAL：pack 仓提交

`fleet-packs` 是独立 git 仓（branch `main`，`ahead 1 / behind 10`，含其他 lane 未提交改动），不在本轮“只在 paas `integrate/tide` 提交”的约束内。两个 tide pack manifest 的改动已在工作树完成并通过校验，但**未提交/未推送**：

```text
 M tide/tide-coding-fleet/manifest.json
 M tide/tide-coding-roles/manifest.json
```

解除条件：主仓 owner 授权在 `fleet-packs` 单独提交，或改为发布制品后由 registry 消费。

## 8.3 收口校验

```bash
cd /Users/chengsishi/finddata/openspec
openspec validate tide-v2-task-lease-acp-workers --strict
# Change 'tide-v2-task-lease-acp-workers' is valid（exit 0）
```

openspec 主工作树当前被其他 lane 切到 `integrate/cellmcp-deploy` 且含他 lane 未提交改动，本轮在独立 worktree `/tmp/openspec-tide-ez1`（branch `ez1`）提交本 change，避免污染他人改动；提交后回主工作树保留文件内容。

## 未解项

- 5.1 / 5.5 的 toolFace 与 effectiveMcpTools 消费面（平台变更未合入）。
- 5.4 / 5.6–5.11 的平台前置（见上）。
- `agent-runner-c` pod 是生产镜像 `sha-743d34c`，不含本分支且无 ACP 凭据；真机对照改用本机真实 `claude-code-acp`，选型偏差已在 `notes/real-machine.md` 记录。
- pack 仓提交待授权（见上）。
