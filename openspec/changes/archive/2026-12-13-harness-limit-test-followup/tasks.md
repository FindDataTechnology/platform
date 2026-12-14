# 任务：harness-limit-test-followup

- [x] 1.1 :85 deepStrictEqual expected 补 perHarnessPerHour: null + 语义注释 — **verify**: harness-config.test.mjs 全绿
  验证：`node --test facet/cli/harness-config.test.mjs` → 12/12 pass, 0 fail（改前 :85 rows 已经是 null 字段，本轮补的是 :85 语义注释并确认四条 harnessLimitFor 断言均带 perHarnessPerHour: null；红绿对照：用无该键的旧 expected 跑 assert.deepEqual 会红，实际返回值自持该键=null）
