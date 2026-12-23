# Verify gate evidence — lex-private-distribution-full (bl-lex-private-distribution-full--verify)

verdict: blocked

- 角色: tide-verifier（只产证据；不改代码、不合并、不勾任务）
- 本轮时间: 2026-12-23T16:30:04+08:00（2026-12-23T08:30:04Z）；波次 backlog-1798013351726-rhz8yv；卡 id `bl-lex-private-distribution-full--verify`
- 基线: `fd115992e19e37c26b5fe66e399f4baf5cce4e66`；交付 HEAD: `1f9de5433b3ddad99f388d166b6f6464f01d2cc1`（相对基线 1 提交 / 2 文件 +30 −2：`3.2-upgrade-drill/scripts/compare-audit.py`、`3.2-upgrade-drill/tests/test_compare_audit.py`）
- 完整逐条证据与复跑命令: `openspec/changes/lex-private-distribution-full/notes/verify-20261223-163004.md`

## 判据与结果

| 检查 | 结果 | 真实读数 |
|---|---|---|
| CI（公开仓，指定命令） | 未绿 | `gh run list --repo FindDataTechnology/platform --commit fd115992e19e37c26b5fe66e399f4baf5cce4e66 --limit 5 --json headSha,conclusion,status,databaseId` → `[]`（EXIT=0，无 run id）；HEAD `1f9de5433b` 同样 `[]`；`git ls-remote github 'refs/heads/drive/lex-private-distribution-full'` 无输出；`gh api .../branches/drive/lex-private-distribution-full` → `Branch not found`（404）。gate 走 snapshot-message 判到 run `51283532045`（`snapshot: paas gitee/main fd115992e1`，headSha `2c9e3d441b41…`）**status=in_progress / conclusion 空**，`e2e (shard 3/4)` 仍在跑 → CI 未绿 |
| acceptance（本轮交付新增判点） | **PASS** | `python3 -m unittest tests.test_compare_audit` → `Ran 20 tests / OK` EXIT=0；上一轮唯一真红（断言文案 `'不能同时排除' not found`）已修；新增负例 `test_no_comparable_fields_is_input_error_not_pass` 真绿。`run-offline-tests.sh` → `suites=10 failed=0 tests=372` EXIT=0 |
| acceptance（逐任务真判点） | 0.1 PASS / 3.1·3.2·5.1 kit 判点 PASS / 其余 7 项 BLOCKED(needs-environment) | 0.1 台账在册 gate-verdict=fail；1.1 真实台账闸红（`LINEAGE_VERDICT_NOT_PASS` / `AB_EVAL_REPORT_MISSING` / `QUANT_MANIFEST_MISSING`）EXIT=1；1.2 A/B 空分数 → 输入错误 exit 2；2.1 缺权重 EXIT=1 / 缺候选 EXIT=2 / 无 torch；3.1 manifest good 0 / bad 1、guards clean 0 / cloud-dep 1、最小 PATH 仍 0、render-compose 缺变量 exit 2；3.2 compare 同 0 / 异 1 / 空 2、render 好样本 0 / 落盘失败 exit 2；4.1 真实样本 NO-GO blockers=28 EXIT=1；5.1 坏包拒绝 PASS=1 FAIL=6 BLOCKED=15，SMK-12 PASS；5.2 delta 仍写未交付且 change 根 `reports/` 不存在 |
| openspec strict | pass | `openspec validate lex-private-distribution-full --strict` → valid + INFO skip_specs，EXIT=0（只证结构） |
| 本机套件（辅助，非 CI） | pass | `run-offline-tests.sh` → `suites=10 failed=0 tests=372`；`run-offline-shell-tests.sh` → `shell_suites=7 failed=0 assertions=95`；`test_runner_fail_closed.sh` → `shell_assertions=4 failed=0` |
| 核心流程（ego-browser / 真登录态） | blocked(no-run-target) | `command -v ego-browser` 仅 `~/.local/bin/ego-browser`（不在 PATH）；`ego-browser nodejs` → `Failed to start ego lite.`（EXIT=4，sandbox/Full Access 限制）；`127.0.0.1:8080` 返回 404 且服务的是别的仓（`paas-tide-drive-facet-own-repo-wt/web/dist/index.html`），8081/8083/9000/9090 全 refused；`docker` absent；无本 change 可测目标，不产出录屏截图 |
| 任务勾选 | 10 未勾 / 2 已勾 | 0.2/0.3/1.1/1.2/2.1/3.1/3.2/4.1/5.1/5.2 全部未勾，与 BLOCKED 事实一致 |

## 结论

- 完成判据「CI 绿 + acceptance 打到真实判点」**不同时成立**：指定 commit 零 CI run，唯一覆盖同一 base 的 snapshot run 仍 `in_progress`；acceptance 真判点虽 3.2 本轮真红已转绿，但 10 项环境门/上游任务未交付、真机实测未做。判 **blocked / block**；change 保持 ready，不进 merged、不归档。
- 解除条件：① 覆盖本 change 的公开仓 CI 出 `success` run（run id + headSha）；② 80GB+ GPU / box 凭据 / Qwen3-Embedding-0.6B 权重 / docker 隔离环境 / N 版客户实例 / wire 会签逐项解除后真机实测；③ 5.2 主 spec 注记随交付同步；④ 在 Full Access 起 ego lite + 隔离栈跑核心流程。
- 未改功能代码、未勾任务、未 commit、未动生产 tag；0.3 探针生成的临时 `notes/` 已清除；仅新增本文件、逐条证据文件与 tide-regate 自动 note。
