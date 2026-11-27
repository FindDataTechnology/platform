# 让人真的能叫它「多租户」：cell 隔离与角色越权的十条

## Why

`docs/audit-ponytail/01-paas-backend.md` 是 2026-11-09 对 paas 后端做的一次审读，结论不是
「有几个 bug」，而是**这个平台今天在安全评审里没法被称作多租户隔离**：网关、全部 cell、
全部数据在同一个容器、同一个 OS 用户、同一棵文件树下，而每个 cell 都握着能冒充别的 cell
的凭据。审计里六条 Must fix 有两条是「泄露租户数据」，四条是「一个租户（或一个匿名请求）
能把整个平台打停 / 清空」。

本 change 就是把那份审计里**必须修**的十条落成可验收的条目，交给 paas 目录自己的实现会话。
它不改任何代码：本仓的规矩是「按工作区分工，改动落在 paas 目录的会话里做」（见
`harden-ponytail-p0` 的 proposal §转出与 `reports/decision-brief.md`）。

## What Changes

- **新增能力 `cell-isolation`**：把「租户之间不可互相冒充、不可互相读、不可互相拖垮」写成
  十条可判定的需求（审计 01 的 6 条 Must fix + 4 条 Should fix），每条带 WHEN/THEN 场景。
- 覆盖的范围（对应审计 01 的小节号）：
  - §Must fix 1 — 每 cell 一个凭据、每个 cell 根目录自己的 uid（`700`），`shareProcessNamespace`
    不再是「读邻居 `/proc` 的入口」
  - §Must fix 2 — 角色写入的身份取自凭据，**不从请求体取 email**
  - §Must fix 3 — 匿名 webhook 的 botId→cell 解析不许扫全盘 app.db
  - §Must fix 4 — 每个 cell 的 `app.db` 有备份、有保留、有写下来的恢复步骤
  - §Must fix 5 — 生产清单给网关容器设 `CELL_DATA_ROOT`，且启动时缺它就拒绝启动
  - §Must fix 6 — 迁移失败必须让进程退出；`/api/ready` 必须反映数据库就绪而不只是 agent
  - §Should fix 7 — 备份用 `.backup`，不许对活库 `cp`（含 `-wal`/`-shm` 三文件三时刻）
  - §Should fix 8 — 平台容器声明 limits；空闲 cell 被回收而不是常驻
  - §Should fix 9 — 日志不许写租户消息正文（写形状：id / 长度 / chat key hash）
  - §Should fix 10 — 销毁失败即中止（tombstone 写失败不许继续 `rm -rf`）

## Impact

- **不改动任何线上状态**：本仓不 apply、不滚版、不建 Secret；实现与上线由 paas 目录的会话做。
- 影响面按审计的量级：`accounts` 49 行（43 active）与 `api_keys` 167 行（164 有效）所在的多租户
  平台；血缘上等同于「一次错判 = 全租户」的那类改动，所以每条都要求可回滚点写在 tasks 里。
- 与 `harden-ponytail-p0` 的关系：那份 change 的 6.1 就是把这一批转出到 paas；本 change 是它的
  承接件，`harden-ponytail-p0` 因此可以归档。

## 不在本 change 内

- 审计 01 的 Nice to have（§Nice to have）不计入验收，留作后续顺手项。
- sub2api 的明文密钥库（审计 09 §2 的发现）：那是另一个仓的鉴权核心重构，
  `harden-ponytail-p0` 里已单独留痕，不在本 change。
