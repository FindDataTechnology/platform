# Tasks — gate-undeclared-identifiers

## 1. 打开规则

- [x] 1.1 `biome.json` 开 `correctness.noUndeclaredVariables: "error"`
  - 为什么不是别的组：该规则在 biome 2.5.11 里属于 `correctness`（实测
    `nursery/`、`suspicious/` 下同名规则均无效）
- [x] 1.2 登记小程序框架全局 `definePageConfig` / `defineAppConfig`
  - 实证：全仓 54 条诊断里 16 条是这两个（`miniapp/src/pages/**/index.config.ts`）
- [x] 1.3 排除 `dist-opensource`
  - 实证：该目录（gitignore、带自己的 `biome.json`）会让 `biome check .` 报"嵌套根配置"
    并整体退出——本机 `npm run lint` 红而 CI 全绿；用 `!!dist-opensource` 文件夹忽略

## 2. 修掉扫出来的引用（按严重度）

- [x] 2.1 `server/bots.js`：`recordOutboundLedger` 显式声明为 `null` 缝
  - 行为不变（原先抛错被 try/catch 吞掉 = 不记录），但不再每次 send 抛一次、也不再打
    那句误导的 "outbound ledger write failed"
  - 台账该不该真写、写到哪张表 → 见 `bot-outbound-accountability-ledger`
- [x] 2.2 `server/routes/bot-relay.js`：错误中间件第 4 个参数由 `_` 改回 `next`（函数体里
      明明调了 `next()`）；`req` 改名 `_req` 以满足未用参数规则
- [x] 2.3 `scripts/audit-official-locale-coverage.mjs`：补 `import path from "node:path"`
  - 此前指向目录快照即崩；修后实测输出「审计 90 条官方条目 · locale=en · 0 条存在缺项」
- [x] 2.4 `scripts/measure-dsh-pod-shape.mjs`：补 `copyFileSync` / `readFileSync`
- [x] 2.5 `scripts/test-blueprint-judge.mjs`：两处箭头函数里的 `...arguments` 改为直接调用
      （箭头函数没有 `arguments` 绑定）
- [x] 2.6 `deployment-bindings.js`：去掉不可达的 `mintBindingViaChannel` 分支
      （`if (!local) return` 之后 `local` 必为真）
- [x] 2.7 `dsh-profile.js`：删掉自检收尾里 `rmSync(presetDir, …)`
      （presets 早已是 overlay 行，没有这个目录）
- [x] 2.8 `e2e/live-runtime-control.spec.js`：catch 不再给 `const parsed` 赋值

## 3. 顺手修掉的门禁级问题

- [x] 3.1 `web/src/pages/DocumentsPage.tsx:274` 的 `useExhaustiveDependencies` **error**
      （`eb4f1b5bf` 今日引入）→ `npm run lint` 是 CI 第一步，release 线当时红
  - 修法遵循**同文件 78 行的既有约定**（`biome-ignore` + 理由），不加 `load` 到依赖数组：
    `load` 每次渲染重建，加进去会让 effect 每次渲染重跑、反复请求

## 4. 验

- [x] 4.1 `npx biome check .`：1 error / 10 warnings → **0 error / 8 warnings**
- [x] 4.2 `biome lint --only=correctness/noUndeclaredVariables .`：54 → **0**
- [x] 4.3 相关套件 155/155 绿（agent-serving / deployment-bindings /
      connector-binding-injection / blueprint-judge / bots / bot-relay）
- [x] 4.4 dsh-profile 相关 9/9 绿；`node dsh-profile.js` 自检不再抛

## 5. 已移交下一单

- [x] 5.1 `bot-outbound-accountability-ledger` 已立（active，未归档）：bot 出站台账的落库方案
      需 disclosure 所有者裁决（新建表 vs 放宽 `action_audit` 的 NOT NULL）；该单已写明
      为什么不能顺手塞进 `action_audit`、以及两条路线的代价
