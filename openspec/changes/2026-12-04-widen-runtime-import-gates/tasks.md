# Tasks

## 1. 先证伪（旧脚本漏检）

- [x] 1.1 fixture `supervisor/broken.js` = `import "./missing.js"`：旧 `check-import-integrity.mjs` 打印 `OK — 0 个后端模块` 退出 0。
- [x] 1.2 同一 fixture 上旧 `check-committed-tree.mjs`（git 内只有脚本自身）打印 OK 退出 0；`supervisor/b.js` 未跟踪也照样 OK。

## 2. 修闸

- [x] 2.1 新增 `scripts/lib/runtime-scan-roots.mjs`（两闸唯一扫描域与 import 候选解析）。
- [x] 2.2 `check-import-integrity.mjs` 改用共享根；补 `.ts/.tsx`、无扩展名与副作用导入 `import "…"`。
- [x] 2.3 `check-committed-tree.mjs` 改用共享根（含 `packages/core/src`）；未跟踪运行时文件判失败（`UNTRACKED_BASELINE` 空）；补 `--root` 便于红证；正则补副作用导入。
- [x] 2.4 `scripts/test-runtime-scan-gates.mjs`：四个新增目录各一条红证、TS 解析、未跟踪文件/目标、干净提交绿证。

## 3. 验收

- [x] 3.1 `node --test scripts/test-runtime-scan-gates.mjs` → 6/6 通过。
- [x] 3.2 当前工作树 `check-import-integrity` → 670 模块全可解析（exit 0）。
- [x] 3.3 干净 `origin/main` worktree 上 `check-committed-tree --root` → OK（exit 0）；`check-import-integrity --root` 仅剩 `server/routes/gateway-turn.js`，已修为 `../../chat-history.js`。
- [x] 3.4 本机工作树落后 origin/main 934 提交，`check-committed-tree` 报 52 个未跟踪运行时文件 + 10 处目标不在本地 index——逐个核对，除 `lib/shell-prewarm.js`（本地并行会话在 `server/routes/misc.js` 的在途改动）外均存在于 `origin/main`，属陈旧 checkout 假象，非真断链。
