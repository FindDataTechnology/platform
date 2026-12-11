# 实施环境事实与坑位（2026-12-11）

## 1. `validate_manifest.py --paas` 必须指向**当前代码的检出**

finddata-40 实测（2026-12-11，equip-tide-proposer-recon 落库时）：`resources.toolFace` 维度是在 `acp-readonly-role-tool-face` 才进 JS 校验器的。把 `--paas` 指向陈旧检出（当次是 `~/finddata/paas` 停在 `21055fdfd`）会把六岗的 `resources.toolFace` 误报为「unknown dimension」。

**纪律**：validator 的 `--paas` 指向派发用的 worktree（如 `paas-tide-plugin-wt` 或本 change 的专用树），指向工作区主树前先 `git -C <主树> log --oneline -1` 确认它不落后。

## 2. fleet-packs 基线：main 已越过 pack-v2

本 change 立账时（b5，2026-12-11 17:0x）fleet-packs 状态：

- `tide/pack-v2` 2950430（40 落库的侦察三技能 + 六岗 toolFace）**不是** origin/main 的祖先；
- `origin/main` = ffa16fc，在其上另有 9953d3d（四语发布门）与 db90d78（reviewer 三维审 redesign）；
- origin/main 的 `tide-coding-roles/manifest.json` skills = `tide-openspec-workflow` / `ponytail-review` / `ocr-code-review-delegate`，**不含**侦察三技能。

**纪律**：本 change 的 manifest 追加（skills[] +1 `tide-product-blueprint`、proposer resources.skills +1、persona 前置句）SHALL 落在以 origin/main 为基线的分支上；若侦察三技能（2950430）尚未 rebase 到 main，先等 40 完成 rebase 再起 worktree，否则追加条目会落在孤儿分支。

## 3. 与在途 change 的 files 级冲突矩阵

| change | fleet-packs 改面 | paas-tide 改面 | 冲突策略 |
|---|---|---|---|
| 本 change | `tide/tide-coding-roles/manifest.json`（skills[]/resources/persona） | 仅 openspec 工件 | — |
| equip-tide-proposer-recon（已落 pack-v2） | 同文件 skills[] | 无 | 先落者入库，本 change 在其 HEAD 追加（零重叠） |
| platform-blueprint-catalog（已归档；pack 侧 payload 记录非真源） | 同文件 skills[] | 无 | 同上；tide-platform-map 以 40 的 main 版本为准 |
| equip-tide-implementer-knowledge | 同文件 skills[]（+3 implementer 技能） | `scripts/check-skill-pointer-validity.mjs` | 与本 change 同文件——若两者同时派发，串行（建议本 change 先落，指针闸直接复用） |

## 4. 指针检查的可复用件

`equip-tide-implementer-knowledge` 的 tasks 2.1 定义了 `scripts/check-skill-pointer-validity.mjs`。若它先落，本 change 3.1 直接复用并把自己的技能纳入扫描；若本 change 先落，用独立 grep 兜底并在其 tasks 2.2 中登记替换。
