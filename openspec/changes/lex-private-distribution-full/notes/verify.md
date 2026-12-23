# Verify gate evidence — lex-private-distribution-full (bl-lex-private-distribution-full--verify)

verdict: blocked

- 角色: tide-verifier（只产证据；不改代码、不合并、不勾任务）
- 本轮时间: 2026-12-23T15:45:46+08:00（2026-12-23T07:45:46Z）；波次 backlog-1798011009705-a4m6hh；卡 id `bl-lex-private-distribution-full--verify`
- 基线: `b7bd7e711b5029085e0e820b1e6a65fae6a24070`；交付 HEAD: `ed03b4e42c511b8c53265ed99d826b467186eb06`（相对基线 1 提交 / 2 文件 +31 −24：`3.1-fullstack-bundle/scripts/ci-guards.sh`、`3.2-upgrade-drill/scripts/compare-audit.py`）
- 完整逐条证据与复跑命令: `openspec/changes/lex-private-distribution-full/notes/verify-20261223-154546.md`
- 上轮（第 3 轮）复核：CI `[]`（no-run）；`test_render_report` FAILED(failures=2)、`test_convergence_gate` FAILED(failures=3, errors=1)、`run-offline-tests.sh` `suites=10 failed=2 tests=351` EXIT=1；见 `notes/verify-20261223-113728.md`。

## 判据与结果

| 检查 | 结果 | 真实读数 |
|---|---|---|
| CI（公开仓，指定命令） | no-run | `gh run list --repo FindDataTechnology/platform --commit b7bd7e711b5029085e0e820b1e6a65fae6a24070 --limit 5 --json headSha,conclusion,status,databaseId` → `[]`（EXIT=0，无 run id）；HEAD `ed03b4e42c` / 分支 `drive/lex-private-distribution-full` 同样 `[]`；`git ls-remote github 'refs/heads/drive/lex-private-distribution-full'` 无输出；`gh api .../branches/drive/lex-private-distribution-full` → `Branch not found`（404）；tide-regate 分支点回退快照 `0d245bd2a` 亦无 run |
| acceptance（本轮交付新增判点） | **FAIL** | 本轮 `compare-audit.py` 的收紧口径与钉测断言文案不一致：`python3 -m unittest tests.test_compare_audit` → `Ran 19 tests / FAILED (failures=1)` EXIT=1，`test_ignoring_count_and_checksum_together_is_input_error` 断言 `assertIn("不能同时排除")`，实际异常文案 `ignore 不能排除校验和（content_checksum/config_hash）：…`（`tests/test_compare_audit.py:93` vs `scripts/compare-audit.py:77`）；`run-offline-tests.sh` 因此 `suites=10 failed=1 tests=371` EXIT=1。上轮真红已修：`test_render_report` 23 测 OK、`test_convergence_gate` 54 测 OK |
| acceptance（逐任务真判点） | 0.1 PASS / 3.2·4.1 FAIL / 6 BLOCKED（0.2 0.3 1.1 1.2 2.1 5.2）；3.1·5.1 kit 判点 PASS 但安装/整机环境 BLOCKED | 0.1 台账在册 gate-verdict=fail；1.1 真实台账闸红（`LINEAGE_VERDICT_NOT_PASS` / `AB_EVAL_REPORT_MISSING` / `QUANT_MANIFEST_MISSING`）EXIT=1；1.2 空分数 → 输入错误 exit 2（未测）；2.1 缺权重 EXIT=1 / 缺候选 EXIT=2；3.1 manifest good 0 / bad 1、guards clean 0 / cloud-dep 1、render-report 好样本 0；3.2 compare 同 0 / 异 1 / 空 2、render 好样本 0 / rollback pass + **新增测试 FAILED(1)**；4.1 真实样本 NO-GO blockers=28 EXIT=1；5.1 坏包 `--bad-package` 真跑 PASS=1 FAIL=6 BLOCKED=15（SMK-12 PASS）；5.2 delta 仍写未交付且 change 根 `reports/` 不存在 |
| openspec strict | pass | `openspec validate lex-private-distribution-full --strict` → valid + INFO skip_specs，EXIT=0（只证结构） |
| 本机套件（辅助，非 CI） | fail（单测）/ pass（shell） | `run-offline-tests.sh` → `suites=10 failed=1 tests=371` EXIT=1；`run-offline-shell-tests.sh` → `shell_suites=7 failed=0 assertions=95` EXIT=0；`3.1 test_ci_guards.sh` 14/14、`3.2 test_upgrade_drill.sh` 10/10、`5.1 test_offline_package.sh` 28/28 |
| 核心流程（ego-browser / 真登录态） | blocked(no-run-target) | `command -v ego-browser` 仅 `~/.local/bin/ego-browser`（不在 PATH）；app 主进程不可启动（`nice(5) failed: operation not permitted`，`kLSNoExecutableErr`）→ `Failed to start ego lite`；`127.0.0.1:8080` 返回 404 且服务的是别的仓（`web/dist/index.html` 缺失，来自 `paas-tide-drive-facet-own-repo-wt`），8081/8083/9000/9090 全 refused；无本 change 可测目标，不产出录屏截图 |
| 任务勾选 | 10 未勾 / 2 已勾 | 0.2/0.3/1.1/1.2/2.1/3.1/3.2/4.1/5.1/5.2 全部未勾，与 BLOCKED/FAIL 事实一致 |

## 结论

- 完成判据「CI 绿 + acceptance 打到真实判点」**不同时成立**：指定 commit 零 CI run；本轮交付把上轮 7 条真红收成 1 条真红（`test_compare_audit` 断言文案不一致），离线段套件仍 exit 1；10 项环境门任务真判点未过。判 **blocked / block**；change 保持 ready，不进 merged、不归档。
- 红灯复现命令：
  - `cd openspec/changes/lex-private-distribution-full/offline-deliverables/3.2-upgrade-drill && python3 -m unittest tests.test_compare_audit -v` → `FAILED (failures=1)` EXIT=1；失败断言 `AssertionError: '不能同时排除' not found in 'ignore 不能排除校验和…'`
  - `bash openspec/changes/lex-private-distribution-full/offline-deliverables/run-offline-tests.sh` → `suites=10 failed=1 tests=371` EXIT=1
  - `gh run list --repo FindDataTechnology/platform --commit b7bd7e711b5029085e0e820b1e6a65fae6a24070 --limit 5 --json headSha,conclusion,status,databaseId` → `[]`（no-run）
- 解除条件：① 统一 `compare-audit.py:77` 异常文案与 `tests/test_compare_audit.py:93` 断言（或改测试为语义断言），使 `run-offline-tests.sh` 回到 `failed=0`；② 交付分支推公开仓取得覆盖本 change 的绿 run（run id + headSha）；③ 80GB+ GPU、box 凭据、Qwen3-Embedding-0.6B 权重、docker 隔离环境、N 版客户实例、wire 会签逐项解除后真机实测；④ 5.2 主 spec 注记随交付同步。
- 未改功能代码、未勾任务、未 commit、未动生产 tag；0.3 / 5.1 探针生成的临时 `notes/`、`reports/` 已清除；仅新增本文件、逐条证据文件与 tide-regate 自动 note。
