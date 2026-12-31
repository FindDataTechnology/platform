# 存量项目 Tide 化迁移计划

生成时间：2026-12-31T01:09:03.292Z
当前等级：`L4-tide-native`（100%）；待办 1 项

## bind

- [ ] **[P2] 继续回补未绑定验收场景（当前 41/1669，尚缺 1628）**
  - 原因：已有绑定机制，但存量测试与蓝图场景尚未一一挂账：已绑定 29/739 故事、41/1669 场景
  - 动作：按蓝图分组逐批回补：先选用户可见、已有测试、近期改过的故事；只挂断言与场景真正对应的测试，mock/mixed 写 note；每批跑 tide-verification validate + tide-verification-audit 更新缺口账本。
  - 命令：`node scripts/tide-verification-audit.mjs --out verification/backfill-report.md`
