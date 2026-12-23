# steward merge — tide-change-db-first（2026-12-24，BLOCKED 未合并）

- 台账（实时读面）：PG `127.0.0.1:5432/tide`，`tide admit --change tide-change-db-first` → exit 0，`missing: []`
- 分支：`drive/change-db-first` = `c8df2c1772`；`origin/main` = `c8df2c1772` → **零提交可合**（`git merge --no-ff` 输出 "Already up to date."）
- 结论：**BLOCKED(no-diff / partial-delivery)**，未归档、未 file merge pass

## 实测证据

1. 合并读面（`git -C <repo>`）：
   - `git rev-parse --short drive/change-db-first` → `c8df2c1772`
   - `git rev-parse --short origin/main` → `c8df2c1772`
   - `git log --oneline origin/main..drive/change-db-first` → 空
2. main 上实际只有 1.1 的产物（提交 `32d85d07ad` / `9b4cdf44fa` 已是 main 祖先）：
   - `lib/tide-change-store.js`（486 行，tracked）
   - `scripts/tide-pg-migrate.sql`（356 行，tracked）
   - `scripts/test-tide-change-db-first.mjs`（451 行，tracked）
3. 1.2 / 1.3 的交付物在 main 与全部分支上**均不存在**：
   - `scripts/tide-change-render.mjs` → `git log --all --oneline -- scripts/tide-change-render.mjs` 空，磁盘 MISSING
   - `lib/tide-change-store.js` 内无 render 相关导出/函数（`grep -n render` 空）
   - `scripts/tide-drive.mjs` / `scripts/tide-run-backlog.mjs` 内无 `tide-change-store` / `listChanges` 引用 → change 发现仍是文件面
4. 验收测试通过但覆盖面只到 1.1：`node --test scripts/test-tide-change-db-first.mjs` → 6 pass / 0 fail，用例全为 changes 表 DDL、状态机、setChangePhase、changeRowFromDir、backfillChangesFromDisk（无 render 用例、无 drive/run-backlog 派生用例）。

## 解除条件

1.2（`scripts/tide-change-render.mjs` 渲染 + 幂等测试）与 1.3（`tide-drive.mjs` / `tide-run-backlog.mjs` 改为从 PG `changes` 派生、去 change-level mode 特判）真正落盘并提交到 `drive/change-db-first`，把覆盖这两端的用例补进 `scripts/test-tide-change-db-first.mjs`（含旧实现红对照），然后重跑本合并卡。

## 备注：台账后端

`~/.facet/tide.db`（sqlite，367MB）与共享 PG `127.0.0.1:15432/tide` 都不含本波次；正在跑的泵写的是本机 PG `127.0.0.1:5432/tide`（`tide-pg-cutover.sh` 注释所述「运行中的泵继承旧环境」）。本卡审核按后者读面执行。
