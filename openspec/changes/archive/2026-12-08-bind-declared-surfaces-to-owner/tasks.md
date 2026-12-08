# Tasks

> paas 仓；实现已在 `packages/core/src/lib/surfaces.ts` 与 `scripts/test-pack-surfaces.mjs`。

- [x] 1.1 `declaredSurfaces` 接受可选 `ownerOf(slug)`，按所有者声明优先稳定排序，再做 container:slug 去重。
      验证：`node --test scripts/test-pack-surfaces.mjs` 27 pass / 0 fail（含所有者晚声明胜出、ownerOf 不凭空造声明两臂）。
- [x] 1.2 本 delta 为 `builtin-surface-graduation` 补「毕业 slug 所有者绑定」「声明间去重」两项要求。
