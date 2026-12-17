# tasks

- [x] 1.1 读侧自愈（live 计不计 stale 行 + stale_reap 具名落账）+ reap 脚本 + 注测（泄漏→可派发；running 永不 reap）。验证：`node --test scripts/test-tide-session-reap.mjs` → 7 pass / 0 fail；回归 `lib/session-budget-pack.test.js` 5 pass、`scripts/test-budget-slot-discipline.mjs` 6 pass、`scripts/test-tide-inspect.mjs` 6 pass。
- [ ] 2.1 verify：真台账 dry-run 报告与本夜实测 14→11 对拍。
