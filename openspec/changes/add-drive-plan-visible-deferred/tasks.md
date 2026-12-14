# 任务：add-drive-plan-visible-deferred

> 本文件是 `tasks.yaml` 的人读投影；派发只读 `tasks.yaml`。

- [ ] 1.1 纯函数 `lib/drive-plan-visible.js`：`computeDeferred` + `ciOnlySkipReason` — **verify**: `node --test lib/drive-plan-visible.test.js`（free=0 全 deferred / free≥len 空数组 / limit 优先 / reason 二值 / ci-only 理由两态）
- [ ] 1.2 `scripts/tide-drive.mjs` 集成：ci-only 计数、deferred 汇总、JSON 与人读输出 — **verify**: `node scripts/test-tide-drive.mjs` 绿；`node scripts/tide-drive.mjs --dry-run --json` 输出含 `deferred` 数组
- [ ] 2.1 review：对拍 spec 三条 Scenario 与最终 JSON 形状 — **verify**: 判词写入 notes/review.md
- [ ] 3.1 verify：`npx openspec validate add-drive-plan-visible-deferred --strict` — **verify**: 退出码 0

## 注意

- `planRound` 保持纯函数：容量（free/limit）只在 `main()` 使用；`planRound` 只读 `c.ciOnly`。
- 与 `add-ci-only-aging` 的接口：skip 理由前缀 `ci-only pending (` 由本 change 定；超龄标记由 aging change 追加。
- `deferred` 键空轮也输出 `[]`，读面契约只增不改。
