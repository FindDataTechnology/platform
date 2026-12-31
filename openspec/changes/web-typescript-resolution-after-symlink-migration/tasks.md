# tasks — web-typescript-resolution-after-symlink-migration

- [x] 1. 复现并钉死基线：`npm --prefix web run typecheck` 必须报出 ≥23 个 `TS2307`，
      并按模块名分组打印（chat-kit / @xyflow/react / echarts/* / react-markdown /
      react-i18next / @base-ui/react/*）；把输出存到 `notes/before.txt`
      - 验证：`notes/before.txt`（50 行原文）= `TS2307` × 23 / `TS2305` × 10 / `TS7006` × 16 / `TS7031` × 1；
        按模块名分组见 `notes/verification-2026-12-31.md` §1（14 个模块 specifier：react-i18next ×4、
        @xyflow/react ×4、echarts/* ×8、@base-ui/react/* ×2、chat-kit ×1、facet-components ×1、
        react-markdown ×1、两条 symlink 相对导入 ×2）。
- [x] 2. 修解析：让从 `packages/**` 真实位置出发的裸模块导入能找到依赖。二选一并说明理由
      （推荐 A：在根 `package.json` 补上这批 peer 的真实依赖条目 + 更新根 lock，使
      `packages/**` 往上走能命中根 `node_modules`；B：在 `web/tsconfig.json` 的 `paths`
      为每个模块加映射，并在 `web/vite.config.ts` 加对应 alias，注意 `echarts/*` 深路径
      与 `@base-ui/react/*` 子路径必须逐条覆盖）。不允许 `exclude` 掉报错文件。
      - 选择 **A**：根 `package.json` devDependencies 新增 `@base-ui/react`、`@finddatatechnology/chat-kit`、
        `@xyflow/react`、`echarts`、`react`、`react-dom`、`react-i18next`、`react-markdown`（与
        `web/package.json` 同版本段），根 `package-lock.json` 追加 89 条包记录（0 删除）。
      - 另补：`web/tsconfig.json` 加 `@finddatatechnology/facet-components` 精确映射到
        `./node_modules/@finddatatechnology/facet-components`（与 `facet-components-surface-exports.d.ts`
        的 module augmentation 落到同一文件），并删掉与 `include` 等价的冗余 `exclude` 键；
        `packages/core/src/shared/components/domain/AbilityDetailView.tsx:27-28` 两条 symlink 相对导入改为
        `@platform/core/...`（同共享源码既有写法）。
      - 验证：`npm run typecheck` exit 0、`error TS` 0；`npm ci --dry-run --ignore-scripts`（临时目录）exit 0；
        见 `notes/verification-2026-12-31.md` §2。
- [x] 3. 修 run 里另外三处真红：`6.1/6.2` 的 kit `@` 别名用例、`no user-facing zh-CN
      string carries a retired unit name`、`ability catalog: ≥12 条 ability 带界面声明`。
      每条都要说明是「代码错」还是「断言过时」，不许直接改期望值了事。
      - 定性：6.1 = 断言过时（add-surface-contract 3.3 已把 facet/web 从 `@`/WEB_SRC 迁到
        `@platform/core`）；6.2 = 夹具过时（esbuild 单文件 alias 不兼容迁移后的子路径导入，改源码目录 alias）；
        zh-CN = **代码错**（17 处新文案写回停用词「功能集」，按 `docs/creating-packs.md:30` 改回「智能体」）；
        ability catalog = **数据错**（domains.json 两条 ability 的 widgets 是字符串、memory/ciyuan 的
        ops 误抄 rbac，按 `platform-board-spec.js` 与 `board-ops.js` 修正两份 domains.json）+ 一条断言过时
        （`5e9dc6b29d` 新增的 `title_i18n` 未进 deepEqual 期望）。
      - 验证：`node --test scripts/test-facet-conversation-smoke.mjs` 3/3 pass；
        `node --test scripts/test-facet-shell-labels.mjs` 11/11 pass；
        `node --test test/ability-interface-catalog.test.mjs` 3/3 pass。详见 notes §3。
- [x] 4. 负例自证：把第 2 步的修法撤掉一处（例如删掉根 `package.json` 里 chat-kit 那条），
      重跑 typecheck 必须重新报出 `TS2307`；恢复后再跑必须 0 错。把两次输出都记进 notes。
      - 验证：删根 `package.json` 的 `@finddatatechnology/chat-kit` 条目 + 本地对应链接后
        `npm --prefix web run typecheck` exit 2：11 个 error（1 × TS2307 `@finddatatechnology/chat-kit` + 10 × TS2305）；
        恢复后 exit 0、0 个 error。两次输出记录见 `notes/verification-2026-12-31.md` §4。
- [x] 5. 原文跑 `npm run typecheck`、`node --test test/mobile-*.test.mjs`、
      `node scripts/mobile-parity-gate.mjs`，把结果写进 `notes/verification-<date>.md`
      - 验证：`npm run typecheck` exit 0；`node --test test/mobile-*.test.mjs` 215 pass / 0 fail；
        `node scripts/mobile-parity-gate.mjs` verdict=pass（classified=48 unclassified=0）；
        验收脚本 `acceptance/web-typescript-resolution-after-symlink-migration.mjs` exit 0 ALL PASS。
        完整记录见 `notes/verification-2026-12-31.md` §5。
