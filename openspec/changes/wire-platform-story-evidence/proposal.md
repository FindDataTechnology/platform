---
stories: [us-wp-credential-discipline, us-wp-metering-follows-credential]
---

# Proposal: wire-platform-story-evidence — 柏讯 2 条 ready 故事证据闭环

## Why

wire-platform 蓝图 5 条 ready 故事零挂接。其中 2 条的验收对象**真实可跑**（跨仓
wire-ops-mcp）：
- us-wp-credential-discipline（key 只认 Bearer 头、被拒要可断言）：仓内
  docs/line-auth-evidence.md §身份与鉴权分工 明写「只把进站 Bearer 原样转发」；
  tests/test_auth_gate.py + test_auth_gate_bounded.py 7 例绿（含
  test_anonymous_rejected 负例、test_bearer_extraction_ignores_empty_and_other_schemes）。
- us-wp-metering-follows-credential（计量跟凭据）：line-auth-evidence.md 的
  wdk-data-key 行写明「客户级凭据、per-key 限流与数据集 allowlist 生效」。

另 3 条（onboarding 幂等 / 租户隔离 / 看板口径）的验收锚「onboarding 文档 §2/§3」
全库不存在——那 3 条应退回 draft 或补文档，不在本 change 内假装挂接。

## What Changes

- links.changes: 2 条故事 → 本 change；
- acceptance.yaml 4 场景对跨仓 wire-ops-mcp 的真实文件断言；
- 脚本 scripts/test-wire-platform-stories.mjs（跨仓不可达时 unknown 退出 2）。

## 不做

- 3 条锚在不存在文档上的故事（挂接=造假；应由蓝图修订退回 draft 或补 onboarding 文档）。
