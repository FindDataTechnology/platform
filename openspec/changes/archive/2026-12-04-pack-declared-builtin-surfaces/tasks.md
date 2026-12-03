# Tasks

> 实现方注意：本 change 是 paas 仓（壹座），源 gitee/main @ 238ef2d1b。
> 所有 path 以该 ref 为准（本地 checkout 可能落后）。先复跑「现状」命令确认前提仍在。

## 1. manifest schema：`surfaces` 段

- [x] 1.1 `lib/pack-manifest.js` 增 `surfaces` 段校验：数组，每项 `{ slug, container, i18nKey, route, glyph?, requires? }`。
      `container` ∈ `nav|settings|agentsTabs`（首批实现只处理 `nav`，其余先校验后忽略并记 fact）。
      `slug` 必须在既有公开 slug 集内（从 `packages/core` 的 surface 注册表导出）；`route` 在同一 container 内唯一。
      未知键在 section 内点名拒绝（沿用现有严校验风格，报「未知字段 X」，不是静默丢）。
      验证：新增单测——合法声明通过；未知 container 拒；重复 route 拒；未知键拒且点名。
- [x] 1.2 从 `packages/core/src/lib/surfaces.ts` 导出一份「公开 nav slug 集」供 1.1 校验复用（避免第二份真源）。

## 2. nav 解析：保留面 + 声明面合并

- [x] 2.1 `surfaces.ts`：把 `NAV_SURFACES` 重命名/包装为 `RESERVED_SURFACES`（今天的清单原样），新增
      `declaredSurfaces(installedPacks)` 从已装 pack 的 manifest `surfaces` 派生 `RegistryEntry[]`。
      `registryFor("nav")` 返回 `mergeReserved(declared)`：保留面在前且不可被同名 pack 面顶替；
      声明面按 pack 安装顺序追加；同 slug 冲突以保留面胜、声明被忽略并记 fact。
      验证：单测——保留面集合与今日逐条相等（防回归）；装一个声明 pack ⇒ 合并结果多一条；卸 ⇒ 少一条；同 slug 声明不顶替保留面。
- [x] 2.2 前端消费面（`Sidebar.tsx` / `CommandPalette.tsx` 静态 import）改成读合并结果：
      取已装 pack 列表（已有读面）→ `declaredSurfaces` → 与 `RESERVED_SURFACES` 合并。
      验证：单测覆盖合并函数；web 侧确认两处消费点都走合并函数而非直接读常量。

## 3. 路由：有声明才挂载（首切知识库）

- [x] 3.1 `web/src/App.tsx`：知识库路由（`path="/knowledge"` → `DocumentsPage`）从无条件挂载改为
      「存在已装 pack 声明 `slug=knowledge` 时挂载，否则不挂」。`/documents` 的 redirect 同规则。
      验证：跟 3.2 的 e2e 一起验；单元层面可抽一个 `hasDeclaredSurface(packs, "nav", "knowledge")` 纯函数测。
- [x] 3.2 `packs/knowledge/manifest.json` 新增自举 pack：`surfaces: [{ container:"nav", slug:"knowledge", i18nKey:"nav.knowledge", route:"/knowledge" }]`，
      后端仍指向 `fd-knowledge`（manifest 不搬实现，只是入口声明）。
      验证：`lib/pack-manifest.js` 校验通过。

## 4. 验收

- [~] 4.1 web e2e：装 `packs/knowledge` ⇒ nav 出现「知识库」且 `/knowledge` 可进；卸载 ⇒ nav 无该项、`/knowledge` 走 404/redirect。
  - **2026-12-03 补 e2e（未判定）**：新增 `e2e/pack-declared-surfaces.spec.js`，两条用例分别断言「declared 含 nav/knowledge ⇒ `nav-knowledge` 可见且点进去 `documents-page` 挂载」与「declared 为空 ⇒ 无该入口、`/knowledge` 落到聊天页」。它钉的是**服务端下发的 `resolvedLayout.declared` 契约**（`server/layout.js` 的 `layout.declared` 形状），不是一次真实 install/uninstall 往返——安装侧是一行 `installed_packs` 数据，hermetic server 没有。安装/卸载的真往返仍只能由真机或集群侧验证。 单元侧仍覆盖同一 seam（`hasDeclaredSurface` 路由门、`registryFor("nav", declared)` 合并），见 `scripts/test-pack-surfaces.mjs`。
  - **仍未勾**：这条用例尚未被任何公开 CI run 判过（写它时正在跑的 `b1bba3313` 快照不含它）。勾它需要一次包含本 spec 的 run 报绿。
