# 个人幕僚团 · 上线 runbook

> 五步，每步都有**判据**（不是"跑完了"）。全部命令在 `paas/` 下执行。
> 相关 change：`add-personal-staff-fleet`、`add-progress-feed`、`add-staff-fleet-channels`；
> `add-runner-on-cheap9` 已后置，不在本 runbook 内。

---

## 第 0 步 · 拿主人自己的 cookie

```bash
export PLATFORM_URL=https://<你的 cell 入口>
export PLATFORM_COOKIE='<从浏览器复制整条 Cookie>'
```

**为什么必须是本人**：内部桥只开七条 POST，`PUT /delegation-policy` 不在其中；机器身份调它必然 401。
这一步没有替代方案，也不该有。

---

## 第 1 步 · 实化五岗

```bash
node scripts/staff-fleet-apply.mjs --dry      # 先看计划：5 预设 + 1 队 + 5 岗 + 3 条边
node scripts/staff-fleet-apply.mjs            # 真跑（幂等：已存在的跳过并报）
```

**判据**：输出里有五行「岗位已建」；重复跑第二次时五行都变成「已存在，跳过」。

**注意**：审计官建岗的前置是「至少一个委托域已授予」。没有就 400，脚本会把服务端原话打出来
（`auditor requires a configured mandate — configure one domain first`）——这时候先做第 2 步再回来。

---

## 第 2 步 · 授域（改的是你的授权边界，只能你做）

```bash
curl -s -X PUT "$PLATFORM_URL/api/fleets/delegation-policy" \
  -H 'content-type: application/json' -H "cookie: $PLATFORM_COOKIE" \
  -d '{"scope":"cell","mandate":{"version":2,"domains":{
        "ops":{"mode":"draft"},
        "external-comms":{"mode":"draft","limits":{"count":3}}
      }}}'
```

**两个坑**：

1. **`mandate` 是整块覆盖**——必须把已有的 `ops` 一起带上，否则会把现有的 `ops=draft` 写没。
2. 先 `draft` 不要更高档：`draft` 只出草稿、不发。判断它答得对不对不需要任何发送权限。

**判据**：`GET $PLATFORM_URL/api/fleets/delegation-policy` 里能看到两个域，档位都是 `draft`。
做完这一步**再回去跑第 1 步**建审计官。

---

## 第 3 步 · 进度进料

**3a. 落点先说清（2026-11-12 实测订正，别按旧稿做）**

进度页必须落在**会话读者真正能看到的根**上。实测：

| 读者 | 用什么身份 | 看得到的根 |
|---|---|---|
| 网页/微信会话（主 dsh 子进程） | **主人 person 令牌**（共享 patch） | 主人根（`u/`） |
| 舰队任务回合（worker slot，`carrier:"worker"`） | 成员 deployment 令牌（私有 patch） | `d/<fleetId>/<memberId>` 与 `d/<fleetId>/shared` |

原因：`ctx.composeMemberMcpPatch` 只在 `server/worker-slots.js` 的 `spawnWorker` 被调，
**成员私有 patch 只挂 worker slot**；交互会话永远用共享 patch。
所以写进 `d/<fleetId>/shared` 的页，网页/微信里问只会得到「进度未知：进料未接通」
（书记会如实这样说，并列出它实际读到的是主人分区——这是正确行为，不是故障）。
当前落点 = **主人根 `project: progress`**。

**3b. 本机只存窄令牌**

```bash
# ~/.fd/progress-feed.env（600）——只放成员令牌（窄），留给将来的 worker 载体
CELL_MEMORY_URL=http://100.64.0.14:31899   # NodePort 走 tailnet；ClusterIP 本机不通
CELL_MEMORY_TOKEN=…                        # 成员 deployment 令牌；不是平台令牌、不是 person 令牌
```

**为什么平台令牌不能放本机**：那枚能铸任意身份，放到笔记本上等于把整个记忆库的写权放到会被带走的机器上。
**为什么 person 令牌也不放本机**：它是主人的全量记忆身份。所以**写主人根这一步在 pod 里做**——
person 令牌在 pod 内铸造、用完即弃，不过网络、不落本机。

**3c. 一条命令（本机扫、pod 内写）**

```bash
~/.fd/progress-feed-run.sh        # launchd 每 12 小时也调它
tail -3 ~/.fd/progress-feed.log   # 判据：POST /pages (person token, project=progress) 200
```

脚本自己做三件自愈（pod 会滚动）：重建 `/data/staff`、重挂 `node_modules → /app/node_modules`、
重投 `~/.fd/staff-write.mjs`。

**判据**：日志出现 `POST /pages (person token, project=progress) 200` 且 `run end exit=0 as_of=…`。
**`as_of` 不前进就是故障信号**——失败时不写"失败页"（真失败时也写不出）。

---

## 第 4 步 · 体检

```bash
node scripts/staff-fleet-verify.mjs
```

三层逐层报，退出码 0 = 可用：

