## 1. 先证伪（红）

- [x] 1.1 记录工作树 store 的 `mtime:size`，跑 `node scripts/test-cron-maxruns-cron.mjs`，断言它**被写**
  - 实测：`1794696150:124475` → `1794702567:130759`（`POLLUTED`）
- [x] 1.2 另两个文件逐个单独证（不靠「形状相同」的推断）：把 `HEAD` 版本切到 `scripts/zz-prefix-*.mjs` 跑一遍，各自量 store 增量
  - 实测：`test-cron-tz-validation` 130,759 → 141,207；`test-cron-update-shape` 141,207 → 151,288（三个都 `POLLUTED`，跑完删掉临时文件）
- [x] 1.3 确认这不是「测试根本不写 store」：日志里有 `[task-engine] Loaded N task(s) from storage`，且 `Loaded` 的 N 在文件内递增（共用 store 的指纹）

## 2. 实现

- [x] 2.1 `scripts/test-cron-maxruns-cron.mjs`：`import * as engine from "../task-engine.js";` → `const engine = await import("../task-engine.js");`，位置移到 `CRON_STORAGE_PATH`/`DB_PATH` 赋值之后
- [x] 2.2 `scripts/test-cron-tz-validation.mjs` 同改
- [x] 2.3 `scripts/test-cron-update-shape.mjs` 同改
- [x] 2.4 三处各加注释，写明「静态 import 被提升 ⇒ 赋值慢一步 ⇒ store 落进工作树且跨文件共用」（照抄 `test-cron-softstop-outcome.mjs` 的理由，别让它继续只活在一个文件里）
- [x] 2.5 不改 `task-engine.js`：它在模块求值时定死落点是**正确**的（进程级单例），要改的是测试的装载顺序

## 3. 回归

- [x] 3.1 绿路 A（单文件）：三个文件各跑一遍，跑前跑后 store `mtime:size` 完全相同（`STORE_UNTOUCHED`）
- [x] 3.2 绿路 B（整条车道）：全部 `scripts/test-cron-*.mjs` + `scripts/test-task-engine*.mjs` 连跑 14 个文件，store 仍 `mtime:size` 不变（`FULL_SUITE_STORE_UNTOUCHED`）
- [x] 3.3 断言没被削弱：三个文件的用例数分别为 **5/5、6/6、10/10**（`ℹ pass` 读数），全车道 14 个文件 rc=0
- [x] 3.4 排查面收口：88 个设置 `CRON_STORAGE_PATH` 的脚本/模块里，改后**零个**静态导入 `task-engine.js`/`cron.js`；源码侧顶层绑路径仅 `task-engine.js:20`
- [x] 3.5 顺手排除一处误判：工作树 `data/fleets.db`（221 KB, 11-15 05:32）不是测试写的——21 个引用 `fleets.db` 的测试逐个跑，**零个**碰它

## 4. 归档前置

- [x] 4.1 `openspec validate fix-test-store-override-ordering --strict`（实测 `is valid`）
- [x] 4.2 归档：`openspec archive` 报 `Totals: + 1`（本 delta 只新增一条 requirement），随后
      `openspec validate test-process-hygiene --type spec --strict` 复验
