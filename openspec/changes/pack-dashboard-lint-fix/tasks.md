# 任务：pack-dashboard-lint-fix

- [ ] 1.1 `lib/pack-dashboard-spec.js:261` 改用 `Object.hasOwn(files, entry)`（lint/suspicious/noPrototypeBuiltins） — **verify**: `./node_modules/.bin/biome check lib/pack-dashboard-spec.js` 零 error；`node --test lib/pack-dashboard-spec.test.mjs` 全绿

## 注意

- 快照 27（054f953）lint job 红的唯一红点就是这一行。