| 层 | 看什么 | 常见失败含义 |
|---|---|---|
| L1 结构 | 五岗齐 / 审计官在 / 无定时回合 / 审计官不在编导边 | 缺岗 = 第 1 步没跑完；审计官缺 = 第 2 步没做 |
| L2 授权 | 几个域、各什么档位 | 空 = 第 2 步没做，对外只能给建议 |
| L3 记忆 | **主人根**的进度页数与 `as_of` | 0 张 = 第 3 步没接通（网页/微信会答"进度未知"） |

**4b. 真实回合复跑配方**（L3 里那条"已实测"的复现办法）

```bash
kubectl exec <pod> -c platform -- sh -c 'cd /app && node /data/staff/live-turn.mjs \
  user-preset-7 "最近做到哪了？只回答项目进度，并注明这份进度的 as_of 与距今多久。" 200000'
```

三个实测踩过的坑：

1. **预设 id 是 dsh 侧归一化后的**：`user.preset-7` → **`user-preset-7`**（`rosterPresetId` 把非字母数字换成 `-`）。
2. **就绪不能用 `ready` 帧判**：它只在开机完成那次广播给当时已连上的客户端。也不要看 `current_model`
   （连接时无条件发）——据此判断会撞 `Agent is still initializing`，那一轮白跑。
   可靠判据是问一个只在 ready 时才答得出的：`list_presets`。
3. **取文用 `blocks[].kind === "text"`**（不是 `type`），且最后一条常是工具块——要汇总全部文本块。

---

## 第 5 步 · 三面接入

| 面 | 动作 | 判据 |
|---|---|---|
| 网页 | 驾驶舱 `/fleets/<id>` 可读、会话可对话 | 五岗在岗者与编排图对得上 |
| 智语 | 建「我的幕僚团」空间，邀五岗，订阅舰队动态 | 报数/待拍板能以事件行流入；一键召唤能邀入成员 |
| 企微 | **可见范围收到仅本人** + bot 白名单填本人 userid + 工具开关 | 见下 |

**企微三件必须一起满足**（`add-staff-fleet-channels`）：

1. 企微后台把自建应用**可见范围收到仅本人**（IdP 侧，比平台白名单更外一层）
2. bot 的白名单填本人（空名单 = 工具不生效）。渠道页编辑弹窗里有「只允许这些发送者」输入框，
   一行一个；换行、英文逗号、中文逗号都能分。**企微填 userid，不是姓名**
3. 部署级 `BOTS_ALLOW_TOOLS` 打开

只满足其一不算接通。**先说一件事**：白名单为空时工具会停用，这是有意收紧；
如果你现有的 bot 有开着工具的，上这一步时会出现"工具没反应"——管理面会写明「因白名单为空而停用」。

**怎么知道白名单真的在挡人**：编辑弹窗里会显示「已拒绝名单外发送者 N 次（最近 …）」。
这条存在是有原因的——对发送者静默（不回"你不能用"，免得变成可探测的 Oracle），
但对你必须可数，否则"我把 userid 填错一位"和"通道坏了"看起来一模一样。

**群与白名单的交互（容易踩）**：bot 绑了智语房间时，群消息**同样先过白名单**——名单外的群成员
进不了房间。如果那个房间本来要招待访客，就别给这个 bot 设名单（改用房间自己的 guest 席与日预算闸），
二选一；两头都设了再问"为什么没人能说话"，答案就在这条。

---

## 回滚

| 想撤什么 | 怎么做 | 影响 |
|---|---|---|
| 撤团队 | 暂停并归档舰队 | 岗位与会话史保留 |
| 撤进料 | 停 launchd | 已写页保留；书记会因 `as_of` 变旧而自动报"可能已过期" |
| 撤微信 | 清空白名单 + 关 bot 工具开关 | 回合回到无工具；仍可对话 |
| 撤授权 | 把域改回 `advise` | 代理只给建议，不产出可执行动作 |

---

## 已知边界（别当成故障）

- **进料跑在你的 mac 上**：关机/休眠就停更。这是用 `as_of` 换掉"真常驻"的代价，规格里要求书记必须自曝过期。
- **进度页是追加的**：写面没有 supersede，每轮一张、标题带 `as_of`。旧页不会被删，靠新鲜度排序。
- **审计官读不到文档库**：它的工具面是七项只读白名单（不含 `search_library`），所以反例集必须写进永忆。
- **审计官不进编导边**：服务端 `auditor_not_orchestratable`；它盯的是拍板队列。

---

## 出片前的实情（2026-11-12 记，别绕开）

这一轮修的三件事**都还没上产**，线上跑的是旧的 `sha-240c595`。要发的时候有两条硬事实必须知道：

**1. 三个文件是"共享脏文件"，不能整文件提交**

本工作树是多会话共用的。我改的位置和别人的在途改动落在**同一个文件的不同块**里：

