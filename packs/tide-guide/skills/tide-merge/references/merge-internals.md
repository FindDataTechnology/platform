# 合并准入与对账语义（agent 用）

`SKILL.md` 给人「能不能合、敲哪条命令」；这一份是判定函数、放行条件与错误码。

## 合并准入：`assertMergeAllowed`

`server/tide-gate.js`：

```js
assertMergeAllowed({ gate, runtimePreset = "conductor", allowEnvGatedPending = false })
```

按顺序判三件事：

1. `runtimePreset !== "conductor"` → `{ ok:false, code:"MERGE_REQUIRES_CONDUCTOR" }`。
   **只有 conductor 角色能合**；worker / gate / review 任何其它 preset 调用都被拒。
2. `gate.verdict === "env_gated_pending"`：
   - 没有 `allowEnvGatedPending` → `MERGE_GATE_ENV_GATED_PENDING`，`pending` 里点名未验的环境任务。
   - 有放行但 `checks` 里仍有非 pass → `MERGE_GATE_NOT_PASS`（codeable 其实没验完）。
   - 两者都过 → `{ ok:true, code:"MERGE_ALLOWED_ENV_GATED_PENDING" }`，**只推进 codeable，不把环境任务记成 pass**（`envGatedPending` 仍留在台账里等设备轮）。
3. 其它情况：`gate.verdict !== "pass"` → `MERGE_GATE_NOT_PASS`，`missing` 取 `gate.missing`（缺省四项全列）；`pass` 但 `checks` 有非 pass → 同样拒。

对外只有 `mergeTask()`（conductor 车道）用它：拒绝发生在调用 merge 函数**之前**，所以「被拒」不会留下半个合并。

## gate 四态与合并准入

| verdict | `assertMergeAllowed` 默认 | 人话 |
|---|---|---|
| `pass` | 允许 | 四项检查全过，可以合 |
| `block` | `MERGE_GATE_NOT_PASS` | 某项明确没过 |
| `unknown` | `MERGE_GATE_NOT_PASS` | 判不出，永不算 pass |
| `env_gated_pending` | `MERGE_GATE_ENV_GATED_PENDING`（conductor 显式 `allowEnvGatedPending` 才放行） | codeable 全过，环境尾巴没验 |

四项检查：`file-whitelist` / `ci` / `acceptance` / `openspec`。

## 对账：产物与台账

- `gate.evidence.changedFiles`：gate 记的改动文件清单。**它在最后一条 `task.gate` 事件的 `detail` 里**（`tide show <id> --json` 的 `task.gate` 常常是缺省的——台账行不存 gate 列），与 worker 分支的实际 diff 逐个对，数量与路径都要对上。
- `deliverable`：任务卡的交付声明。`required` 而产物缺失 = 没交付；`optional` 缺失不阻断，但要在报告里说清。
- 波次台账 `wave_ledger.status`（`open` / `closed`）与任务卡 `task_ledger.status`（`done` / `ready` / `blocked` / `failed` / `offered` / `claimed` / `leased` / `running`）是两层账：波次 `closed` 只说明这一轮跑完了，`done` + gate `pass` 才是这张卡成了。

## 跨仓成对：`evaluateCrossRepoPairing`

成对派发的子卡共享一个 `pairId`，每仓一张。判定（`server/tide-gate.js`）：

| 情形 | verdict | 后果 |
|---|---|---|
| 只有一仓（`repos.length <= 1`） | `single_repo` | 按单仓处理 |
| 全仓落地 | `paired` | 可以合 |
| 一仓都没落 | `pending`（`no_repo_landed`） | 继续等 |
| 部分落地 | `blocked`（`unpaired_cross_repo`） | **永不算 done**；补齐另一仓再算完 |

`status --json` 的 `pairing[]` 就是这张表的运行时投影：`{ pairId, changeId, repos, landed, missing, verdict, reason, ok, children }`。

## 错误码速查

