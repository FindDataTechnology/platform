# Tasks

> 实现方注意：本 change 是 paas 仓（壹座），源 gitee/main @ 238ef2d1b。
> 所有 path 以该 ref 为准（本地 checkout 可能落后）。先复跑「现状」命令确认前提仍在。

## 1. manifest schema：`surfaces` 段

- [ ] 1.1 `lib/pack-manifest.js` 增 `surfaces` 段校验：数组，每项 `{ slug, container, i18nKey, route, glyph?, requires? }`。
      `container` ∈ `nav|settings|agentsTabs`（首批实现只处理 `nav`，其余先校验后忽略并记 fact）。
      `slug` 必须在既有公开 slug 集内（从 `packages/core` 的 surface 注册表导出）；`route` 在同一 container 内唯一。
      未知键在 section 内点名拒绝（沿用现有严校验风格，报「未知字段 X」，不是静默丢）。
      验证：新增单测——合法声明通过；未知 container 拒；重复 route 拒；未知键拒且点名。
- [ ] 1.2 从 `packages/core/src/lib/surfaces.ts` 导出一份「公开 nav slug 集」供 1.1 校验复用（避免第二份真源）。

## 2. nav 解析：保留面 + 声明面合并

- [ ] 2.1 `surfaces.ts`：把 `NAV_SURFACES` 重命名/包装为 `RESERVED_SURFACES`（今天的清单原样），新增
      `declaredSurfaces(installedPacks)` 从已装 pack 的 manifest `surfaces` 派生 `RegistryEntry[]`。
      `registryFor("nav")` 返回 `mergeReserved(declared)`：保留面在前且不可被同名 pack 面顶替；
      声明面按 pack 安装顺序追加；同 slug 冲突以保留面胜、声明被忽略并记 fact。
      验证：单测——保留面集合与今日逐条相等（防回归）；装一个声明 pack ⇒ 合并结果多一条；卸 ⇒ 少一条；同 slug 声明不顶替保留面。
- [ ] 2.2 前端消费面（`Sidebar.tsx` / `CommandPalette.tsx` 静态 import）改成读合并结果：
      取已装 pack 列表（已有读面）→ `declaredSurfaces` → 与 `RESERVED_SURFACES` 合并。
      验证：单测覆盖合并函数；web 侧确认两处消费点都走合并函数而非直接读常量。

## 3. 路由：有声明才挂载（首切知识库）

- [ ] 3.1 `web/src/App.tsx`：知识库路由（`path="/knowledge"` → `DocumentsPage`）从无条件挂载改为
      「存在已装 pack 声明 `slug=knowledge` 时挂载，否则不挂」。`/documents` 的 redirect 同规则。
      验证：跟 3.2 的 e2e 一起验；单元层面可抽一个 `hasDeclaredSurface(packs, "nav", "knowledge")` 纯函数测。
- [ ] 3.2 `packs/knowledge/manifest.json` 新增自举 pack：`surfaces: [{ container:"nav", slug:"knowledge", i18nKey:"nav.knowledge", route:"/knowledge" }]`，
      后端仍指向 `fd-knowledge`（manifest 不搬实现，只是入口声明）。
      验证：`lib/pack-manifest.js` 校验通过。

## 4. 验收

- [ ] 4.1 web e2e：装 `packs/knowledge` ⇒ nav 出现「知识库」且 `/knowledge` 可进；卸载 ⇒ nav 无该项、`/knowledge` 走 404/redirect。
- [ ] 4.2 回归：不装任何声明 pack 时，nav 与今日逐条一致（`RESERVED_SURFACES` == 旧 `NAV_SURFACES`）；`packages/core` 既有 surface 测试全绿。
- [ ] 4.3 本机只跑受影响的单文件做红绿对照；全量交 GitHub CI（遵循 workspace 不本地全量跑的约束）。

## 5. 收尾

- [ ] 5.1 归档；在 `packages/core/src/lib/surfaces.ts` 头注释更新「Nothing else may hardcode a surface list」——
      现在多了一条合法路径：pack `surfaces` 声明。写明「保留面仍只在此文件、声明面来自 pack」。
- [ ] 5.2 后续 change（不在本次）：永忆、智语按同一 seam 接入；settings/agentsTabs 容器的声明。

### 现状核对（动手前复跑）

```bash
cd /Users/chengsishi/finddata/paas
git show gitee/main:packages/core/src/lib/surfaces.ts | grep -n "NAV_SURFACES\|registryFor"
git show gitee/main:web/src/App.tsx | grep -n "knowledge"
git show gitee/main:web/src/components/Sidebar.tsx | grep -n "registryFor"
# 期望：NAV_SURFACES 是常量、Sidebar 静态 import registryFor、App.tsx:496 无条件挂 /knowledge
```
