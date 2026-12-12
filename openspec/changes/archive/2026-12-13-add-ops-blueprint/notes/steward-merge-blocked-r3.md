# steward merge BLOCKED — add-ops-blueprint（第 3 轮）

日期：2026-12-13
角色：tide-steward（主理人 · 合并岗）

## 结论

合并未执行。同因第三次被拦（round 1 / round 2 / round 3）：工作树存在大量与本卡无关的未提交改动，卡片脚本的 clean guard 在 merge 之前以 exit 3 停止。

## 门（admit）状态：通过，且证据不过期

`node scripts/tide.mjs admit --change add-ops-blueprint --json` → `ok: true`, `missing: []`

- implement `bl-add-ops-blueprint--1.1` — status=done gate=pass
- review `bl-add-ops-blueprint--2.1` — verdict=pass
- verify `bl-add-ops-blueprint--3.1` — verdict=pass gate=pass
- verifySource: verify-row；envGatedPending: []；未使用 own-row 例外

## 拦路者（与 add-ops-blueprint 无关，非本岗清理对象）

`git -C <repo> status --porcelain` 非空，主要有：

- 已跟踪被修改：`.facet-acp-sessions.json`、`facet/tide-human-board.test.mjs`
- 未跟踪目录：`facet/cli/dsh-profile/`、`lib/resources/`、`lib/scripts/`
- 未跟踪文件：`scripts/test-role-product-probe.mjs`
- 约 246 份散落在各 change 的 `notes/verify-*.md`（add-human-tide-board、tide-portable-onboarding、acp-harness-execute-rollout 等十余个 change）

硬规则禁止本岗 `git add -A` / `git reset --hard` 清理或搭车合并它们；只允许改 `openspec/changes/add-ops-blueprint/`。

## 解除条件

1. 上述改动的归属方提交或移走，使 `git -C <repo> status --porcelain` 输出为空；
2. 重跑本合并卡（admit 证据已绿且仍然有效，无需重派实施/审核/验证）。

## 本回合未做

merge / validate --strict / archive / push / review-state —— 均未触碰（clean guard 先于 merge 停止）。
