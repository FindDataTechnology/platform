# VERIFY · bl-acp-harness-execute-rollout（2026-12-15 第 17 轮实施岗重派复核）

波次 `backlog-1797287551573-cy7o8t` · 基线 `1aca647e3`（= 本卡交付提交）· 分支 `drive/acp-harness-ex` · HEAD `1aca647e3`

## verdict: block（同因未解除：codex blocker 修复仍未入提交 + CI no-run）

## ① 交付提交内容核实（本轮新证）

`git show --stat 1aca647e3` → 交付提交只含 **11 个 notes 文件**（openspec/changes/acp-harness-execute-rollout/），
**不含 `lib/harness-catalog.json`**。第 16 轮点名的白名单缺口未解除：`.json` 数据孪生不在白名单，
tide 收编只带了 notes。HEAD 上 codex 条仍为 `verified.blocker: null`。

- **红（HEAD 干净树）**：`git archive HEAD` 提取 + symlink node_modules → `node --test lib/harness-catalog.test.js`
  → **13/14 fail**，红在本卡自己 4.2 加的不变量：`catalog satisfies its own invariants`
  （codex execute 已声明但 blocker 为空）。
- **绿（工作树）**：同一测试 **14/14 pass**（工作树里有 blocker 说明那一行）。

## ② CI no-run（环境门，本轮亲查）

- `gh run list --repo FindDataTechnology/platform --commit 1aca647e39365a3b2a45e982dd63f66e7b6c4c09 --limit 5` → `[]`
- `git ls-remote --heads github.com/FindDataTechnology/platform | grep drive/acp-harness-ex` → 0 命中（分支未推 GitHub）
- 5.3 的「CI 绿」判据本机不可验，保持未勾。

## ③ 全量单文件回归（本轮亲跑，工作树真实输出）

| 命令 | 结果 |
|---|---|
| `node --test lib/harness-catalog.test.js` | 14/14 pass rc=0 |
| `git archive HEAD` 干净树同测试 | 13/14 fail（codex blocker） |
| `node --test lib/harness-catalog-modules.test.js` | 7/7 pass rc=0 |
| `node --test scripts/test-harness-hosted-here.mjs` | 18/18 pass rc=0 |
| `node --test scripts/test-harness-materialize.mjs` | 19/19 pass rc=0 |
| `node --test test/acp-usage-model.test.mjs` | 6/6 pass rc=0 |
| `node --test scripts/test-skill-router.mjs` | 14/14 pass rc=0 |
| `node scripts/test-harness-verification-pin.mjs` | 1 pass / 1 skip（skip 具名：本树无 rig 报告） |
| `openspec validate acp-harness-execute-rollout --strict` | `Change 'acp-harness-execute-rollout' is valid` rc=0 |

## ④ 解除条件（调度面，实施岗不可自解）

1. **codex blocker 入提交**：把 `lib/harness-catalog.json` 纳入本卡白名单（或主理人直接收编该 1 行），
   之后 `git archive HEAD` 干净树复跑 `lib/harness-catalog.test.js` 应 14/14。
2. **CI**：分支推公开仓或该 tip 出现 GitHub run，CI 绿。
3. 两者齐 + qwen/gemini/opencode 环境门收口后，主理人合并 → `openspec archive`。

## ⑤ 任务/文件状态

- 未改任何白名单内代码文件（tasks 1–4 交付全绿且已勾）；未造 diff、未重写实施。
- tasks.md 勾选维持：1.1–4.3 `[x]`，5.1/5.2 `[~]`，5.3 `[ ]` 未勾，F1–F5 未勾。
- 5.3 与环境门项保持 BLOCKED(needs-environment)；本文件为本轮唯一新增产物。
- 工作树另有他波痕迹：`.facet-acp-sessions.json`（会话台账）与本卡无关，不认领不还原。
