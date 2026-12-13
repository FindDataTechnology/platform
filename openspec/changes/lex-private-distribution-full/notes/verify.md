# Verify gate evidence — lex-private-distribution-full (bl-lex-private-distribution-full--verify)

verdict: blocked

- 角色: tide-verifier（只产证据；不改代码、不合并、不勾任务）
- 时间: 2026-12-13 00:11 CST
- 基线: 卡面 `3a6976f0c75fcaad7d60c7d048d6b1d57e0e4749`，运行中分支前进到
  `8c8bee2cddbac6439dd13fc9936771c6c38931e4`（台账行 base_sha）；两者之间本 change 目录零差异
- 完整逐条证据与复跑命令: `openspec/changes/lex-private-distribution-full/notes/verify-20261213-001131.md`

## 判据与结果

| 检查 | 结果 | 真实读数 |
|---|---|---|
| CI（公开仓） | no-run | `gh run list --repo FindDataTechnology/platform --commit 3a6976f0c…` → `[]`；同命令对 `8c8bee2cd…` → `[]`；`gh api .../commits/<sha>` 两个 sha 均 422 No commit found；`git ls-remote github` 无 `drive/lex-private-di`；19 条 workflow 无一引用 `offline-deliverables/` |
| acceptance（逐任务真判点） | 1 pass / 1 fail / 9 blocked | 0.1 台账在册且被 1.1 闸真实消费（PASS）；5.2 判据为「注记已交付」而 4 份 delta 自述未交付（FAIL）；0.2/0.3/1.1/1.2/2.1/3.1/3.2/4.1/5.1 九项环境门本机不可达（BLOCKED） |
| openspec strict | pass | `openspec validate lex-private-distribution-full --strict` → valid + INFO skip_specs，EXIT=0（只证结构合法，不证交付） |
| 离线套件（本机真跑，非 CI 判据） | pass | `run-offline-tests.sh` → suites=10 failed=0 tests=214；`run-offline-shell-tests.sh` → shell_suites=3 failed=0 assertions=23 |
| 核心流程（浏览器 / 真登录态） | blocked(no-run-target) | 无 docker/daemon、无 bundle 实物；8080/8081 的 lex 端点 `curl` 返回 000；本机只有 tide harness 与 pg/redis；proposal:52 禁止用云端代替隔离实测 |
| 任务勾选 | 10 未勾 / 2 已勾 | `grep -c '^- \[ \]' tasks.md` → 10；`'^- \[x\]'` → 2（0.1 / 0.4） |

## 关键判红

- **5.2 FAIL**：`5.2-spec-deltas/lex-model-assets.delta.md:5`、`lex-private-distribution.delta.md:5`、
  `lex-mcp-surface.delta.md:5`、`fd-find-data-business-mcp.delta.md:5` 四处均写明未交付 / 未执行，
  与「边界注记更新为已交付」正相反；`reports/5.2-acceptance.md` 不存在（`reports/` 被 `.gitignore:171` 忽略）。
- **1.1 闸对真实台账真红**：`LINEAGE_VERDICT_NOT_PASS` + `AB_EVAL_REPORT_MISSING`（EXIT=1）；
  加 `--require-artifacts` 再添两条 `QUANT_ARTIFACT_MISSING`。
- **5.1 冒烟**：核心 0/9、通道 1/3、基础设施 0/6、安全 0/4；`SMK-19` FAIL——本机外网可达，环境非隔离。

## 结论

- 不是「CI 红」，是**没有任何 CI 会跑这套交付物**（基线 sha 从未推上 GitHub，19 条 workflow 零覆盖）。
- 按岗位完成判据（CI 绿 + acceptance 打到真实判点）不成立 ⇒ 本卡 block，change 保持 ready，不进 merged、不归档。
- 自锁点需拍板：不推 GitHub 就没有 CI，没有 CI 就判不出通过。要么给「台账 + 离线 kit」型 change
  另立完成口径（CI 跑 `run-offline-tests.sh` 即算 CI 门），要么先推分支并补一条覆盖 `offline-deliverables/` 的 workflow。
- 未改代码、未勾任务、未 commit；本轮只写本文件与 `notes/verify-20261213-001131.md`；探测产生的仓根 `notes/` 已清除。
