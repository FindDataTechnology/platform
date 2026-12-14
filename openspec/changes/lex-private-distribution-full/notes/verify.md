# Verify gate evidence — lex-private-distribution-full (bl-lex-private-distribution-full--verify)

verdict: blocked

- 角色: tide-verifier（只产证据；不改代码、不合并、不勾任务）
- 本轮时间: 2026-12-14T14:38:43Z
- 基线: `382b77f460fb84fccca672a0c00a6616283ce02e`；HEAD: `020c7fa5fd07356acff9f6ccfbc240389a08204b`
- 完整逐条证据与复跑命令: `openspec/changes/lex-private-distribution-full/notes/verify-20261214-223843.md`

## 判据与结果

| 检查 | 结果 | 真实读数 |
|---|---|---|
| CI（公开仓，指定命令） | no-run | `gh run list --repo FindDataTechnology/platform --commit 382b77f46... --limit 5 --json headSha,conclusion,status,databaseId` → `[]`；交付 sha `020c7fa5f` 亦 `[]`；`git ls-remote --heads git@github.com:FindDataTechnology/platform.git refs/heads/drive/lex-private-distribution-full` → 无输出 |
| acceptance（逐任务真判点） | 2 PASS / 2 FAIL / 8 BLOCKED | 0.1、0.4 取证在册；3.1 `ci-guards.sh:98-102` 同行 `_FILE` 豁免盖住字面量密钥 → 假绿 PASS（应为 FAIL，EXIT=0）；5.2 四份 delta 自述未交付且 `reports/5.2-acceptance.md` 不存在；0.2/0.3/1.1/1.2/2.1/3.2/4.1/5.1 环境门不可解 |
| openspec strict | pass | `openspec validate lex-private-distribution-full --strict` → valid + INFO skip_specs，EXIT=0（只证结构） |
| 本机套件（辅助，非 CI） | pass | `run-offline-tests.sh` → suites=10 failed=0 tests=253；`run-offline-shell-tests.sh` → shell_suites=4 failed=0 assertions=42 |
| 核心流程（ego-browser / 真登录态） | blocked(no-run-target) | 8080/8081 curl `http=000`、docker absent、无 bundle 实物；proposal.md:52 禁止云端替代隔离实测 |
| 任务勾选 | 10 未勾 / 2 已勾 | `grep -c '^- \[ \]' tasks.md` → 10；`'^- \[x\]'` → 2 |

## 关键判红

- **3.1 FAIL**：`ci-guards.sh:98-102` 整行 `grep -vE "_FILE|..."` 过滤；含字面量 `literalpass123` 与 `OTHER_PASSWORD_FILE` 同行的 compose 被判 `[guard] PASSED`（EXIT=0）。
- **5.2 FAIL**：`5.2-spec-deltas/lex-model-assets.delta.md:5`、`lex-private-distribution.delta.md:5`、`lex-mcp-surface.delta.md:5`、`fd-find-data-business-mcp.delta.md:5` 均写「未交付/未执行」，与任务判据「注记更新为已交付」相反。
- **1.1 闸对真实台账真红**：`LINEAGE_VERDICT_NOT_PASS` + `AB_EVAL_REPORT_MISSING` + `QUANT_MANIFEST_MISSING`（EXIT=1）。
- **4.1 NO-GO**：真实样本 gate → `blocker_count=28`、`verdict=NO-GO`（EXIT=1）。

## 结论

- 不是「CI 红」，是**没有任何 CI 跑过这套交付物**（基线/交付 sha 均无 GitHub Actions run，远端无本分支）。叠加 3.1 真判点假绿与 5.2 注记相反，按完成判据判 **blocked**；change 保持 ready，不进 merged、不归档。
- 解除条件：①分支推公开仓并有覆盖 offline-deliverables 的绿 CI run；②修 `ci-guards.sh` 同行密钥假绿并复跑变红转绿；③5.2 注记按实测交付状态对齐（当前不能写「已交付」）；④0.2/0.3/1.x/2.1/3.x/4.1/5.1 环境门解除并真机实测。
- 未改代码、未勾任务、未 commit；本轮只写 `notes/verify-20261214-223843.md` 与本文件；探测产生的仓根 `notes/0.3-resource-and-box-check.md` 已清除。
