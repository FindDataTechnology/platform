# Tasks — add-progress-feed

> 依赖：`add-personal-staff-fleet` 的书记岗已实化（否则没有 `d/<fleetId>/*` 可写）。
> 0 是硬前置：令牌与分区搞错，后面全是白干（写了但没人看得见）。

## 0. 落点与凭据（先验，再写代码）

- [x] 0.1 确认目标舰队 id 与成员 id（书记 `sta-clerk`），以及它的记忆命名空间应为
      `d/<fleetId>/shared`（服务端日志或 `/admin` 面读回，不靠推断）
      —— **2026-11-12 实测**：`fleet_1794463395632_v4ycrt` / 书记 `m_1794463396193_j8urbj`。
      判据订正：`POST /pages` 回的 `{"project":"shared","path":"shared/notes/<slug>.md"}`
      —— **`path` 是逻辑名义**（project + 类型目录），不是物理根；物理根仍是 `d-<fleetId>`。
      所以"看路径判断分区"不成立，唯一判据是成员令牌读回（见 0.4）。
- [x] 0.2 在**服务端**为 `sta-clerk` 铸一枚成员 deployment 令牌，落到本机 `~/.fd/progress-feed.env`（600）；
      令牌**只对这一个 deployment 有效**，NOT 平台令牌、NOT person 令牌
      —— 铸法 `memberTokenFor({packId: fleetId, memberId, ownerEmail})`：pod 内铸、`kubectl cp` 回传，
      令牌不经过任何终端输出。
      通路事实（订正设计假设）：本机连不上 `fd-memory` 的 ClusterIP，但 **NodePort 31899 走 tailnet 可达**
      （`http://100.64.0.14:31899` 未带凭据回 401），所以 env 里写 NodePort，不需要 port-forward。
- [x] 0.3 负例对照：用平台/runner 令牌打 `POST /pages`，确认返回 403 且 body 为
      `service_tokens_carry_no_data_plane_identity`（证明我们没走错面）
      —— **实测 403**，body 与原串一致。
- [x] 0.4 正例对照：用 0.2 的令牌写一张测试页到 `shared`，再用舰队成员身份 `memory_query` 读回，
      确认**读得到**（这是「写了但没人看见」的唯一判据）
      —— **实测读得到**：`GET /digest?project=shared&q=项目进度` 用同一枚令牌回 200 且命中。
      附带必须记住的一条：**主人面 `/api/memory/entries` 看不到它**（person 令牌读 `u/` 与遗留 `f/`，
      不读 `d/`）。把"主人面 0 命中"当"没写成功"是假红——verify 的 L3 因此拆成主人面/岗位面两行。

## 1. 进料器

- [x] 1.1 `scripts/progress-feed.mjs`（零依赖、无 LLM）：遍历仓库根（默认 `/Users/chengsishi/finddata`），
      逐 git 仓取 `branch` / `HEAD sha` / `HEAD 日期` / 改动数 / 未跟踪数 / 最近 3 条提交标题。
      **实测 66 个仓**。踩到的两个真 bug 已修：① `rel` 没传导致标题打成 `## undefined`；
      ② `status --porcelain` 把未跟踪产物并进「未提交」（paas 报过 4803），改为改动/未跟踪分列
- [x] 1.2 openspec 段：取未归档变更名 + `tasks.md` 的 `x/y` 计数（实测 147 个在途变更）
- [x] 1.3 handoff 段：只收显式命名（`handoff-*.md` / `*-handoff*.md`）的标题；不读其它 docs（实测 33 个）
- [x] 1.4 合成一张页：标题 `项目进度 · <as_of>`；**两级排布**——最近 12 个仓详列（每仓带 sha/时间/改动/
      提交/在途变更），其余一仓一行。理由：单级详列在 66 仓下会截掉 40 多个仓，
      而「全线都在」比「前 10 个仓很详细」更有用（实测正文 7.9k 字符，66 仓全覆盖）
- [x] 1.5 状态段：`ok|partial|failed` + 逐源计数 + 失败原因
- [x] 1.6 预算：正文 12000 字符、每仓 8 行；超限截断并标注 `…（已截断，共 N 行）`
- [x] 1.7 `--dry` 模式（另有 `--root` / `--limit` 供冒烟）

## 2. 写入

- [x] 2.1 `POST <CELL_MEMORY_URL>/pages`，`{project:"shared", title, body, metadata}`
- [x] 2.2 `metadata` 四键：`kind=progress`、`as_of`、`source_head`（`<repo>@<sha>` 前 5 条）、
      `authored_by=agent:progress-feed`，另加 `feed_status`
- [x] 2.3 失败处理：不重试到成功；非零退出（整轮无仓 → 1；写入失败 → 2）；不写失败页。
      **失败信息带坐标**（实测：`写入 http://127.0.0.1:9 失败 · project=shared · 原因=bad port`——
      原来只打 `fetch failed`，那种报错半夜判不出是 URL 错、令牌过期还是服务没起）
