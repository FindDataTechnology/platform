# 任务：fix-tz-read-projection

- [x] 1.1 读面 tz 投影修复（方案 A 或 B，rationale 写进 tasks.md） — **verify**: `node --test scripts/test-cron-tz-validation.mjs` 6/6 绿
  - **rationale：选 B（binding 是声明面 → 改测试夹具，产品代码零改动）**。
    依据：`server/facet-work-cell.js:809-811` 的读面契约写明「the host binding IS the declared form;
    fall back to the kernel cadence so a task declared without a binding still answers its own schedule」；
    `legacyRowFor()`（同文件 :679）再写一次「the binding is the host's declaration」。
    写面也印证同一事实：`updateRecord()`（:585-641）每次都用 `bindingOf(record)` 同步 binding，
    所以「host 记录 tz=Shanghai、binding tz=Asia/Shanghai」是生产上不存在的半写状态——原夹具
    `rec.tz = BAD` 只改 engine 内存记录，读面回答 binding 的合法值反而是正确行为。
    存量坏值的真实入口是旧 jobs.json → `importJobs()` → `declareRecord()`（:468-516）：
    bad tz 同写进内核记录与 binding（cadence 解析失败被丢弃、binding 保留原值并带 armError），
    读面必须原样可见。故 ⑥ 改为按真实迁移路径落一条坏 tz 的 jobs.json 记录再 boot，
    断言 listJobs/getJob 原样给出 `Shanghai`、cron 表达式不变、binding 与 host 记录不被读路径改写。
    断言未放空：临时让 `listJobs()` 在读取时把 "Shanghai" 归一化成 "Asia/Shanghai"（负例对照），
    ⑥ 立刻在 `found.tz` 处转红（actual 'Asia/Shanghai' expected 'Shanghai'），对照后已还原 cron.js
    （`git diff cron.js` 为空）。
  - 改动文件：`scripts/test-cron-tz-validation.mjs`（cron.js 无改动）。
  - 验证命令与结果：`node --test scripts/test-cron-tz-validation.mjs` → 6/6 pass；
    `node --test scripts/test-cron-interruption-turn-event.mjs scripts/test-coalesce-catchup-fresh.mjs scripts/test-cron-arm-silent-stall.mjs` → 23/23 pass。
- [ ] 1.2 6.1 残留清单标注修复状态 — **verify**: 清单文件含 tz-validation 处置行
