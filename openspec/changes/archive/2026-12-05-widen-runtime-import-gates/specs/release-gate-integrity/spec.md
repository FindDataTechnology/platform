## ADDED Requirements

### Requirement: 运行时 import 闸共享同一扫描域且不跳过未跟踪文件

两个运行时 import 闸（`check-import-integrity.mjs` 判「磁盘上可解析」、
`check-committed-tree.mjs` 判「提交里存在」）SHALL 从同一份定义
（`scripts/lib/runtime-scan-roots.mjs`）取扫描域，其根 MUST 覆盖镜像实际可达的目录
（含 `server/ lib/ supervisor/ bootstrap/ agent-runner/ gateway/ services/ packages/core/src/`
与 `server.js`），并 MUST 扫描 `.js/.mjs/.cjs/.ts/.tsx`（含目录 index 与无扩展名 specifier）。

`check-committed-tree.mjs` MUST 把运行时根内未跟踪的文件计为失败，除非该路径在显式白名单中；
白名单 SHALL 在稳态为空。两闸 MUST 识别副作用导入（`import "…"`），不得只匹配 `from` / `import()`。

#### Scenario: 新增目录里的断链被两闸同时判红

- WHEN 运行时根内任一新增扫描目录（如 `supervisor/`、`agent-runner/`、`services/`、`bootstrap/`）
  的文件写有 `import "./missing.js"`
- THEN `check-import-integrity.mjs` MUST 非零退出并指名该文件
- AND 旧脚本只扫 `server/gateway/lib/packages` 时必须漏检（负例须在旧脚本上先证伪）

#### Scenario: 目标在磁盘但不在提交

- WHEN 已提交的 `supervisor/a.js` import `./b.js`，而 `b.js` 只存在于工作树、未 `git add`
- THEN `check-committed-tree.mjs` MUST 非零退出并指明 `a.js -> b.js`

#### Scenario: 未跟踪的运行时文件本身即失败

- WHEN 运行时根内存在未被任何文件 import 的未跟踪 `.js`/`.ts` 文件，且不在白名单
- THEN `check-committed-tree.mjs` MUST 非零退出并列出该文件（镜像会缺它）

#### Scenario: packages/core/src 的 TS 也在扫描域内

- WHEN `packages/core/src/use.ts` 以无扩展名 import `./lib/roles`，而 `roles.ts` 未提交
- THEN `check-committed-tree.mjs` MUST 非零退出并指明该 TS 目标
- AND 同一布局在提交齐全时 MUST 判绿
