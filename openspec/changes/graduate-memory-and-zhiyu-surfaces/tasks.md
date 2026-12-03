# Tasks

## 1. 基线：从 gitee/main 取真，先记录改动前的 nav

- [ ] 1.1 在基于 `gitee/main` 的独立 worktree 动手（主 checkout 落后，勿在其上提交）。验证：`git rev-parse --short HEAD` 等于当前 `gitee/main`。
- [ ] 1.2 记录改动前工厂预设 nav 与 `RESERVED_SURFACES` 顺序。验证：把 `FACTORY_PRESETS["standard-snapshot"].nav` 的实际值存进本变更 `evidence.md`（顺序、条数），作为 6.1 的逐条比对基线。

## 2. 保留面与校验集（不改行为，先拆出）

- [ ] 2.1 `packages/core/src/lib/surfaces.ts`：从 `RESERVED_SURFACES` 删除 `memory`、`zhiyu` 两条，并在原地留一条注释说明它们已 pack-declared（与 knowledge 注释同形）。验证：`grep -n 'slug: "memory"\|slug: "zhiyu"' RESERVED_SURFACES` 无命中。
- [ ] 2.2 `PUBLIC_NAV_SLUGS` 追加 `"memory"`、`"zhiyu"`（沿用 `"knowledge"` 的既有写法，不引入第二套派生）。验证：`node --test scripts/test-pack-surfaces.mjs` 覆盖「三 slug 均可被声明 + 保留面不含它们」。
- [ ] 2.3 工厂预设 `standard-snapshot`.nav 显式补位：`memory` 插在 `resources` 后、`zhiyu` 插在 `channels` 后，其余顺序不变。验证：与 1.2 基线逐条相等（条数与顺序）。

## 3. 自举 pack 声明

- [ ] 3.1 新增 `packs/memory/manifest.json`：照 `packs/knowledge` 形状，`surfaces: [{ container:"nav", slug:"memory", i18nKey:"nav.memory", route:"/memory" }]`，`instructions` 写明「入口声明，不搬后端/数据」。验证：`lib/pack-manifest.js` 的 `validateSurfacesSection` 通过。
- [ ] 3.2 新增 `packs/zhiyu/manifest.json`：`surfaces: [{ container:"nav", slug:"zhiyu", i18nKey:"nav.zhiyu", route:"/zhiyu" }]`，`instructions` 写明访客车道（`/zhiyu/embed/*`、`/zhiyu/join/*`）与装不装本 pack 无关。验证：同上。
- [ ] 3.3 `server.js` 自举安装表 `["knowledge"]` → `["knowledge","memory","zhiyu"]`。验证：单测/局部启动日志显示三块各装一次；卸载过的块被 tombstone 挡住不复活（复用既有 `bootstrap.removed.<id>`）。

## 4. 路由按声明挂载

- [ ] 4.1 `web/src/App.tsx`：`/memory` 由无条件改为「`hasDeclaredSurface(installed, "nav", "memory")` 才挂」。验证：declared 为空时 `/memory` 走既有 404/redirect，不留幽灵页。
- [ ] 4.2 `/zhiyu`、`/zhiyu/:roomId` 同法按 `zhiyu` 声明挂载。验证：declared 为空时两者不挂。
- [ ] 4.3 访客车道保持无条件：`/zhiyu/embed/*`、`/zhiyu/join/*` 的早返回分支不得进声明门。验证：declared 为空时这两条路由仍渲染（e2e 或路由单测）。
- [ ] 4.4 确认移动端 `app/src/app/(tabs)/` 的 zhiyu tab 是否吃 `resolvedLayout.declared`；结论写进 `evidence.md`——若不吃，明确「移动端不在本 change 范围」，不假装覆盖。

## 5. 测试

- [ ] 5.1 `scripts/test-pack-surfaces.mjs`：加「保留面不含 memory/zhiyu」「三 slug 在 PUBLIC_NAV_SLUGS」「声明合并后 nav 含二者」三臂。
- [ ] 5.2 `scripts/test-layout-resolution.mjs`：加「工厂预设 nav 与 1.2 基线逐条相等」与「declared 为空时 resolveContainer 不含 memory/zhiyu」两臂。
- [ ] 5.3 e2e（hermetic）：declared 含 memory/zhiyu ⇒ 入口可见、路由挂载；declared 为空 ⇒ 入口消失、`/memory` 落 404；`/zhiyu/embed/x` 无论 declared 都渲染。钉的是 `resolvedLayout.declared` 服务端契约；真 install/uninstall 往返只能真机验，注明。
- [ ] 5.4 本机只跑受影响的单文件做红绿对照；全量交 GitHub CI。

## 6. 验收与收尾

- [ ] 6.1 回归：默认部署（自举三块）的 nav 与改动前逐条一致——这是本变更的核心判据。验证：3 与 5.2 的断言同时绿。
- [ ] 6.2 真机/集群抽样：装/卸 `packs/memory` 各一次，nav 出现/消失；卸载后 `fd-memory` 后端与数据仍在（显示态契约）。验证：记录命令与输出到 `evidence.md`。
- [ ] 6.3 行为变更如实登记：默认 nav 不再由保留清单兜底，改由自举 + 预设；任何阻止自举的部署会少两项。写进 `evidence.md`，不当作无碍重构。
- [ ] 6.4 等一次包含本 change 的公开 CI run 报绿后再归档。
