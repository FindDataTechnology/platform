# Tasks

> 实现已在 paas gitee/main（O377 系列）；本 delta 只同步规范。

- [x] 1.1 `surfaces.ts` 导出 `MERGED_SURFACE_CONTAINERS`（merger 表 key）；验证：`scripts/test-layout-resolution.mjs` 31/31。
- [x] 1.2 `validateSurfacesSection` 对 `settings`/`agentsTabs` 报 `surfaces_container_unsupported`，对未知容器保留 `surfaces_bad_container`；验证：同上三臂单测 + `scripts/test-pack-surfaces.mjs` 23/23。
- [x] 1.3 spec delta：本文件，修正 `builtin-surface-binding` 的声明面校验要求。
