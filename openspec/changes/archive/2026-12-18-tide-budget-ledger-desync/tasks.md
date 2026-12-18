# tasks

- [x] 1.1 反向对账 + startTask 后补 admit + 注测三例。验证：`node --test scripts/test-tide-budget-desync.mjs` → 6/6 pass（基线同测试 4 红：反向对账两例+补行+settle 关门）；邻面 `test-tide-session-reap` 7/7、`session-budget-pack` 5/5、`budget-slot-discipline` 6/6、`wave-ledger` 30/30、`task-ledger` 17/17、`tide-dispatch` 14/14、`tide-conductor` 8/8、`tide-pool` 11/11、`tide-gate-settle` 10/10 全绿；`test-unit-shard-coverage` 8/8（新测试进车道）；biome rc=0。
- [ ] 2.1 verify：真台账 live 与 running 一致（±活卡）。
