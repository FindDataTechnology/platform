# recruitment-local-executor 任务清点（2026-12-07，Lane ER5，只读清点）

- 基线：openspec `gitee/main@069a49dcce7ab48d76ca24dcfa67bd7ebbe6c6bb`（动手前 `git fetch gitee main` 实测一致）。worktree `/tmp/er5`，分支 `lane-er5/rle-status`，`git merge-base --is-ancestor gitee/main HEAD` = true。
- 方法：`git show gitee/main:changes/recruitment-local-executor/tasks.md > /tmp/rle-tasks.md`；正则 `^\s*- \[([ xX])\]` 逐行计数。
- 计数：**总 58 / 已勾 50 / 未勾 8**。
- 分类计数：CODE 5 / EGO 2 / DEPLOY 1 / ENV 0 / HUMAN 0。EGO 两项同时受 ENV 依赖（专用 BOSS/领英测试账号未登记），为避免重复计数主类记 EGO。
- 本 lane **未修改任何勾选状态**，也未出片/滚 tag；v11 上产窗口内只做证据与清点。

## 未勾项逐条（原文截断 100 字）

| 编号 | 行号 | 原文（100 字内） | 分类 | 依据 / 解除条件 |
|---|---:|---|---|---|
| 2.5 | 18 | 2.5 状态机：`awaiting_confirmation`→`queued`→`claimed`→`running`→终态；租约 60 秒、心跳 15 秒；租约过期且 `result` 为空才回  | CODE | 状态机/租约与迁移表单测，离线可做。本地 fd-recruitment-mcp 已有 tests/test_state_machine.py；需核 origin/main 对齐并补证据再勾。 |
| 2.6 | 19 | 2.6 并发：`SELECT ... FOR UPDATE SKIP LOCKED` 领取；同一设备只允许一个 `claimed`/`running`；同一岗位唯一约束。验证：10 并发 claim  | CODE | FOR UPDATE SKIP LOCKED + 10 并发 claim，离线可做（需本地 PG 或等效夹具）。本地 store.py/intents.py 已有相关实现，需核证据。 |
| 2.8 | 21 | 2.8 云端限流：每用户每来源 60 秒 1 次、每天 20 次；批量 `batch_not_supported`；`write_enabled` 关闭 `write_disabled`。验证：单测覆 | CODE | 限流 60 秒/20 次/批量/开关单测，离线可做。本地已见 tests/test_rate_and_switch.py，需核证据。 |
| 8.2 | 72 | 8.2 状态机/租约单测：非法迁移、并发 claim、租约过期、结果后过期、unknown 不重排。验证：覆盖 12 条迁移。 | CODE | 12 条迁移单测，纯离线；宜与 2.5/2.6 同批改。 |
| 8.7 | 77 | 8.7 真实 BOSS 验收：测试招聘账号发布测试岗位，测试求职账号投递一次；确认 `submitted`、`boss me --section deliver` 可见、事件落账。验证：截图 + 事件 | EGO | 真实 BOSS 写操作 + 截图/事件 id，须 ego 真身份；同时受 ENV 阻塞（需专用招聘/求职测试账号，docs/TEST-ACCOUNTS.md 未登记）。v11 上产后由主窗口跑。 |
| 8.8 | 78 | 8.8 真实领英验收：测试公司页发布 Easy Apply 测试岗位，测试账号提交一次；确认 `submitted=true`、`get_saved_jobs(stage="applied")` 可见 | EGO | 真实领英 Easy Apply 写操作 + 截图/事件 id，须 ego 真身份；同时受 ENV 阻塞（专用个人号 + 公司主页管理员，见 notes/2026-12-07-8.8-acceptance-prereqs.md）。v11 上产后由主窗口跑。 |
| 8.9 | 79 | 8.9 结果未知演练：mock `ACTION_UNCONFIRMED`，确认页面显示未知、无自动重试、核对命令可用。验证：演练记录。 | CODE | mock ACTION_UNCONFIRMED + 本地页面演练，离线可完成，不需生产。 |
| 9.3 | 85 | 9.3 监控：`intent_created/confirmed/submitted/already/unknown/blocked`、`bridge_online`、`claim_latency_p | DEPLOY | 需生产 dashboard + 告警演练；v11 上产后由主窗口跑。 |

## 可离线接手的 CODE 项

- `2.5` — 状态机/租约与迁移表单测，离线可做。本地 fd-recruitment-mcp 已有 tests/test_state_machine.py；需核 origin/main 对齐并补证据再勾。
- `2.6` — FOR UPDATE SKIP LOCKED + 10 并发 claim，离线可做（需本地 PG 或等效夹具）。本地 store.py/intents.py 已有相关实现，需核证据。
- `2.8` — 限流 60 秒/20 次/批量/开关单测，离线可做。本地已见 tests/test_rate_and_switch.py，需核证据。
- `8.2` — 12 条迁移单测，纯离线；宜与 2.5/2.6 同批改。
- `8.9` — mock ACTION_UNCONFIRMED + 本地页面演练，离线可完成，不需生产。

> 注：2.5/2.6/2.8 在本地 fd-recruitment-mcp 已见实现与测试文件，未逐项核 origin/main 对齐与测试结果；接手 lane 须先核证据再勾，不得凭本清点勾选。