| 文件 | 我的改动 | 文件里还有别人的活线改动 | 能不能整文件提交 |
|---|---|---|---|
| `server/routes/delegation.js` | 23+/3−（`humanPriority`、`rosterPresetId` 折点） | 无 | **可以** |
| `task-engine.js` | 17+/1−（`claimedByPool` 计入在链） | 无 | **可以** |
| `server/fleet-reports.js` | 62+/1−（并发门 + `normalizeSelfIdentity`） | 无 | **可以** |
| `server/fleet-mcp.js` | 18+/1−（`selfIdentity` 自报） | 未发现 | 可以（提交前再核一次） |
| `server.js` | ~9 行（`fleetIdentity: identity` 传入 patch） | **有**（78/119/317/353/678/865/939/958 处） | **不行** |
| `dsh-profile.js` | ~14 行（fleet 行 env 注入 + 透传） | **有**（30/307/439/616/628/1432 处） | **不行** |
| `server/routes/fleets.js` | 4 行（`/report` 传 `selfIdentity`） | **有**（console 相关约 213 行） | **不行** |

整文件提交会把别人未完成的 console 代码带进生产镜像——按并发协定这是禁区。
三个"不行"的文件必须**按块挑**（`git add -p` 或等对方先提交）。

**2. 归因两段必须同版，且优先发**

| 顺序 | 内容 | 为什么这个顺序 |
|---|---|---|
| ① | `fix-report-attribution-concurrency`（并发门 + 自报身份） | 不修它，任何岗位的报数都可能记到别人卡上；"晨报上卡"不可能稳定成立 |
| ② | `fix-delegated-round-admission`（`humanPriority` + roster id 折点） | 不修它，委托轮要排 27–30 分钟，且点号 form 直接 `Unknown agent preset` |
| ③ | 容量（`TASK_WORKER_MAX` 2→3，或放宽 4 个 cadence） | 2 槽跑 6 个队列是硬事实；只做 ①② 会换谁挨饿 |

**滚动后必须复验三条**（别用邻近信号冒充）：

1. **两岗同时报数各归各卡**：并发时 `latestReport` 的 `undeclaredKeys` 不应出现别的岗位的槽位名；
   验法 = 看 `slots` 是否非空且键名属于本岗声明。
2. **委托轮多久开跑**：`task_*` 从入队到 `lastRun` 的间隔，以及 `queuedBy` 不再全是 `cadence`。
3. **`/api/ready` 不再因池内等待报 503**：并发排队时 `orphaned` 应为 0（池认领已计入在链）。

**④ 归因来源必须是 `self-report`（2026-11-12 补：这一条曾被我漏掉，代价是重出一次片）**

`GET /api/fleets/:id/turns` 每条回合的 `attribution.source` 取值是 `self-report`（自报，
最强）/ `turn`（唯一在飞回合）/ `task`（唯一带 sourceTag 的运行中任务）/ `preset`（本回合
preset，并发时已禁用）/ `ambiguous`|`none`（拒收）。

**判据**：滚版后出的轮次里，`source` 必须是 `self-report`；若仍旧是 `turn`，说明身份没送到
——别看"归因是对的"就收工，单回合下 `turn` 也会给出正确答案，它掩盖了通道失效。

**为什么第一版会失效（结构性，值得记住）**：`fleet` 在 `SHARED_SATELLITE_SERVERS` 里，一个
cell 只由 `mcp-satellite-host` 起**一份** stdio 子进程、被所有 runtime 共用。写进成员私有
patch 的 `env` 没有任何进程会继承（实测三个 `fleet-mcp.js` 子进程的 `FLEET_MCP_*` 全为 0）。
现役通道是 headers：patch 写 `X-Fleet-{Fleet-Id,Member-Id,Persona}`，中继逐请求读出来塞进
`tools/call` 的保留键 `__fleetIdentity`，卫星侧取它。**同一类"想给共用卫星加身份"的改动，
先问一句：这个配置项有进程会读吗？**

**这一轮已验证过什么（可作为发布的回归基线）**

- `node --test scripts/test-delegation-admission.mjs` → 7/7
- `node --test scripts/test-mcp-satellite-host.mjs scripts/test-member-mcp-patch.mjs` → 16/16
  （含两条新守卫：headers 身份到达卫星 / 伪造 `__fleetIdentity` 被剥掉）
- `node --test scripts/test-fleet-report-lane.mjs` → 50/50（含三条身份优先级）
- `node --test scripts/test-agent-delegation-a2a.mjs scripts/test-fair-queue-serial.mjs scripts/test-cluster-tasks.mjs` → 35/35
- 五次注入都证明能红（并发门 / 自报采纳 / fleet 行 env 注入 / header 写入 / 中继转发），备份用唯一名 + `cp` 还原
- 驾驶舱走查 `node scripts/walk-cockpit-brief.mjs` → 12/12（五岗、编排视图、KPI 卡「今日要事」「待你拍板」、晨报正文、无 JS 报错）
