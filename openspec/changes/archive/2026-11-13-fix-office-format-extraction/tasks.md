# Tasks — fix-office-format-extraction

- [x] 1.1 `readers.js`：officeparser 分支改成 `await parseOffice(buffer)`，文本取 `.toText()`（兼容字符串返回）
- [x] 1.2 空文本仍判失败，报错文案保留"可能原因"（扫描件/空表）
- [x] 2.1 用例：真 xlsx（`docs/vertical-packs/skills/doc-studio/samples/S2-数据工作簿.xlsx`）抽到「毛利率」——实测 118 字符
- [x] 2.2 用例：坏文件 → `extractText` 抛出可读错误（含 `officeparser` 字样），且**未捕获拒绝为 0**（等 300ms 后再判，避开"微任务之后才判定为未捕获"的假绿）
- [x] 2.3 用例：空内容判失败而不是返回空文本（走 csv 分支覆盖同一条判定）
- [x] 3.1 反向注入：把分支改回 v6 回调写法 → 两条用例变红，且跑测器直接点名
      「generated asynchronous activity after the test ended … triggered an unhandledRejection event」，
      即红的**原因**正是那第二条（能杀进程的那个），不是别的错误顶掉。还原后 `diff` 为空
- [x] 3.2 回归：`scripts/test-library-*.mjs` 6 个文件全绿；kf 14 个文件全绿（改动未波及）
- [x] 4.1 `openspec validate fix-office-format-extraction --strict` 通过
