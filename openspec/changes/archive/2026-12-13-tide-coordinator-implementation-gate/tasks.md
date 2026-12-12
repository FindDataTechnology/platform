# 任务：tide-coordinator-implementation-gate

- [x] 1.1 判据函数：给定一个提交范围，分类每个提交（lane-worker（有 tide(taskId) 标记）/ coordinator-override（body 带理由）/ orphan（源码改动且两者皆无）） — **verify**: 单测三类各一例 + 一个 mixed range
  - 落地：`scripts/probe-role-dispatch-compliance.mjs` 第二维度，纯函数 `isSourcePath` / `laneTaskIdOf` / `overrideReasonOfMessage` / `overrideAssertedInMessage` / `classifyCommit` / `classifyRange` / `parseGitLog` / `readCommits`（全部 export，无 git、无 fs 依赖的那一半可单测）。
  - 边界（照提案「判据面必须覆盖源码」）：`openspec/` + `docs/` + `*.md` 归 `docs-only`，**永不 orphan**；merge（>1 parent）不进判据面，手解冲突触碰的源码进 `mergeSourceEdits`（列出、不判红——合并是协调者本职）；空范围 = `unknown`，不是绿。
  - 验证：`node --test openspec/changes/tide-coordinator-implementation-gate/tests/commit-classification.test.mjs` → **15/15 pass**（三类各一例 + mixed range + docs 面 + merge 面 + 空范围 unknown + 无理由 override 仍 orphan + 真 git 边界）。

- [x] 1.2 CLI 面：扫本轮提交，orphan 列名 exit 1、override 列出不阻塞 exit 0、无 orphan exit 0 — **verify**: 对今晚的提交范围跑：应列出六次手修的 commit（作为负例基线）
  - 入口：`node scripts/probe-role-dispatch-compliance.mjs --since <ref> [--head <ref>] [--repo <path>] [--json]`（`--since` 选中第二维度；不带它仍是原来的台账维度，CLI 与退出码不变）。
  - 验证（今晚负例基线）：`node scripts/probe-role-dispatch-compliance.mjs --since 81f359037~20 --head 81f359037`
    → **exit 1**，`lane-worker 0 · override 0 · orphan 11 · docs-only 9 · merge 6（其中 2 个手解冲突触碰源码）`。
    业务六次手修里本窗口覆盖 4 条：`99786675b`（paused 前置门 kernel work.js + restaff resumeJob 同提交）、`57fc37886`（not_applicable 三联动）、`4d63b55eb`/`b54a2b894`/`0be17687e`（codeOrigin）；ESM require 修复与 `ddb619ee2` date-only 判据不在该窗口内（`git log 81f359037~20..81f359037 -- '*story-verdict*'` 为空）。
  - 三态退出码已由单测钉住：orphan ⇒ 1 并点名 sha，override ⇒ 0 且仍列出理由，docs-only/无 orphan ⇒ 0，空范围 ⇒ 2。

- [ ] 1.2b 登记 chain-probes.json（fd-infra-deploy 仓）——**跨仓项，单列**：本簇文件白名单不含该仓，未改。

- [ ] 1.3 接入 pre-push（或 launchd 20min 读者）：orphan 在 push 时告警（不阻塞推送——推送阻塞会激励 SKIP 绕过）；launchd 版本红则进 hygiene 红项 — **verify**: 推一个带 orphan 的测试分支看告警文本

- [ ] 1.4 openspec validate --strict + 归档 — **verify**: 退出码 0

## 注意

- **不要做成阻塞推送**：今晚的教训是「阻塞即激励绕过」（SKIP_LINT_HOOK 已有先例）。可见 + 点名 + 进红项台账足够。
- 判据面必须覆盖「源码」，不是「所有提交」——openspec/docs/快照类提交天然是协调者的。

## 实现注记（本簇）

- **CLI 文件名偏差**：1.2 写的是 `probe-coordinator-implementation.mjs`，但**提案 Impact 自己写的是**「`scripts/probe-role-dispatch-compliance.mjs`（第二维度）」，且本簇文件白名单只含这支探针（硬约束①：白名单外一律不改）。故第二维度做进同一支探针，以 `--since` 选择；输出头 `probe: "coordinator-implementation"` 保持可辨识。若要字面文件名，需把 `scripts/probe-coordinator-implementation.mjs` 加进白名单（一支十几行的转发壳即可），由调度岗定。
- **已知盲区（本版故意不判）**：① merge 手解冲突（列 `mergeSourceEdits`，不判红）；② `openspec/**/tests/*.mjs` 这类「在 openspec 树里的代码」按前缀算 docs——与提案「openspec 类天然是协调者的」一致，后续要收紧得先改提案口径。③ 单行 boundary：`--since X` 判的是 `X..HEAD`，要判到某个具体提交需同时给 `--head`。
