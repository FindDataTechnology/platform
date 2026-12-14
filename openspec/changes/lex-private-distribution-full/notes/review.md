# 审核结论 — lex-private-distribution-full（第 3 轮，重派后交付）

verdict: fail

- 审核岗: tide-reviewer
- 时间: 2026-12-14（CST）
- 基线: `382b77f460fb84fccca672a0c00a6616283ce02e`
- 交付提交: `020c7fa5f` (tide(bl-lex-private-distribution-full): lex-private-distribution-full 交付)
- 契约: 本 change `skip_specs: true`（`.openspec.yaml:3`），无 spec delta；判据 = `tasks.md` 各任务「验证」+ `notes/0.1-lineage-gate-verdict.md` 台账。只认最终文件内容与本次复跑输出。

## 一、复跑证据（本机真实输出）

1. Python 套件：`bash openspec/changes/lex-private-distribution-full/offline-deliverables/run-offline-tests.sh` → `suites=10 failed=0 tests=253`。
2. Shell 套件：`bash openspec/changes/lex-private-distribution-full/offline-deliverables/run-offline-shell-tests.sh` → `shell_suites=4 failed=0 assertions=42`。
3. 3.1 拓扑：`python3 .../3.1-fullstack-bundle/tests/test_compose_topology.py` → `Ran 18 tests` / `OK`；仓根 `docker-compose.lex-full.yaml` 与 kit 模板 sha256 同为 `fab0f7eb5aa9...`。
4. 真实台账负向对照：`python3 .../fd-lex-bundle-builder/quantization_gate.py /tmp/no-such-manifest.json openspec/changes/lex-private-distribution-full --json` → `passed=false`，失败项 `LINEAGE_VERDICT_NOT_PASS`（detail 指 `notes/0.1-lineage-gate-verdict.md:20`）+ `AB_EVAL_REPORT_MISSING` + `QUANT_MANIFEST_MISSING`，EXIT=1。
5. `openspec validate lex-private-distribution-full --strict` → `Change ... is valid`（`[INFO] skip_specs`），EXIT=0。

## 二、三维结论

### 1. Spec 一致性：PASS
- 10 个任务（0.1-5.2）全部保持未勾并附阻塞与解除条件；`tasks.md` diff 只追加 2026-12-14 段落，未改任何勾选。
- 代码侧声明与实跑一致（套件计数已随第 7/8 轮变化：253 tests / 42 assertions）。

### 2. 代码质量：**BLOCK**（存在 must-fix）

**Must-fix 1：ci-guards.sh 明文密钥扫描存在已知 false-negative（同行 `_FILE` 豁免掩盖真密钥）**

- **文件**: `openspec/changes/lex-private-distribution-full/offline-deliverables/3.1-fullstack-bundle/scripts/ci-guards.sh:123-128`
- **问题**: 使用 `grep -nE "${SECRET_RE}" | grep -vE "${SECRET_SKIP}"` 整行过滤。当同一行既有字面量密钥又有 `_FILE` 引用时，整行被豁免，真密钥盖绿。
- **复现**:
  ```bash
  cat > /tmp/test-compose.yaml <<'EOF'
  services:
    db:
      environment: {POSTGRES_PASSWORD: literalSecret123, OTHER_PASSWORD_FILE: /run/secrets/other}
  EOF
  bash openspec/changes/lex-private-distribution-full/offline-deliverables/3.1-fullstack-bundle/scripts/ci-guards.sh /tmp/test-compose.yaml
  # 期望: FAIL（发现 literalSecret123）
  # 实际: PASSED（false negative，退出码 0，无 FAIL 输出）
  ```
- **本 change 自证**: `notes/12.0-offline-code-kit-round8.md` 第 26 行记录同类缺陷（SMK-20 case 8b），已在 `run-offline-smoke.sh` 用 `grep -hoE` 只取命中片段修复，但 `ci-guards.sh` 未同步修复。同一轮交付里修一处漏一处属遗漏，安全守卫留漏为 must-fix。

### 3. 工作区四约束：PASS（含非阻塞注记）
- 只改点名范围（`openspec/changes/lex-private-distribution-full/` + 仓根 `docker-compose.lex-full.yaml`）。
- 只跑 kit 范围测试（253+42），未跑仓级全量。
- `git log 382b77f46..HEAD` 仅交付提交 `020c7fa5f`，无 merge、无新提交合并 main。
- 未自行 commit（tide 结算）。
- 唯一白名单外改动：`.facet-acp-sessions.json:1`（框架会话登记，verifier 已记录 non-blocking，与第 2 轮审核一致）。

## 三、其他非阻塞发现（不改变本轮结论）

1. **should-fix：CI 结构性 no-run**。交付分支未推公开仓（`git ls-remote github` 无此分支），`tide-regate` CI probe 对 baseline `382b77f46` 与 pushed base `ca265e8d9` 均得 `unknown`。后续若要升级为正式验收，需接线 CI 或在 spec 中声明 `ci: not_applicable`（参考 `tide-steward-two-tier-close 4.1` 在 spec 加 gate/CI 前置）。
2. **should-fix：文档计数过期**。`tasks.md:15` 仍写「该套件 26 测 / 35 测」、`tasks.md:24` 仍写「全 kit 现 204 单测」；实测 253 / 271（含第 7/8 轮新增）。
3. **nice-to-have：quantization_gate.py 台账目录追加未闭合块判定仍用旧路径**。第 7 轮已修，但在 `parse_gate_verdict` 的尾部未闭合检测（`matches[-1].end()` 之后再搜 `<!-- gate-verdict:`）对某些嵌套注释可能误判，未见负例覆盖。
4. **nice-to-have：verify_embedding_consistency.py `--allow-partial` 空样本退出码 1，但未在 summary 增加 `reason` 字段**（仅 stdout 打印），机器可读报告里缺失该信息。

## 四、结算前置（同第 2 轮，仍未满足）

- 两个未跟踪件必须随 tide settle 入库：`docker-compose.lex-full.yaml`、`notes/0.1-lineage-gate-verdict.md`。
- 无 CI：`.github/workflows/` 无引用 `run-offline-tests.sh` 的 workflow；HEAD `020c7fa5f` 未推公开仓 → CI 结构性 unknown。

## 五、本轮形态

- 未改 feature 代码、未勾任务、未 commit；本轮只重写本 notes 文件。
- **因 must-fix 1，判 fail（打回）。修复 ci-guards.sh 后可复核。**