| code | 出现处 | 人该做什么 |
|---|---|---|
| `MERGE_REQUIRES_CONDUCTOR` | 非 conductor 调合并 | 换 conductor 车道；worker 不能自己合 |
| `MERGE_GATE_NOT_PASS` | verdict 非 pass / 有非 pass 检查 | 别合，回 `tide ask` 或重派 |
| `MERGE_GATE_ENV_GATED_PENDING` | 环境尾巴没验且未放行 | 跑设备轮，或由 conductor 显式放行 codeable |
| `TIDE_MERGE_FN_REQUIRED` | 调用方没给 merge 函数 | 代码缺陷，不是台账问题 |
| `unpaired_cross_repo` | 成对派发单边落地 | 补齐另一仓 |

## 收尾合并操作手册（正文骨架的完整版；SKILL.md 行预算收缩后迁入）

### 0. 合并前先跑 tide admit
```bash
tide admit --change <changeId>      # 读台账三证据给 verdict；--json 给结构化面
```
- **exit 0 才可合**：implement done 且 gate pass、review pass、verify pass（或环境尾巴待验）三段齐。
- **exit 1 不可合**：`缺失:` 点名哪张卡哪段没过（如 `bl-x--2.1:review`）——停下 `tide ask <id> "补证据"` 补完再跑，**不许口头放行**。
- **exit 2**：用法错、台账读不到或留痕写不进（含该 change 无任务行）；都不算过。
```text
$ tide admit --change facet-components
tide admit: facet-components — 可合（波次 backlog-…）
  implement facet-components--1.1  status=done gate=pass
  缺失: （无）
```
每次求值都在实现卡上留一条 `task.merge_admission` 事件：合并前问过谁、缺什么，台账里有据。

### 0.5 主理人回合：合入派给 steward
admit exit 0 之后，合并是 **tide-steward 岗位的回合**，不是协调者会话里的手工动作：
```bash
tide dispatch --changes <changeId> --role steward --repo <repo> --cwd <worktree> \
  --note "admit: 三段齐（<admit 输出摘要>）"
```
steward 在 worktree 里 cherry-pick / fast-forward worker 分支 → `openspec validate <id> --strict && openspec archive <id>` → 回推基线分支。`tasks.yaml` 分卡的合并回合见 5.1 的 merge 占位卡。`--role steward` 的 claim role 落 `tide-steward`。

### 2. 对账：产物和台账对上
- `tide show <taskId> --json` 最后一条 `task.gate` 的 `evidence.changedFiles` 跟 worker 分支逐一对——台账说 8 个文件，分支上就得是 8 个。
- `deliverable` 是 required 而产物缺失 = 没交付：回 tide-ask，别用合并掩盖。波次 `closed` 与任务 `done`+gate `pass` 是两层账。

### 3. 合并分支（steward 回合内执行）
```bash
git -C <worktree> status --porcelain   # 先看有没有别人的在途改动
git -C <worktree> add <你改的每个文件>   # 逐条列，别用 -A
git -C <repo> checkout <基线分支> && git -C <repo> merge --no-ff <worker-branch>
```
四条 git 纪律（都是踩过的）：
1. 只 `git add` 自己的文件，禁止 `git add -A`——并行会话常在树上留别的 change 的半成品。
2. 合并前先 `git status`：同仓多会话在跑时，确认这次 merge 不覆盖别人的提交。
3. push 被拒不 `reset`：先 `git fetch`，确认远端已含并行提交再 rebase；**绝不 `git reset --hard`**。
4. 不在共享主树上派、也不在主树上合；合并回主树前先确认主树干净。

### 4. 同步远端、收尾
```bash
git -C <repo> push origin <基线分支> && git -C <repo> log --oneline -3
openspec validate <change-id> --strict && openspec archive <change-id>
```
- 多仓派发的要每仓都推——单边落地在 gate 里就是 blocked。
- 归档前备份 `openspec/changes/<id>/specs/`；波次里还有 blocked / unknown 的卡，别合完一张就宣布整波完成。
- 失败：gate 不是 pass 就别合；git 冲突回 worktree 解；push 被拒按纪律 3。
