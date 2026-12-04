# Proposal

## Why

两处运行时 import 闸的扫描域比它们的名字窄，而且两闸各写各的根：

- `check-import-integrity.mjs` 只扫 `server/ gateway/ lib/ packages/core/src/` 与 `server.js`；
  `check-committed-tree.mjs` 的 `RUNTIME_ROOTS` 里 `supervisor/`、`agent-runner/`、`services/`、
  `bootstrap/` 被视为运行时可达——同一批目录在一处算运行时、在另一处看不见。
- `check-committed-tree.mjs` 反向漏 `packages/core/src`，且对未跟踪的运行时文件
  `continue` 静默跳过：文件在工作树里、提交里没有，镜像同样缺它，闸却说 OK。

两闸都只认 `import ... from` / `import(...)` / `require(...)`，漏掉副作用导入
`import "./x.js"`——正是文档里写的断链形态。

结果：在旧脚本上，`supervisor/x.js` 写一个指向不存在模块的副作用导入，两闸都退出 0。

## What Changes

- 新增 `scripts/lib/runtime-scan-roots.mjs`：`RUNTIME_ROOTS` / `RUNTIME_FILES` / 代码扩展名 /
  `importCandidates()` 的唯一定义，两闸共同 import。
- 扫描域取两闸并集：`server lib supervisor bootstrap agent-runner gateway services packages/core/src`
  + `server.js`。
- 两闸补 `.ts/.tsx` 扫描与无扩展名候选（`packages/core/src` 是 TS，被 `server/` 直接 import）。
- 正则补副作用导入 `import "…"`。
- `check-committed-tree.mjs`：未跟踪的运行时文件计入失败（`UNTRACKED_BASELINE` 白名单，稳态为空）。
- 红证过程中确认的一处真断链（旧闸在 main 上本来就红）：`server/routes/gateway-turn.js` 的
  `import("../chat-history.js")` 从 `server/routes/` 解析到不存在的 `server/chat-history.js`，
  应为 `../../chat-history.js`；该动态导入在 try/catch 里，一直被静默吞掉。

## Capabilities

### Modified Capabilities

- `release-gate-integrity`：新增「两运行时 import 闸共享同一扫描域，且未跟踪即失败」的要求。

## Impact

只改 `scripts/` 下两闸、一个共享模块、一个测试，以及一处错误的 import 路径；不改用户可见行为。
