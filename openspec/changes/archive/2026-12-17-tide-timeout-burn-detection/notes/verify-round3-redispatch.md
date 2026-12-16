# verify 第 3 轮复验（bl-tide-timeout-burn-detection--1.1）

- 基线 f91dfceb6，交付三提交 34624ff2a / 9276a6e66 / 17586b7f6 均为本分支祖先（`git merge-base --is-ancestor` rc=0），且已在 origin/drive/timeout-burn-detection 与 gitee/drive/timeout-burn-detection 远端。
- 白名单三文件工作树干净（`git status --porcelain` 对 server/tide-dispatch.js、scripts/tide-run-backlog.mjs、server/tide-dispatch.burn.test.js 均无输出）→ 零 diff，未重写。
- 验收：`node --test server/tide-dispatch.burn.test.js` → **6/6 pass, 0 fail**（852ms）。
  - timeout-with-progress-continues ✔（130ms）
  - continue-is-bounded ✔（213ms）
  - 分类器纯函数、负例干烧、TURN_TIMEOUT runner 侧两分支 ✔
- 验证链：①祖先 ✅ ②文件有代码 ✅（server/tide-dispatch.js:219 classifyTurnDeadline、:627 超时分支；scripts/tide-run-backlog.mjs:4233 runner 路由）③远端 ✅ ④CI：f91dfceb6 无 run（结构性 no-run，分支不在 main 无 PR）——未验到第 4 关，归主理人/CI 面。
