# 任务：pack-dashboard-lint-fix

- [x] 1.1 `lib/pack-dashboard-spec.js:261` 改用 `Object.hasOwn(files, entry)`（lint/suspicious/noPrototypeBuiltins） — **verify**: `./node_modules/.bin/biome check lib/pack-dashboard-spec.js` 零 error；`node --test lib/pack-dashboard-spec.test.mjs` 全绿
  - 验证：`biome check lib/pack-dashboard-spec.js` → rc=0「Checked 1 file. No fixes applied.」（仅 biome.json schema 2.5.11 vs CLI 2.6.9 的 info，不是 error）；红样：HEAD blob 经 `biome check --config-path=./biome.json /tmp/base-dashboard-spec.js` → `261:69 lint/suspicious/noPrototypeBuiltins FIXABLE`，safe fix 即 `Object.hasOwn(files, entry)`。
  - 验证：`grep -q 'hasOwnProperty.call(files' lib/pack-dashboard-spec.js` → 无残留（PASS）。
  - 验证：`node --test lib/pack-dashboard-spec.test.mjs` → 14 tests / 14 pass / 0 fail（须 Node ≥22：本机默认 node 为 v20.20.2，`.ts` 导入 `packages/core/src/lib/surfaces.ts` 报 `ERR_UNKNOWN_FILE_EXTENSION`，与本次改动无关；`/opt/homebrew/bin/node` v26.13.0 下全绿）。

## 注意

- 快照 27（054f953）lint job 红的唯一红点就是这一行。
