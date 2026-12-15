# 任务：tide-steward-agent-execution

- [x] 1.1 steward 回合产出探针（零产出判死重派）+ prompt 压成单条 sh -c — **verify**: 零产出回合 N 分钟内被判死
  - 验证：`node --test /tmp/tide-steward-probe.test.mjs` → 16/16 pass（真跑：零产出子进程 438ms 被判死、`process.kill(pid,0)` 抛 ESRCH 复核；有产出 / 只写 notes 的回合不被杀；硬超时仍兜底）
  - 验证：`TIDE_PLAN_DUMP=1 TIDE_PLAN_PROMPT=1 node scripts/tide-run-backlog.mjs --changes <id> --dry-run` → merge 卡 prompt 恰好一条 `bash -c`（implement 卡 0 条），`bash -n` 校验脚本合法
  - 回归：`scripts/tide.test.mjs` 30/30、`scripts/test-auto-regate.mjs` 8/8、`evidence-f14-4.1-probe.test.mjs` 6/6、`test-tide-whitelist-derive.mjs` 3/3、`facet/cli/tide-exec-selfsufficiency.test.mjs` 15/15（1 skip）

