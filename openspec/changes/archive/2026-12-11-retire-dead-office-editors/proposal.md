# Proposal: 退役零消费者的 office 编辑器死代码 + 4 个死依赖

## Why
b5 第三批挖掘（2026-12-11 post-CI-green）实测：三组件**零外部消费者**（全仓 grep 仅自身定义，含 web/src、facet/web/src、e2e）：

- `web/src/components/office/SheetEditor.tsx`（179 行）
- `web/src/components/office/DocEditor.tsx`（170 行）
- `web/src/components/ClusterComposerModal.tsx`（379 行）

其中 `@tiptap/react`、`@tiptap/starter-kit`、`@univerjs/preset-sheets-core`、`@univerjs/presets` 在 web/src 的**唯二使用点**就是 Doc/SheetEditor（grep 确认 `@tiptap|@univerjs` 只命中这两文件）。组件死 ⇒ 4 个顶层依赖 + 约 20 传递依赖可删。

**不是「建设期零调用」**（守 memory `zero-call-is-not-deletion-in-build-phase`）：该原则防的是「有规格待接线却被当死代码删」。这里**规格里根本没有 office 编辑器要求**——`openspec/specs` 与现行 change 无 office 编辑面；archive 里的命中都是历史 change（`agent-cluster-platform` 等已归档）。唯一在役的 office 编辑面是 `DeckEditor`/`DeckReadonly`/`DocOutline`/`SheetReadonly`（`OfficeDocsPage` /office 路由实 import）。Deck 是唯一活口。

**收益**：bundle 已 tree-shake（dist 0 命中）⇒ 产物体积不变；收益是 **install 时间 + 供应链攻击面**（少 4 顶层 + ~20 传递包），非体积。

## What Changes
- 删 3 个组件文件（728 行）。
- 删 `web/package.json` 的 4 个依赖 + lockfile 对应传递树。
- `ClusterComposerModal`：注释指向 agent-cluster-platform，但 chat 的 cluster 装配已有别的入口（ChatPage deeplink `?cluster=`）——同批退役；若该入口被确认要保留，则改标 superseded 不删。

## Impact
- 纯删除，无运行时行为变化（零消费者 + 已 tree-shake）。
- 需 CI 验证：web build + typecheck + e2e 无一处依赖这三组件（已 grep 确认，但构建期可能有隐蔽耦合，须真跑 CI）。

## 判据（必须先在真实构建上 fires）
1. 删后 `npm --prefix web run typecheck` 绿 + web build 绿。
2. 删后 e2e 全绿（证明无测试依赖）。
3. `grep -r "@tiptap\|@univerjs" web/src` 删后为空。
4. lockfile 传递依赖数下降（对比删前后 `npm ls | wc -l`）。

## 备注
- 保守选项：若担心 agent-cluster 面的历史意图，把三文件移 `attic/`（带「已退役 + 日期 + 理由」头）而非 git rm，依赖仍可删。
- 本条是 b5 第三批挖掘产出，交排期；非 8am 急删（跨面改动需 CI 验证，且当前 3 条 ACP 车道在跑真活，不宜叠加改动面）。
