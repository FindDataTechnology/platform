# Verify gate evidence — lex-private-distribution-full (bl-lex-private-distribution-full--verify)

verdict: blocked

- 角色: tide-verifier（只产证据；不改代码、不合并、不勾任务）
- 本轮时间: 2026-12-23T11:09:09+08:00（2026-12-23T03:09:09Z）；波次 backlog-1797992729782-8fnxdi
- 基线: `7f07d1845e8ebe071bb595ecdbbf8c04df90ffb4`；交付 HEAD: `3cc66207f5a6869da39583061e6e0e285b42d0c3`（diff 仅 2 文件 / +90 −3）
- 完整逐条证据与复跑命令: `openspec/changes/lex-private-distribution-full/notes/verify-20261223-110909.md`
- 续跑第 2 轮复核（2026-12-23T11:17:09+08:00）：CI 仍 `[]`（no-run）、新增 7 条测试仍真红、`run-offline-tests.sh` 仍 `suites=10 failed=2 tests=351` EXIT=1；`tide-regate --role verifier` EXIT=1（block）。见 `notes/verify-20261223-111709.md` 与 `notes/verify-1797995876593.md`。
- 续跑第 3 轮复核（2026-12-23T11:37:28+08:00）：结论不变——CI 仍 `[]`（no-run）；`test_render_report` FAILED(failures=2)、`test_convergence_gate` FAILED(failures=3, errors=1)、`run-offline-tests.sh` `suites=10 failed=2 tests=351` EXIT=1；openspec strict valid；docker/端口/ego-browser 均不可测。见 `notes/verify-20261223-113728.md`。

## 判据与结果

| 检查 | 结果 | 真实读数 |
|---|---|---|
| CI（公开仓，指定命令） | no-run | `gh run list --repo FindDataTechnology/platform --commit 7f07d1845e8ebe071bb595ecdbbf8c04df90ffb4 --limit 5 --json headSha,conclusion,status,databaseId` → `[]`（EXIT=0，无 run id）；HEAD `3cc66207f5` 同样 `[]`；`gh api .../branches/drive/lex-private-distribution-full` → 404；tide-regate 分支点回退快照 `adc6bca26b66` 的 CI run `51228329955` = failure |
| acceptance（本轮交付新增判点） | **FAIL** | 交付新增 7 条测试对现实现真红：`run-offline-tests.sh` → `suites=10 failed=2 tests=351` EXIT=1（3.2 `test_render_report` failures=2：`test_audit_without_any_checksum_is_not_evidence` / `test_empty_checksum_string_is_not_evidence` 均 `0 != 2`；4.1 `test_convergence_gate` failures=3, errors=1：三条 `'GO' != 'NO-GO'` + `convergence_gate.py:258` `TypeError: object of type 'int' has no len()`） |
| acceptance（逐任务真判点） | 1 PASS / 2 kit 级 PASS / 2 FAIL / 7 BLOCKED | 0.1 台账在册 gate-verdict=fail；1.1 真实台账闸红（3 项具名）EXIT=1；1.2 not_measured EXIT=3；2.1 缺权重/空样本均 EXIT=1；3.1 manifest good/bad、guards clean、compose sha256 两侧 `22c2725d…` 一致、render 缺变量 EXIT=2；3.2 compare 同 0/异 1/空 2 + **新增测试 FAILED(2)**；4.1 真实样本 NO-GO blockers=28 EXIT=1 + **新增测试 FAILED(3F+1E)**；5.1 坏包 EXIT=1/好包 EXIT=0、整机冒烟 PASS=1 BLOCKED=21 EXIT=2；5.2 delta 仍写未交付且 change 根 `reports/` 不存在 |
| openspec strict | pass | `openspec validate lex-private-distribution-full --strict` → valid + INFO skip_specs，EXIT=0（只证结构） |
| 本机套件（辅助，非 CI） | fail（单测）/ pass（shell） | `run-offline-tests.sh` → suites=10 failed=2 tests=351 EXIT=1；`run-offline-shell-tests.sh` → shell_suites=6 failed=0 assertions=85；跑批器钉测 4/4 绿 |
| 核心流程（ego-browser / 真登录态） | blocked(no-run-target) | `docker absent`；`127.0.0.1:{8080,8081,8083,9000,9090}` 全 Connection refused；`ego-browser` 不在 PATH（`/Applications/ego lite.app` 只有 GUI 可执行 `ego lite`）；不产出录屏截图 |
| 任务勾选 | 10 未勾 / 2 已勾 | 0.2/0.3/1.1/1.2/2.1/3.1/3.2/4.1/5.1/5.2 全部未勾，与 BLOCKED/FAIL 事实一致 |

## 结论

- 完成判据「CI 绿 + acceptance 打到真实判点」**不同时成立**：指定 commit 零 CI run，本轮交付新增 7 条测试对现实现真红（离线段套件 exit 1），10 项环境门任务真判点未过。判 **blocked / block**；change 保持 ready，不进 merged、不归档。
- 红灯复现命令：
  - `cd openspec/changes/lex-private-distribution-full/offline-deliverables/3.2-upgrade-drill && python3 -m unittest tests.test_render_report -v` → `FAILED (failures=2)` EXIT=1
  - `cd openspec/changes/lex-private-distribution-full/offline-deliverables/4.1-convergence && python3 -m unittest tests.test_convergence_gate -v` → `FAILED (failures=3, errors=1)` EXIT=1
  - `bash openspec/changes/lex-private-distribution-full/offline-deliverables/run-offline-tests.sh` → `suites=10 failed=2 tests=351` EXIT=1
- 解除条件：① 修复 3.2 `render-report.py` 与 4.1 `convergence_gate.py` 使新增 7 条测试转绿、`run-offline-tests.sh` 回到 `failed=0`；② 交付分支推公开仓取得覆盖本 change 的绿 run（run id + headSha）；③ 80GB+ GPU、box 凭据、Qwen3-Embedding-0.6B 权重、docker 隔离环境、N 版客户实例、wire 会签逐项解除后真机实测；④ 5.2 主 spec 注记随交付同步。
- 未改功能代码、未勾任务、未 commit、未动生产 tag；0.3 探针生成的根 `notes/` 已清除；仅新增本文件、逐条证据文件与 tide-regate 自动 note。