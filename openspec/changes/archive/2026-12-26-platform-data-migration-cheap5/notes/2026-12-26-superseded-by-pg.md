# 2026-12-26: platform-data-migration-cheap5 → SUPERSEDED (PG-only)

**结论：作废，不再作为阻塞项；旧「SQLite app.db 停写 rsync 到 cheap-5」前提已被 platform PG-only 取代。**

## 证据

- **代码/架构**：`lib/platform-pg-url.js` / `lib/platform-store.js` 已是 PG-only fail-closed（仅测试夹具/显式迁移源允许 SQLite）；`docs/fix-log.md` 12-26 两行记录 platform/zhiyu/FACET 本地持久化切 PostgreSQL，131 tests pass、probe A1–A7 PASS、数据目录 0 个 `.db`。
- **生产配置**：platform pod 注入 `PLATFORM_PG_URI`（secret `platform-pg-env`）与 `ZHIYU_DATABASE_URL`；2026-12-26 重启后日志打印 `[platform-pg] main/clusters/task_flows/fleets → Postgres schema ...`，并完成 `PG baseline DDL applied ... migrations recorded to v158`。
- **旧 SQLite 文件不再使用**：cheap-7 `/opt/platform` 的 `data/app.db`（924M）mtime 停在 12-08，`cells/1da519d4c1c0bf89/data/data/app.db`（2.93G）mtime 停在 12-23，`trace.db`/`fleets.db`/`knowledge.db` 同属旧库；在旧 pod 与迁到 cheap-4 后的新 pod 内扫 `/proc/*/fd`，打开的只有 `/data/cells/{broadcasts,cells-registry,share-tokens}.db*` 这几个小库，没有这些旧大库。
- **真实迁移验证（非 DB 部分）**：2026-12-26 17:04–17:07 CST 将 `/opt/platform` 只同步非 DB 活跃数据（跳过 4.45G 旧 SQLite 大库）与 `/opt/patch-dsh-home` 到 cheap-4，platform 在 cheap-4 上以 PG 启动成功：`platform-57dc9849c5-xdv5r 2/2 Running`、`/healthz` 200、`https://platform.finddatatech.cloud/healthz` 200、`/api/config` 200（kernel 五路由 true），说明历史 SQLite 文件并非运行必需。
- **旧数据保留**：cheap-7 上 5 个 >50M 旧 `.db` 已就地 `gzip -1` 保留（`*.db.gz`，`gzip -t` 全部 OK），未删除；cheap-4 未复制这些旧库。cheap-7 磁盘从 84%→73%。

## 未做/不作事项

- 不再执行 cheap-5 SQLite 迁移；不再验证「cheap-5 cells 数=35 / app.db md5」。
- 非 DB cell 数据落点与解钉由 `platform-single-node-unpin` 完成并记录（`notes/2026-12-26-executed.md`）。