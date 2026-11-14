# Tasks: enumerate-the-whole-unit-suite

## 1. 审计（已完成，数字即证据）

- [x] 1.1 全仓枚举 `*.test.*` 并逐目录判定归属 —— 验证：`git ls-files | grep -E '\.test\.(mjs|cjs|js)$'`
  得到 `scripts`(673 匹配 `test-*.mjs`) / `lib`(8) / `test`(12) / `agent-runner/test`(6) / `app/test`(7) / `miniapp`(9)
- [x] 1.2 实跑三个孤儿目录 —— 验证：`lib/` **129/129**、`agent-runner/test/` **37/37**、`test/` 69/79（两文件红）
- [x] 1.3 定位两处红因 —— 验证：`memory-dashboard.test.mjs` 是桩缺 `Tabs` 导出（`MemoryPage.tsx:16`）；
  `supply-instance-report.test.mjs` 是 vitest 语法而**仓里无 vitest**（root/app/web/miniapp 全查过）
- [x] 1.4 miniapp 同形态 —— 验证：`test:unit` 手写 7 路径 / 实有 9 文件；按目录 glob 跑 **107/107 绿**

## 2. 一处定义，四处枚举

- [x] 2.1 `scripts/unit-shard.mjs`：`unitFiles()` 改为 `UNIT_DIRS` 目录并集，保留 `--list` / `--list-runnable`
  —— 验证：`--list-runnable` **698** 个可跑文件，`--check-split 8` 报「严格划分、最大差 1」
- [x] 2.2 新增 `// lane-skip:` 标记与 `declaresLaneSkip()`，跳过项沿用「逐个点名」日志
  —— 验证：离线跑仍在跳 `scripts/test-trading-fleet-consistency.mjs` 并打印文件名
- [x] 2.3 `package.json` 的 `test:unit` 收敛到 `node scripts/unit-shard.mjs --run --shard 1/1`
  —— 验证：不再自己写一份 glob（本地与 CI 同一份定义）

## 3. 两处腐坏修好

- [x] 3.1 `test/memory-dashboard.test.mjs`：桩补 `export const Tabs = () => null;`
  —— 验证：`node --test test/memory-dashboard.test.mjs` **9/9**
- [x] 3.2 `test/supply-instance-report.test.mjs`：vitest → node:test + `assert/strict`
  （`toBe`→`assert.equal`、`toEqual`→`assert.deepEqual`、`toContain`→`assert.match`）
  —— 验证：**6/6**，且 `test/` 整目录 **84/84**

## 4. 闸改成正向判据

- [x] 4.1 `scripts/test-unit-shard-coverage.mjs`：删掉「都在 `scripts/` 下」这条把缺陷写成契约的断言
  —— 验证：改为断言「文件列表 == 声明目录并集」＋「目录归属集合相等」
- [x] 4.2 新增两条断言：临时仓里放一个 `lib/*.test.js` 必须被 `unitFiles()` 拾到；
  仓内任何 `*.test.*` 不在枚举里且不属于别的车道即失败（`OTHER_LANES` 逐条写归属理由）
  —— 验证：`node scripts/test-unit-shard-coverage.mjs` 全绿；把 `test/` 从 `UNIT_DIRS` 删掉能转红（红证）

## 5. miniapp 同一形态

- [x] 5.1 `miniapp/package.json`：`test:unit` 由 7 个手写路径改为目录 glob
  —— 验证：9 文件 **107/107**（原先 `recorder` / `talk-gesture` 永不执行）
- [x] 5.2 `.github/workflows/miniapp-ci.yml`：unit 步改 `npm --prefix miniapp run test:unit`
  —— 验证：不再只跑 `test:markdown` 单文件

## 6. 验收

- [x] 6.1 `openspec validate enumerate-the-whole-unit-suite --strict` exit=0
- [x] 6.2 推送 main 并在镜像发一轮 CI（run 43637301859，11/11 job 全绿）：8 片各报 87–88/700 个文件
  （700 = 701 全集 − 1 个 workspace-only），`--check-split 8` 严格划分、e2e 预算闸照常判
- [x] 6.3 归档（先备份 `/tmp/openspec-backup-20261115-…`）：`Totals: + 0, ~ 2, - 0, → 0` 与 delta 的
  两个 requirement 一致；归档后 `openspec validate ci-pipeline --type spec --strict` 有效