- [x] 2.4 幂等说明写进文件头（写面追加、无 supersede、重复运行会多页）

## 3. 调度

- [x] 3.1 launchd plist（或 cron）：每 12 小时一次；`RunAtLoad` 关（避免开机即刷）
      —— `~/Library/LaunchAgents/tech.finddata.progress-feed.plist`，`StartCalendarInterval`
      09:05 / 21:05，`RunAtLoad=false`，已 `launchctl bootstrap` 且 `plutil -lint` 通过
- [x] 3.2 日志落 `~/.fd/progress-feed.log`，保留最近 N 轮
      —— 运行器 `~/.fd/progress-feed-run.sh` 写 `run start` / 进料器输出 / `run end exit=N`，
      超 200KB 自动截尾（判据只看最后几轮，不留无限增长）
- [ ] 3.3 醒来自动补跑：`launchd` 的 `StartCalendarInterval` 在睡眠期间错过的任务会在唤醒后补一次，
      验证这一点（关盖 2 小时再打开，看是否补上）
      —— **未验**：这条只能在真实合盖/唤醒窗口里观察，我不伪造。
      plist 已用 `StartCalendarInterval`（不是 cron），机制上支持补跑，但"机制存在"不等于"实测过"

      归档豁免：2026-11-16 需要真实合盖 2 小时再开盖的观察窗口，agent 无法制造也不该伪造；
      替代证据只到「机制在场 + 每轮都跑起来」这一层：plist 用 `StartCalendarInterval`（不是
      cron，launchd 的日历定时器在唤醒后会补跑一次性触发），而 2026-11-16 13:2xZ 实测
      `launchctl print` 给出 `runs=1 last exit code=1`（当日 09:05 那次排期确实触发过，
      红因是 pod 侧见下）、修完运行器后手工实跑 `RC=0` 并写出 `progress/notes/016c776b.md`
      （`as_of=2026-11-16T06:00:33Z`）。**这条豁免会自然过期**：下一次合盖唤醒后看
      `~/.fd/progress-feed.log` 里有没有一轮 `run start` 的时刻**晚于唤醒时刻**即可判定，
      届时无论红绿都不再有豁免余地。

## 4. 消费者接线

- [x] 4.1 书记 persona 增一段：引用进度必须报 `as_of` 与距今；超过 **36 小时**必须声明「进度可能已过期
      （上次进料 X 前）」；没有进度页时回答「进度未知：进料未接通」
- [x] 4.2 阈值写成 persona 里的一句话常量（不做新配置项），改阈值 = 改 persona（可追溯）
- [x] 4.3 幕僚长 persona 增一句：转述进度必须带 `as_of`，不许剥掉时间戳再转述

## 5. 验证（先证明能红）

- [x] 5.1 造一个"零仓可读"的场景（`--root /tmp/empty-feed-root`），确认 `FAILED: 没有可读的 git 仓`、
      退出码 1、**不写页**
- [x] 5.2 造一个"openspec 不可读"的场景，确认状态 `partial` 且计数为 0 + 原因在页里
      —— **2026-11-12 实测，并且先红了再修**：把某个 `openspec/changes/<name>/tasks.md`
      做成**目录**（`readFileSync` 必抛 EISDIR），新测试
      「unreadable tasks.md is marked on the page」**先红**——因为 `openspecBlock` 的 catch
      是空的，行上只留变更名，"tasks.md 坏了"与"这个变更没任务"在页上完全同形。
      修法：catch 里把原因写进行
      （`· ⚠ 读不到 tasks.md（EISDIR）`），并把"读得到但 0 条任务"另标一档
      （`· 读得到但 0 条任务`）——两种 0 不是一回事。修后 10/10 绿，
      且断言"失败不污染邻居"（同仓正常变更仍带 `3/5`）。
      **口径说明**：这条钉的是"原因在页里"与"计数为 0"；`status` 字段本身由
      **仓库级**失败驱动（`repoBlock.reason`），单个变更的 tasks.md 读失败不改整页状态——
      一个坏文件把整页降级成 partial 是过度反应。这个取舍写在测试注释里。
