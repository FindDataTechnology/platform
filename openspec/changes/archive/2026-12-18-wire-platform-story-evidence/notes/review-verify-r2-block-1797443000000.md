# Review + Verify — bl-wire-platform-story-evidence--review-verify (r2)

- verdict: **fail（review 打回）�� verify: unknown（ci no-run，regate rc=2）
- at: 2026-12-17
- base: 0c477f101 · HEAD: 2aaed34b2 · delivery: d1cc77144（HEAD 祖先）

## 验收命令原文与输出

```
$ node scripts/test-wire-platform-stories.mjs --story us-wp-credential-discipline --scenario A1
pass us-wp-credential-discipline.A1: 鉴权测试含匿名拒绝负例与 Bearer 纪律（key 只认头）   rc=0
$ node scripts/check-story-acceptance-decl.mjs wire-platform-story-evidence
wire-platform-story-evidence: 4 scenario declaration(s) valid   rc=0
$ openspec validate wire-platform-story-evidence --strict
Change 'wire-platform-story-evidence' is valid   rc=0
$ PYTHONPATH=wire-ops-mcp /tmp/wireops-venv/bin/python -m pytest tests/test_auth_gate.py tests/test_auth_gate_bounded.py -q
7 passed in 0.44s
```

## 打回证据（负向对照）

1. **metering A1/A2 与 Scenario THEN 不同环**：删掉 `../wire-ops-mcp/docs/line-auth-evidence.md`
   整节 `## 结算面` 后，两个场景仍 `pass rc=0`。探针正则只命中
   `docs/line-auth-evidence.md:18`（客户级凭据/per-key）与 `:10-11`（两条原轨 Logto/wdk）——
   身份语义，不是账单语义。证据文档 `rows_returned` 出现 0 次；A1 THEN
   「带 rows_returned 计量戳并计入该企业」无锚。
2. **credential A2 与 THEN 不同环**：证据文档无吊销/重铸语义（grep 吊销|revoke|重铸 零命中），
   A2 仍绿——探针只查 Bearer 转发 + `wdk-` 两个正则。
3. **credential A1 只判「存在」不判「通过」**：hollow 测试（函数名在、body `assert False`，
   pytest 判红已实证）下探针仍 `pass rc=0`；正则 `/Bearer/i`、`/两条/` 区分度近零。

## 验证链（硬约束 #2）

- 交付 `d1cc77144` 与 HEAD `2aaed34b2` 在公开仓 `FindDataTechnology/platform` 均 422；
  `gh run list` 对本分支零 run → `ci: unknown`。
- `node scripts/tide-regate.mjs ... --role verifier` 真退出码 **2**（unknown，missing: ci）。

## 台账

- `wave_reviews` id=1959：verdict=fail（reasons 非空）
- `task_events` id=350561：kind=task.gate，byRole=verifier，verdict=unknown

## 修复方向

- metering 两场景改锚 `billing/settle.py`/`sub2api`/`rows_returned` 语义，或故事退回 draft；
- credential A1 探针实跑 pytest 而非 grep 测试名；
- credential A2 补吊销即拒/重铸证据，或收窄 Scenario 到 Bearer 转发纪律。
