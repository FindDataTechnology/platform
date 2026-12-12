# steward merge — add-ops-blueprint 第 2 轮：BLOCKED(pre_existing_dirt)

- 时间：2026-12-13（续跑第 2 轮）
- 仓库/worktree：<repo>（branch=integrate/tide，基线 214e705fa）
- 卡片：bl-add-ops-blueprint--merge（kind=review, role=tide-steward）

## 结果

- **admit 读面已过**（真实输出，exit 0）：`ok: true`、`missing: []`；
  implement 1.1 done/gate=pass；review 2.1 verdict=pass；verify 3.1 verdict=pass/gate=pass（envGatedPending=false）。
  未使用 own-row 例外。
- **2/8 工作树洁净闸拦下 → STOP(pre_existing_dirt)，exit 3。** 合并、strict、archive、push 均未执行。

## 门外的脏改动（不是本卡的文件，硬规则禁止我清理）

`git status --porcelain | wc -l` = 251 项，其中：

- 已跟踪文件被修改（归属方须先处置）：
  - `M .facet-acp-sessions.json`
  - `M facet/tide-human-board.test.mjs`
- 未跟踪目录/文件（非本卡）：
  - `facet/cli/dsh-profile/`、`lib/resources/`、`lib/scripts/`、`scripts/test-role-product-probe.mjs`
  - 大量 `openspec/changes/<其它 change>/notes/verify-*.md`（246 项集中在 openspec/changes 下）
  - 注意：本目录 `notes/` 下也有 17 份他人写的 verify-*.md 未跟踪，同样不是本卡产物。

## 解除条件

改动归属方把上述改动提交或移走后，`git -C <repo> status --porcelain` 为空，
原样重跑卡片固定命令即可——admit 证据仍然有效，无需重跑上游卡。

## 复跑命令

```bash
node <repo>/scripts/tide.mjs admit --change add-ops-blueprint --db ~/.facet/tide.db
git -C <repo> status --porcelain   # 期望：空
```

风险：脏改动若长期不清，本合并卡会在同一道门上反复空转（本次是第 2 轮同因被拦）。
