## Why

三个 cron 回归守卫（`scripts/test-cron-maxruns-cron.mjs`、`test-cron-tz-validation.mjs`、
`test-cron-update-shape.mjs`）的「throwaway store」其实**不是 throwaway**：它们把单测写进了
仓库工作树，并且三个文件共用同一份 store。

形状是**静态导入被提升**这一条 JS 语义：

```js
import * as engine from "../task-engine.js";   // ← 模块在这里就被求值

const tmpRoot = fs.mkdtempSync(...);
process.env.CRON_STORAGE_PATH = tmpRoot;       // ← 赋值永远慢一步
const cron = await import("../cron.js");
```

而 `task-engine.js:20` 在**模块求值那一刻**就把落点定死了：

```js
const TASK_STORAGE_DIR = storeDir("cron-store", process.env.CRON_STORAGE_PATH);
```

`task-engine` 的依赖链（`db.js`、`paths.js`）也按同一时机读 env，且它自己会**加载既有任务**
（`[task-engine] Loaded N task(s) from storage`）。于是三条后果同时成立：

1. store 落成 CWD 下的 `cron-store/jobs.json` —— 一份 `.gitignore:54` 忽略、因此**谁也看不见**的仓库内文件；
2. 三个文件与**本机所有其它 cron 用例**共用这份 store，前一个用例写进去的任务被后一个读出来
   （`Loaded N` 逐条上涨正是此因），断言因此可以因为「别人留下的状态」而对或错；
3. 每次跑完工作树里多出几十 KB 的测试残留，且没有任何判据会红——它被 gitignore 遮住了。

2026-11-15 实测：跑一次 `test-cron-maxruns-cron.mjs` 就把仓里的
`cron-store/jobs.json` 从 124,475 B 写成 130,759 B；逐个跑这三个文件各让它再长大一次
（130,759 → 137,270 → 141,207 → 151,288）。

同一文件族的 `test-cron-softstop-outcome.mjs` 早已写明正确写法并把理由写在注释里
（「必须**在设好 env 之后**动态导入」），但那条叮嘱**不是判据**，另三个文件就停在旧形状上。

## What Changes

- 三个文件把 `import * as engine from "../task-engine.js";` 改成
  `const engine = await import("../task-engine.js");`，位置移到 `CRON_STORAGE_PATH` / `DB_PATH`
  赋值**之后**、`await import("../cron.js")` 之前，与 `test-cron-softstop-outcome.mjs` 同形。
- 注释照抄同族的理由，写明「静态 import 会被提升 ⇒ 赋值慢一步 ⇒ store 落进工作树且跨文件共用」，
  免得下一个人照旧形状改回去。
- 不改任何被测代码：缺陷在测试的装载顺序，不在 `task-engine.js`。`task-engine.js` 在求值时
  定死落点是**正确**的（进程级单例 store），要改的是测试别在装载后才设 env。
- 排查面同步收口：全部 88 个设置 `CRON_STORAGE_PATH` 的脚本/模块里，改后**零个**静态导入
  `task-engine.js`/`cron.js`；源码侧顶层绑路径的只有 `task-engine.js:20` 一处。

## Capabilities

### Added Requirements

- `test-process-hygiene`：新增 "Store overrides are applied before the module that binds them is loaded" ——
  单测的 store 覆盖必须在**绑定落点的模块被求值之前**生效，且整条车道跑完不许写工作树。

## Impact

- 三个测试文件各 5 行（净 +4）；无生产代码、无清单、无数据迁移。
- 「断言在共用 store 上通过」这一风险消失：三个文件此后各自从空 store 起跑。
- 观察面变化一条：改前三文件跑起来会打印递增的 `Loaded N task(s)`，改后每次都从 0 起。
  这是修好的证据，不是回归。
- **回滚点（硬约束②）**：`git revert` 本变更的提交即可，无数据形态变化、无开关、无共享列改动。
  回滚恢复的是「测试继续写工作树、继续跨文件共用 store」——也就是说回滚点恢复的是缺陷本身。
- 工作树里**已有的** 151 KB `cron-store/jobs.json` 是历史残留（被 gitignore，不入库），
  本次不清理：它是别人的活线痕迹，清理与否不改变本缺陷的判据（判据是 mtime 不再前进）。
