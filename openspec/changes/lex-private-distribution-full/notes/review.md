# 审核结论 — lex-private-distribution-full（第 2 轮）

verdict: pass

- 审核岗: tide-reviewer
- 时间: 2026-12-12（CST）
- 基线: `671fdaa8c682a60f9794f42711b1d519b075a5ac`（= HEAD；分支 `drive/lex-private-di`；改动全在工作树未提交）
- 契约: 本 change `skip_specs: true`（`.openspec.yaml:3`），无 spec delta；判据 = `tasks.md` 各任务「验证」+ `notes/0.1-lineage-gate-verdict.md` 台账。只认最终文件内容与本次复跑输出。
- 结论边界: 本 pass 只覆盖**代码侧**（离线 kit + 判定台账）；10 个任务未勾、9 项环境门 BLOCKED、无 CI，**不代表 change 完成，也不可归档**。

## 一、复跑证据（本机真实输出）

1. 1.1 单件：`python3 openspec/changes/lex-private-distribution-full/offline-deliverables/1.1-quantization/tests/test_quantization_gate.py` → `Ran 26 tests in 0.045s` / `OK`。
2. 全 kit python：`bash openspec/changes/lex-private-distribution-full/offline-deliverables/run-offline-tests.sh` → `suites=10 failed=0 tests=208`。
3. 全 kit shell：`bash openspec/changes/lex-private-distribution-full/offline-deliverables/run-offline-shell-tests.sh` → `shell_suites=3 failed=0 assertions=23`。
4. 3.1 拓扑：`python3 .../3.1-fullstack-bundle/tests/test_compose_topology.py` → `Ran 16 tests` / `OK`；仓根 `docker-compose.lex-full.yaml` 与 kit 模板 sha256 同为 `fab0f7eb5aa9988c4a2da254a46d1ade7287bbf88d27f677b3ed19453970cf92`。
5. 真实台账负向对照：`python3 .../fd-lex-bundle-builder/quantization_gate.py /tmp/no-such-manifest.json openspec/changes/lex-private-distribution-full --json` → `passed=false`，失败项 `LINEAGE_VERDICT_NOT_PASS`（detail 指 `notes/0.1-lineage-gate-verdict.md:20`）+ `AB_EVAL_REPORT_MISSING` + `QUANT_MANIFEST_MISSING`，EXIT=1。
6. 独立四态探针（/tmp 合成根，非套件内断言）：台账 pass 压旧 fail 报告 → `passed=true`；台账 fail 压旧 pass 报告 → 红且 detail 指台账；双 pass + `awq.path=12345`/`adapter_path={...}` → `QUANT_FIELD_INVALID`×2；台账坏 JSON → `LINEAGE_VERDICT_MISSING`（fail-closed，不静默回退 reports/）。
7. 云依赖负例真跑：`test_compose_topology.py:298` 对 `sample/docker-compose.cloud-dep.yaml` 跑 `scripts/ci-guards.sh` 断言 exit 1，clean 样本 exit 0。
8. `openspec validate lex-private-distribution-full --strict` → `Change ... is valid`（`[INFO] skip_specs`），EXIT=0。

## 二、三维结论

- spec 一致性：pass。1.1/1.2/2.1/3.1/3.2/4.1/5.1/5.2 全部保持未勾并附阻塞与解除条件；本轮 `tasks.md` diff 只追加段落，未改任何勾选；代码侧声明与实跑一致（套件计数已随第 5 轮变化，见 should-fix 1）。
- 代码质量：pass。未发现 must-fix：闸 fail-closed 四态实测、类型校验负例真红、台账优先级双向对照、守卫云依赖负例真红。非阻塞发现见三。
- 工作区四约束：pass。只改点名范围（change 目录 + 仓根 `docker-compose.lex-full.yaml`）；只跑 kit 范围测试（208+23），未跑仓级全量；`git log 671fdaa8..HEAD` 为空、无新 merge；未 commit（tide 结算）。唯一白名单外为 `.facet-acp-sessions.json:1`（框架会话登记，verifier 已记录 non-blocking）。

## 三、非阻塞发现（不改变 pass）

1. **should-fix：文档计数过期**。`tasks.md:15` 仍写「该套件 22 测」、`tasks.md:24` 仍写「全 kit 现 204 单测」、`notes/9.0-offline-code-kit-round4.md:49,76` 写「Ran 22 tests / tests=204」；实测 26 / 208。第 5 轮类型校验（`QUANT_FIELD_INVALID`）只在 `quantization_gate.py:26-30` 与 `test_quantization_gate.py:210-215` 留痕，notes/ 无对应记录。修法：更新计数并补一行第 5 轮记录。
2. **should-fix：0.1 验收指针指向不存在文件**。`tasks.md:8` 与 `notes/0.1-lineage-gate-verdict.md:20` 的 `source` 都指 `reports/0.1-lineage-gate-review.md`；本树 `reports/` 仅有 `evidence/9.0-offline-tests.log`，且 `.gitignore:171` 忽略 `reports/`。修法：把 0.1 验证指针改为台账（实质四项未过项已在 `tasks.md:37-57` 与台账留痕）。
3. **should-fix：测试 oracle 未完全镜像闸的取源语义**。`test_quantization_gate.py:311-317` 在台账「存在但不可解析」时回退 `reports/`，而闸 `:144-152` 对该状态 fail-closed 不回落。具体状态：台账坏块 + `reports/` 有 pass 块 → 闸红（正确），套件按 report 期待 pass 而假红且报错信息误导。修法：先 `gate._first_existing(...)` 再只 parse 一次。
4. **nice-to-have：非文件 manifest 抛栈**。`quantization_gate.py:240-246` 只捕 `FileNotFoundError`/`JSONDecodeError`；`quantization_gate.py /tmp <change>` 实测 `IsADirectoryError` 栈（EXIT=1 但无稳定 code，docstring §3「每条失败项带 code」被破坏）。修法：捕 `OSError`/`UnicodeDecodeError` → `QUANT_MANIFEST_UNPARSEABLE`。
5. **nice-to-have：pass 块不要求 `reviewed_at`**。`quantization_gate.py:157-165` 接受 `{"lineage_verdict":"pass"}` 无日期，`evaluate_gate:266-274` 也不回传 `reviewed_at`，构建日志不留审计时间。修法：pass 时要求非空 `reviewed_at` 或把它带进结果。

## 四、结算前置（不满足则本 pass 失效）

- 两个未跟踪件必须随 tide settle 入库：`docker-compose.lex-full.yaml`（否则 `test_compose_topology.py:193-198` 红）、`notes/0.1-lineage-gate-verdict.md`（否则 `test_quantization_gate.py:338-342` 红、准入闸在干净检出退化为缺件）。
- 无 CI：`.github/` 无引用 `run-offline-tests.sh` 的 workflow，HEAD `671fdaa8c` 未推送（verifier 行 `ci: unknown`）。本结论不是「完成」，10 项任务仍未勾。

## 五、本轮形态

- 未改 feature 代码、未勾任务、未 commit；本轮只重写本 notes 文件。
