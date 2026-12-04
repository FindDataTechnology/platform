# Tasks

## 1. staging 复制

- [x] 1.1 在 cellRoot 内建唯一 staging 根（`.migrate-<userId>-<pid>-<ts>`），把所有 plan 目标映射到 staging（越界即报错）。
- [x] 1.2 复制失败 → 删除 staging 并 `fail("copy failed part-way …")`，最终目标不动。

## 2. 校验与提交

- [x] 2.1 `--stamp-unowned` 在 staging 的 app.db 上执行（提交前完成）。
- [x] 2.2 文件数校验在 staging 上做；不一致 → 删除 staging、不动最终目标。
- [x] 2.3 校验通过后按顶层条目 rename 到 cellRoot；失败则回滚已移动条目并 fail。
- [x] 2.4 成功后清理 staging；再次运行仍被「target not empty」拒绝（防叠加不变）。

## 3. 验收

- [x] 3.1 新增 `scripts/test-migrate-atomic.mjs`：chmod 000 源 dsh → 复制中途失败；断言无半成品、无 staging 残留。
- [x] 3.2 同一 cell root 修好权限后重跑成功，workspace/data/mcp.json/dsh/runtime/packs.db/mp-bindings.json 全部落位。
- [x] 3.3 第三次运行仍报 `target not empty`；`node --test scripts/test-migrate-atomic.mjs` 全绿。