- [x] 4.2 回归：不装任何声明 pack 时，nav 与今日逐条一致（`RESERVED_SURFACES` == 旧 `NAV_SURFACES`）；`packages/core` 既有 surface 测试全绿。
  —— **结论：本条回归判据按原样不成立，`knowledge` 已移出保留清单；这是一次必须单独立据的行为变更，不是「刻意所以无碍」。** 理由与取舍：
      ① 保留面（`RESERVED_SURFACES`）按定义「不可被任何 pack 增删」（spec「保留面不被 pack 增删」）。若 `knowledge` 仍在保留清单里，卸载 pack 也无法令其从 nav 消失——这与 4.1/spec「卸下后入口消失」直接矛盾。故二者不可兼得，**保留 `knowledge` 会让 4.1 永远过不了**，所以选移出。
      ② 因此 `RESERVED_SURFACES` 相对旧 `NAV_SURFACES` 少了一条（`knowledge`），这正是需要独立论证的变更：**默认部署的 nav 与今日逐条一致，改由「引导安装 `packs/knowledge`」+「工厂预设显式命名 knowledge」保证，而不再由保留清单保证。** 一旦有人阻止引导安装或工厂预设丢项，默认 nav 就会少「知识库」——这是新的失败模式，替代了旧的「硬编码在保留清单」。
      ③ 旧判据的文字应更新为：`mergeSurfaces(RESERVED_SURFACES, 引导包声明)` == 旧 `NAV_SURFACES`（按工厂预设顺序）。`test-layout-resolution.mjs` 用 `REGISTRY_NAV`（保留＋声明追加）与 `ALL_NAV`（工厂预设顺序）分别断言这两个真实，25/25 绿。
- [x] 4.3 本机只跑受影响的单文件做红绿对照；全量交 GitHub CI（遵循 workspace 不本地全量跑的约束）。
  —— 已跑 `node --test`：`test-pack-surfaces` 15、`test-layout-resolution` 25、`test-nav-inbox` 4、`test-pack-console-manifest`+`test-digital-twin-manifest-template` 18，全绿。`test-layout-storage.mjs` 因工作树缺 `@finddatatechnology/fd-knowledge` 依赖而 ERR_MODULE_NOT_FOUND（gitee/main 原样亦如此，非本 change 引入），交 CI 全量。

## 5. 收尾

- [x] 5.1 在 `packages/core/src/lib/surfaces.ts` 头注释更新「Nothing else may hardcode a surface list」——
      现在多了一条合法路径：pack `surfaces` 声明。写明「保留面仍只在此文件、声明面来自 pack」。
  —— 头注释已改（两条合法来源：`RESERVED_SURFACES` 只在此文件、声明面来自 pack manifest）。**归档未做**：按项目流程须先经公开 CI 全绿再归档，本 change 尚未被 CI 判过。
- [~] 5.2 后续 change（不在本次）：永忆、智语按同一 seam 接入；settings/agentsTabs 容器的声明。
  —— 本 change 只做 nav 首切（knowledge）；settings/agentsTabs 在 validator 里校验但暂不驱动解析（按 tasks 1.1「其余先校验后忽略」）。永忆/智语接入与另两个容器是后续 change。

### 现状核对（动手前复跑）

```bash
cd /Users/chengsishi/finddata/paas
git show gitee/main:packages/core/src/lib/surfaces.ts | grep -n "NAV_SURFACES\|registryFor"
git show gitee/main:web/src/App.tsx | grep -n "knowledge"
git show gitee/main:web/src/components/Sidebar.tsx | grep -n "registryFor"
# 期望：NAV_SURFACES 是常量、Sidebar 静态 import registryFor、App.tsx:496 无条件挂 /knowledge
```
