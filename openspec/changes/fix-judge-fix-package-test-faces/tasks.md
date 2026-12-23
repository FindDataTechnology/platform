# Tasks

## 1. 面派生
- [x] 1.1 judge-fix 模板解析 --log-failed 的失败测试文件路径（file:/// URL 与 not ok 行），父目录入 files:
  - 验证：`node --test scripts/lib/judge-fix.test.mjs`
  - 输出：27 pass / 0 fail。`failingFilesFromLog` 吃真实 run 49508400227 的 `--log-failed`
    原样四行（`· FAIL fd-payments/test/credential-boundary.test.mjs` 等）→ 恰好那 4 个文件；
    另覆盖 `· TIMEOUT`（进面）/ `· OVER-BUDGET`·`· LEAK`（不进面，不是失败）、TAP
    `not ok <n>` + `location:`（直接 `node --test` 的 workflow，没有 shard 汇总行）、
    断言堆栈 `file:///`（只认测试形文件，warning 的 `.ts` 与源码模块不进）。
  - 负例（真实数据）：同一次 run 里 `scripts/test-ws-reconnect.mjs` 是 fail 0 的通过件，
    只打了一条它自己处理的 `[ws] bad JSON` 堆栈——权威行在场时堆栈扫描让位，它不进面。
  - 父目录面：`judgeFixFaces` = 失败文件 + 其父目录 + 四个粗面（粗面无条件保留，面只放宽不收窄）。
- [x] 1.2 提取失败 → 回退 fix.path（行为与现状一致）
  - 验证：`node --test fd-payments/test/judge-fix-faces.test.mjs`（用例「回退面（1.2）」）
  - 输出：4 pass / 0 fail。日志提不出路径时 `fix.failingFiles === []`、faces 就是四个粗面，
    且绝不产出空面（空面会让 `whitelistMatches` 判全树命中）。
- [x] 1.3 单测：fd-payments/test/ 形态的面能命中包内路径
  - 验证：`node --test fd-payments/test/judge-fix-faces.test.mjs`
  - 输出：4 pass / 0 fail。判据用真尺子：`fileInWhitelist("fd-payments/test/credential-boundary.test.mjs",
    judgeFixFaces(fix)) === true`；红对照是同一把尺子量四个粗面 → `false`（12-15 丢交付的那个判定）。
    另锚「面只放宽不收窄」：`gateway/facet-proxy.test.mjs` 仍被挡在外面。

## 2. skip 可见性
- [x] 2.1 collector outside_whitelist skip 写进卡片 note（非静默）
  - 验证：`node --test scripts/lib/judge-fix.test.mjs`（用例「2.1 交付 skip 落卡片 note」）
  - 输出：27 pass / 0 fail。`outsideWhitelistSkips` 只取 `outside_whitelist` /
    `rename_from_outside_whitelist` 两类（`pre_existing_dirt` 是别人的在途脏，不进卡片 note）；
    `writeDeliverySkipNote` 落 `openspec/changes/<change>/notes/delivery-skipped.md` 并同时记
    `task.delivery_skipped` 事件（台账 + 可 grep 的 note 双留痕）；空 skip / 无 changeId 不造 note。
