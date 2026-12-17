# 任务：add-findings-capture-loop

> 本文件是 `tasks.yaml` 的人读投影；派发只读 `tasks.yaml`。

- [ ] 1.1 纯函数分级模块 + 单测（`scripts/lib/findings-loop.mjs`、`scripts/test-findings-loop.mjs`）— **verify**: `node --test scripts/test-findings-loop.mjs`
- [ ] 1.2 归档前采集接线 + 夹具测试（`scripts/tide-archive-sweep.mjs`、`scripts/test-findings-archive-capture.mjs`）— **verify**: `node --test scripts/test-findings-archive-capture.mjs`
- [x] 1.3 drive 建议合并 + findings CLI + 单测（`scripts/tide-drive.mjs`、`scripts/tide.mjs`、`scripts/test-findings-suggestions.mjs`）— **verify**: `node --test scripts/test-findings-suggestions.mjs`
- [ ] 2.1 review：对拍 delta 与实现，含负向对照（pass 不产 finding / 已消费不再进建议 / 重复采集幂等）— **verify**: 三组测试全绿 + review notes
- [ ] 3.1 verify：strict 复跑 — **verify**: `npx openspec validate add-findings-capture-loop --strict`
