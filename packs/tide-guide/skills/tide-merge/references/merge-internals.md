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
