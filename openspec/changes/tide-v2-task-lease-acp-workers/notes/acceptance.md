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
> 2026-12-11 第 3 轮（pack 真声明）后为 `tests 80 / pass 80 / fail 0`（`server/tide-topology.test.js` 11 → 15）；复跑前置与 Node ≥26 的坑见 `tasks.md` §12。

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
>
> **2026-12-11（`tide/lease-roles` @ `0b79fed55`）第 3 轮**：5.1 / 5.5 / 5.6 / 5.7 全部转 DONE，5.4 降为 PARTIAL。
> 现行分布：**36 DONE / 1 PARTIAL（5.4）/ 4 BLOCKED_EXTERNAL（5.8–5.11）**，证据与红绿证见 `tasks.md` §12。

### PARTIAL

- **5.4** 整树物化已在本树（`agent-runner/compose-acp.js:90` 接受 `{body, files?, frontmatter?}`），正例真跑通过（`node scripts/verify-tide-pack-facts.mjs` 两条 `pass: true`）；缺技能时 `agent-runner/compose-acp.js:201` 抛通用 `Error`（点名 skillPath）而非 `MISSING_SKILL` 码，负例判据尚无法按码断言。

### 已关闭的 PARTIAL（第 3 轮）

- **5.1（DONE）** 六岗 `resources.toolFace` 已写进 pack（`manifest.json:71/93/115/140/162/184`），`validate_manifest.py --paas <本树>` 与 `check_tool_names.py`（22/22）通过；发布需等 `RESOURCE_TOOL_FACES` 进 registry。
- **5.5（DONE）** `effectiveMcpTools` 消费侧在本树（`lib/pack-manifest.js:857`）；`server/tide-topology.test.js:205` 逐岗断言 effective == declared。
- **5.6（DONE）** `TOOL_FACE_RULES` + `toolFaceRules`（`agent-runner/harness/acp-config-dir.js:228/254`）按六档物化 deny 集，pack 声明的档位与之对齐（`server/tide-topology.test.js:220`）。
- **5.7（DONE）** 桥面改为按 `descriptor.toolFace` 收窄（`agent-runner/fleet-bridge-rows.js:277`），worker 只挂 `fleet`、`fleet_apply` 不可达（`scripts/test-fleet-bridge-by-role.mjs:463/476/487`）。走 `toolFace` 而非 `mcpTools['fleet']` 的理由见 `tasks.md` §12.1。

### BLOCKED_EXTERNAL 与解除条件

- **5.4**（PARTIAL，非纯阻塞）正例已可真跑；仅缺 `MISSING_SKILL` 错误码（`agent-runner/compose-acp.js:201` 抛通用 `Error`）。解除：给该 throw 挂 `code: "MISSING_SKILL"` 后补负例单测。
- **5.8** 依赖浏览器 lane 供给与 `BROWSER_NOT_WIRED` 判决（本树 `grep` 无此码，未实现）。解除：lane 可用且桥行 filter 覆盖 playwright 子集后，三岗 effectiveMcpTools 含/不含该子集；lane off 时 verifier 负例不产出 pass。
- **5.9** 依赖 `acp-skill-package-trees` 的 vendor 整树（本包当前只有 1 份内联技能、0 个 `files`）。解除：`webapp-testing` 的 `scripts/with_server.py`+`references`+`examples` 逐字节落地，`python scripts/with_server.py --help` 可执行。
- **5.10** 依赖 5.9 的整树物化与 license/pin 流程。解除：5.9 通过后按 `notes/open-source-skill-packs.md` 逐个 pin commit、保留 license 头，并验证 `skills[].files`。
- **5.11** 依赖 `fd-memory-dev-domain` 与 `pack-memory-scope-runtime`。解除：两平台变更 3.x/5.x 合入后 conductor 写 shared 成功、worker 写 shared 403，按 wave 召回不混波。

## 额外 BLOCKED_EXTERNAL：pack 仓提交

`fleet-packs` 是独立 git 仓（branch `main`，与 `origin/main` 差 `13 behind / 1 ahead`），不在本轮的提交约束内。第 3 轮只改 roles 一个文件，**未提交/未推送**：

```text
 M tide/tide-coding-roles/manifest.json      # 六岗 resources.toolFace
```

（`tide-coding-fleet/manifest.json` 的 supervisor / 0-handoff 改动在更早的轮次已落盘在本工作树，现与 HEAD 一致，`git status` 里不再出现。）

解除条件：主仓 owner 授权在 `fleet-packs` 单独提交，或改为发布制品后由 registry 消费（且需 `RESOURCE_TOOL_FACES` 已在 registry 侧生效）。

## 8.3 收口校验

```bash
cd /Users/chengsishi/finddata/openspec
openspec validate tide-v2-task-lease-acp-workers --strict
# Change 'tide-v2-task-lease-acp-workers' is valid（exit 0）
```

openspec 主工作树当前被其他 lane 切到 `integrate/cellmcp-deploy` 且含他 lane 未提交改动，本轮在独立 worktree `/tmp/openspec-tide-ez1`（branch `ez1`）提交本 change，避免污染他人改动；提交后回主工作树保留文件内容。

## 未解项

- 5.4 的 `MISSING_SKILL` 码；5.8–5.11 的平台前置（见上）。
- **pack 门版本顺序**：`validate_manifest.py` 默认 validator 是 `~/finddata/paas`（老 checkout，只认 `serving.toolFace`），在它上面六岗 `resources.toolFace` 判红（`unknown dimension 'toolFace'`）。本轮 `--paas` 指到 `paas-tide-lease-wt` 才绿，所以该 pack 须等 `RESOURCE_TOOL_FACES`（`lib/pack-manifest.js:629`）进 registry 后再发布。
- `agent-runner-c` pod 是生产镜像 `sha-743d34c`，不含本分支且无 ACP 凭据；真机对照改用本机真实 `claude-code-acp`，选型偏差已在 `notes/real-machine.md` 记录。
- pack 仓提交待授权（见上）。
