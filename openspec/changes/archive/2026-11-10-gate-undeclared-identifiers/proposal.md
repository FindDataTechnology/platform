# gate-undeclared-identifiers

## Why

**一天之内，同一个病根连着爆了三次，而 lint 一次都没报。**

| 崩点 | 表现 |
|---|---|
| `agent-runner/manager.js` 读 `options` | 每个完成的对话回合抛 `ReferenceError` |
| `gateway/packs.js` 响应体读 `deploymentBindings` | 每次 pack 部署抛 `ReferenceError`，且拒绝被吞 → **请求永久挂住** |
| `server/bots.js` 读 `recordOutboundLedger` | 每次 bot 出站抛错被 try/catch 吞掉 → 台账静默为空 |

三条的共同点：**引用了作用域里不存在的名字**。linter 明明有这个能力，但仓里只开了
`noUnusedVariables` / `noUnusedImports`——只查"声明了没用"，不查"用了没声明"。
`?.` 尤其误导：它挡的是 nullish **值**，挡不住未声明的**名字**。

顺着这个盲区扫全仓（`biome lint --only=correctness/noUndeclaredVariables`），又找出 4 处：

| 位置 | 后果 |
|---|---|
| `server/routes/bot-relay.js:98` | 错误中间件把 `next` 参数命名成 `_`，却又 `return next()` → `!err` 时抛 |
| `scripts/audit-official-locale-coverage.mjs` | 用 `path.join/basename` 却没导入 `node:path` → 指向目录快照时整个审计崩掉（该审计是官方 en 发布闸的前置） |
| `scripts/measure-dsh-pod-shape.mjs` | 缺 `copyFileSync`/`readFileSync` 导入 → 探针在测量前就死 |
| `scripts/test-blueprint-judge.mjs` ×2 | 箭头函数里用 `arguments` → 计数器一装就抛 |
| `deployment-bindings.js:247` | 死分支调用未声明的 `mintBindingViaChannel`（当前不可达，下次重构就会炸） |
| `dsh-profile.js:3100` | 自检收尾 `rmSync(presetDir, …)`，`presetDir` 早已不存在 → 自检末段抛 |
| `e2e/live-runtime-control.spec.js:30` | catch 里给 `const parsed` 赋值 → 非 JSON 帧反而让抓包钩子抛 |

**顺带发现一个门禁级问题**：`web/src/pages/DocumentsPage.tsx` 在 `eb4f1b5bf`（本日）带进一条
`useExhaustiveDependencies` **error**，而 `npm run lint`（`biome check .`）就是 CI 的第一步
「Lint (Biome)」——release 线的 lint 当时是红的。同文件 78 行已有该规则的既有抑制注释，272 行
那处缺了，按同一约定补上。

另外 `dist-opensource/`（被 gitignore 的本地导出树，自带 `biome.json`）会让 `biome check .`
直接以"嵌套根配置"退出，**本机跑不了 `npm run lint` 而 CI 全绿**——因为该目录只在有人跑导出后
才存在。已用 biome 的文件夹忽略（`!!dist-opensource`）排除。

## What Changes

1. `biome.json`：开 `correctness.noUndeclaredVariables: "error"`；把小程序框架全局
   `definePageConfig` / `defineAppConfig` 登记进 `javascript.globals`（16 处，唯一噪音来源）；
   排除 `dist-opensource`。
2. 修掉上面 7 处引用（详见 tasks）：补齐缺失导入、改掉 `arguments`、命名 `next`、去掉死分支、
   删掉引用已不存在变量的清理行、不让 catch 给 const 赋值。
3. `server/bots.js` 把**未实现的台账缝显式声明为 `null`**：`recordOutboundLedger?.(…)` 现在
   是真正的可选调用（不抛），代码里写明它为什么还不是实体、以及接它需要谁做决定。
4. `web/src/pages/DocumentsPage.tsx` 按同文件既有约定补抑制注释（不改行为：直接加依赖会让
   effect 每次渲染重跑、反复请求）。

## Capabilities

（无 —— 不改产品语义。唯一的"行为变化"是原本崩溃的路径现在能正常返回/正常跳过。）

## 非目标

- **不新建 bot 出站台账表**：`action_audit` 有 6 个 NOT NULL 列（line/action_id/args_digest/
  risk/target/impact_text/result_summary），一次 bot 发话一个都填不出来。这是 schema 决策，
  归 disclosure 所有者；已立 `bot-outbound-accountability-ledger` 记录该缺口与两个选项。
- **不动 `test-fleet-templates.mjs` 的 4 条 `noTemplateCurlyInString` 警告**与
  `test-library-embed-client.mjs` 的 2 条未用参数警告：都是 warning，且不在本单主题内。

## 验证

- `npx biome check .`：**0 error**（改前 1 error / 10 warnings；改后 0 error / 8 warnings，
  少的 2 条正是本单修掉的未用参数）。
- `biome lint --only=correctness/noUndeclaredVariables .`：从 54 条降到 **0 条**。
- 相关套件 155/155 绿（agent-serving / deployment-bindings / connector-binding-injection /
  blueprint-judge / bots / bot-relay）；dsh-profile 相关 9/9 绿。
- `node scripts/audit-official-locale-coverage.mjs` 现在能跑出结论（此前必崩）：
  「审计 90 条官方条目 · locale=en · 0 条存在缺项」。
- `node dsh-profile.js` 自检不再在收尾处抛 `ReferenceError`。
