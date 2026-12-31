# tasks — web-typescript-resolution-after-symlink-migration

- [ ] 1. 复现并钉死基线：`npm --prefix web run typecheck` 必须报出 ≥23 个 `TS2307`，
      并按模块名分组打印（chat-kit / @xyflow/react / echarts/* / react-markdown /
      react-i18next / @base-ui/react/*）；把输出存到 `notes/before.txt`
- [ ] 2. 修解析：让从 `packages/**` 真实位置出发的裸模块导入能找到依赖。二选一并说明理由
      （推荐 A：在根 `package.json` 补上这批 peer 的真实依赖条目 + 更新根 lock，使
      `packages/**` 往上走能命中根 `node_modules`；B：在 `web/tsconfig.json` 的 `paths`
      为每个模块加映射，并在 `web/vite.config.ts` 加对应 alias，注意 `echarts/*` 深路径
      与 `@base-ui/react/*` 子路径必须逐条覆盖）。不允许 `exclude` 掉报错文件。
- [ ] 3. 修 run 里另外三处真红：`6.1/6.2` 的 kit `@` 别名用例、`no user-facing zh-CN
      string carries a retired unit name`、`ability catalog: ≥12 条 ability 带界面声明`。
      每条都要说明是「代码错」还是「断言过时」，不许直接改期望值了事。
- [ ] 4. 负例自证：把第 2 步的修法撤掉一处（例如删掉根 `package.json` 里 chat-kit 那条），
      重跑 typecheck 必须重新报出 `TS2307`；恢复后再跑必须 0 错。把两次输出都记进 notes。
- [ ] 5. 原文跑 `npm run typecheck`、`node --test test/mobile-*.test.mjs`、
      `node scripts/mobile-parity-gate.mjs`，把结果写进 `notes/verification-<date>.md`
