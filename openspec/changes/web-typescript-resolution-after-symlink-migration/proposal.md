# web-typescript-resolution-after-symlink-migration — 共享源码迁出 web/ 后的裸模块解析

## 为什么

公开快照 CI 在主分支上**整天全红**（2026-12-31 03:40 起连续 11 个 run 全 failure），
red 的是 `lint → contracts → typecheck → locales → build` 这条 job。`npm run
typecheck`（= `npm --prefix web run typecheck`，web 自己的 TS 5.9）报 50 个错，其中：

- **23 个 `TS2307 Cannot find module`**：`@finddatatechnology/chat-kit`、`@xyflow/react`、
  `echarts/*`、`react-markdown`、`react-i18next`、`@base-ui/react/*`
- **10 个 `TS2305 Module has no exported member`**：全部是对上一条的派生 ——
  `facet-components/src/chat/primitives.ts` 只是 `export * from "@finddatatechnology/chat-kit"`，
  上游解析不到就整个 star-export 变成空，调用方看到的才是「没有 MessageBubble / ChatHeader」
- 16 个 `TS7006 implicit any` + 1 个 `TS7031`：`markdown-engine.tsx` 里 `p: (props) => …`
  这些回调本来靠 `react-markdown` 的类型推断，模块解析失败后 props 退化成 any

**根因**：`web/src/**` 现在大量是 symlink 指向 `packages/core/src/shared/**` 与
`packages/facet-components/src/**`（surface 迁移 5b14a19e70 / b4ad848ac0）。TS 与 Vite
都按**真实文件位置**（realpath）解析裸模块：从 `packages/facet-components/src/chat/primitives.ts`
往上走只有 `packages/facet-components/node_modules`（gitignore 掉、CI 里不存在）、
`packages/node_modules`、仓库根 `node_modules`；装着 chat-kit / @xyflow/react / echarts
的是 **`web/node_modules`**，它不在这条链上。迁移之前这些文件住在 `web/src/`，往上走
第一站就是 `web/node_modules`，所以从来不需要额外处理。

## 范围

- 让 `npm --prefix web run typecheck` 在**只跑根 `npm ci` + `npm run web:install`** 的
  CI 形态下 exit 0（不允许给 typecheck 加 `--skipLibCheck` 之外的新豁免，也不允许在
  tsconfig 里 `exclude` 掉这批文件）。
- 同时修掉本 run 里另外三处真红（不是陈旧断言）：
  `6.1 facet reuses the shared kit through the @ alias`、`6.2 a fake controller renders a
  tool/ask turn with the kit's DOM contract`、`no user-facing zh-CN string carries a retired
  unit name`、`ability catalog: ≥12 条 ability 带界面声明`。
- 判据先在本机用真命令红过再绿：改造前 `npm --prefix web run typecheck` 必须报 ≥23 个
  `TS2307`，改造后 0 个；负例是把解析修法撤掉一处，判据必须变红。

## 非目标

- 不改 web 的构建目标、不引入新的打包器、不搬迁源码树。
- 不通过删 tsconfig 严格项（`strict` / `noUnusedLocals`）换绿。
- 不动 `packages/chat-kit` 的发布形态（它已经正确发布 dist + types）。