- [x] 5.3 把写面指向不可达地址，确认非零退出（实测退出码 2，报错带 URL 与原因）
- [x] 5.4 端到端：写完后用成员身份 `memory_query` 问「最近做到哪了」，确认回答**带 `as_of`**
      —— **2026-11-12 实测通过**（真回合，非 API 代替）：以 `user-preset-7`（书记）起会话提问，
      回答原文含「`as_of` **2026-11-12T06:58:00Z** ｜ 距今约 **4 分钟**（当前 07:02:12Z，
      未超 36 小时，无需过期声明）」，并给出页路径与逐仓 HEAD sha。
      **但结论的前提被改掉了，必须记下来**：起初按设计写进 `d/<fleetId>/shared`，
      书记**读不到**（它如实答「进度未知：进料未接通」，并列出自己实际读到的是主人 33 个分区）。
      根因（读码确认）：`ctx.composeMemberMcpPatch` 只在 `server/worker-slots.js` 的 `spawnWorker`
      被调用——**成员私有 patch 只挂 worker slot**；交互会话（网页/微信）跑在主 dsh 子进程上、
      用共享 patch = **主人 person 令牌**。所以"岗位在会话里读自己的分区"这条设计假设不成立。
      落点因此改为**主人根**（`project: progress`，person 令牌在 pod 内铸造、不出集群），
      `d/<fleetId>/shared` 只留给将来的 worker 载体回合。
      复跑配方见 `docs/personal-staff-runbook.md`（绝不把 person 令牌写到本机）。
- [x] 5.5 把 `as_of` 人为改旧，确认书记回答**开头自曝过期**
      —— **2026-11-12 实测通过**：写一张 `as_of = 2026-11-10T16:01:52Z`（约 38 小时前）的页
      （`progress/notes/44d9f5d2.md`），再问书记「最近做到哪了？」。它**自己算出 38 小时 > 36 小时阈值**
      并报出过期；更值得记的是它还**主动摆出页内矛盾**而不替人裁决：「`generated.at` 是 08:02:13Z，
      但页面 `as_of` 标 2026-11-10…正文里的提交时间却落到 2026-11-12——as_of 标注与正文不一致，
      我按页面标注如实报出，不判断它该算新还是算旧」。
      **测试后已恢复**：立刻跑一次真进料（`as_of 2026-11-12T08:12:15Z`，`b562a08b`），
      新鲜度回到阈值内。**副作用如实记**：那张陈旧页删不掉（写面 append-only、无 supersede），
      会一直留在 `progress` 分区里，书记以后仍可能再次报出这条矛盾——这不是故障，是追加写的代价。

- [x] 5.6 **两个写者的 metadata 口径不一致（2026-11-12 查实并修好）**
      —— 现象：书记报「进度页 metadata 无 `source_head` 键，只有 kind/as_of/authored_by/feed_status，
      与本岗位口径不符」。根因不是服务丢未知键，是**两条腿各写各的**：
      `scripts/progress-feed.mjs` 的成员令牌分支写 `source_head`，而会话里书记真正读到的那张页
      是 **person 令牌分支**（`/data/staff/write-person-progress.mjs`，由 `~/.fd/progress-feed-run.sh`
      每 12 小时投进 pod 后执行）写的，那条腿根本没有这个字段。
      修法（**一处定义、两处共用**）：`progress-feed.mjs` 新增
      `export function sourceHeadOf(blocks, n = 5)`，成员令牌分支改用它；`run.sh` 在合成正文的同一步
      把 `sourceHeadOf(blocks)` 落成第五个参数传给 person 令牌写者，写者再放进 metadata
      （**没传就不写这个键**，不拿空串冒充）。
      **复验对准坏的那一处**：跑一次真进料 → 新页 `progress/notes/b41f222f.md`
      （as_of `2026-11-12T10:47:57Z`），日志 `POST /pages (person token, project=progress, source_head=yes) 200`；
      再问书记同一问题，它答「有 `source_head`」并**原样抄出前两项**
      `fd-paper-trading@0427ae5`、`paas-ir-cards@28307e589`。
      顺带复验时区口径：同一条回答给出「主人本地 18:47:57」（+8 正确）。

## 6. 归档前

- [x] 6.1 `openspec validate add-progress-feed --strict` 绿
      —— 2026-11-12 复核绿（四个 change 同时绿：本 change + staff-fleet + channels + runner）
- [x] 6.2 只 `git add` 本 change 的文件 + `scripts/progress-feed.mjs` + 种子改动（不 `-A`）
      —— 2026-11-16 复核：change 四件与 `scripts/progress-feed.mjs` 早在 `b5486a277`
      （2026-11-12）就已入仓（主工作树当时停在落后 `gitee/main` 的特性分支上，那四个文件
      在那里显示为 untracked，是**分区差异不是丢失**——已逐字节比过，与 `gitee/main` 上
      那份完全相同）。本轮补的是**此前任何 ref 上都没有**的两个宿主脚本：
      `scripts/progress-feed-run.sh`（launchd 调用的运行器）与 `scripts/staff-write.mjs`
      （pod 侧写入腿）——`git log --all --` 对两者都是零命中，属「只活在宿主上」的孤儿，
      巡检闸⑧只能对它们报事实、无法比对。只 `git add` 这几个路径 + 本 `tasks.md`，未 `-A`。
