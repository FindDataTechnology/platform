# Review — add-human-tide-board (card 4.1, BLOCK 解除复评轮)

- 角色：tide-reviewer（只出结论，不改代码、不合并、不勾 checkbox）
- change：`add-human-tide-board` · 分支 `integrate/tide` · 基线/HEAD `b369e2a85`
- 本轮性质：BLOCK 解除复评（operator 指定，非全量重审）。上一轮 review.md（aca1037a6，03:52）列 BLOCK1-4；本轮逐条实际复跑解除证据。
- 判词：**verdict: pass**（四条 BLOCK 全部解除，证据见下；遗留项为 should-fix / 残留观察，不构成打回）

判据复跑（本轮实跑，非引用）：

```
openspec validate add-human-tide-board --strict      → Change 'add-human-tide-board' is valid (rc=0)
node --test facet/tide-human-board.test.mjs          → 20/20 pass
node --test facet/tide-intervention-routes.test.mjs  → 15/15 pass
node scripts/test-tide-inspect.mjs                   → 5/5 pass
node scripts/check-facet-image-modules.mjs           → OK: all 36 facet modules shipped (rc=0)
node scripts/check-agent-runner-image-modules.mjs    → OK: all 125 modules ship (rc=0)
```

---

## BLOCK 1（CI / image 层）→ 解除

`gh run list --repo FindDataTechnology/platform --commit 70abd40f4`：

```
CI / image / image-build-check = success ×3（2026-12-12T22:38Z）
```

该快照的树就是本 change 被判的树，逐 blob 对拍（不是「提交在祖先链」）：

```
facet/tide-human-board.js           45633de417…（70abd40f4 = 94e80b675 = HEAD）
facet/tide-intervention-routes.js   413488c72c…（同上）
facet/index.js                      67376c3809…（同上）
Dockerfile                          81798e6033…（94e80b675 = HEAD）
远程 Dockerfile COPY 行含 tide-human-board.js / tide-intervention-routes.js；claude/ COPY 在
```

即 BLOCK1 要的「至少 CI+image 在该 sha 上绿」已成立。残留（记录，不挡）：2.2 的 TTL 缓存 commit `942902996`（07:28）**晚于**快照基线 `94e80b675`（06:38）——远程快照里 `tide-overview-routes.js` 尚无 `STORIES_TTL_MS`。2.2 目前证据 = 本地测试 + 真端点实测（见 BLOCK2），下一次快照必须把它带上；steward 合并前若可重出快照，优先重出。

## BLOCK 2（stories 读面堵事件循环）→ 解除（带残留观察）

代码在位：`facet/tide-overview-routes.js:34` `STORIES_TTL_MS = 30_000`；`:36-62` `createStoriesCache`（命中 `sampledAt` = 缓存时刻、并发 miss 共享一次 build）；`:380-390` 路由走 `cache.load` 并回 `cached` 标志。

真台账真路由实测（临时 express 实例挂真实 `registerTideOverviewRoutes`，`~/.facet/tide.db`）：

```
cold stories            5088 ms / 10595 ms（两次冷启动）
warm stories            12 ms / 18 ms（cached:true，sampledAt 与冷请求相同）
attention 冷构建中 120ms 后发起   30 ms   ← 上一轮同场景是 22315 ms
warm 并发（stories+attention×2）  6–10 ms
```

即「首屏被 stories 拖死」这条 MUST 已消失（attention 在冷构建期间 30ms 返回，事件循环不再被占死）。按 `design.md:79` 的补救口径（p95>1s 加内存缓存 + sampledAt 回填缓存时刻）实现与实测一致。

残留（记录，不挡）：stories **本视图**冷路径仍 5–10s（每 30s 窗口一次），SPA 有 loading 态、不拖 attention；若主人要故事页也亚秒，需要后台预构建而非再缩 TTL。另：`cached` 标志仅布尔，未回显 ageMs（可选改进）。

## BLOCK 3（task.ask 真台账 0 行）→ 解除

真台账 + 真路由模块（express + `registerTideOverviewInterventionRoutes`，`~/.facet/tide.db`，trigger 注入 stub → 不烧真回合、不改卡状态）：

```
POST ask  bl-add-human-tide-board--2.2（done，有 session）
  → 202 {"eventId":56270}；task_events 新增：
    task.ask {taskId, sessionId:"facet-acp-mxl13n9c-p1l5o4", missing_session:false,
              cwd:"<repo>", prompt:"review discharge probe: …"}
SELECT COUNT(*) FROM task_events WHERE kind='task.ask' → 1（本轮前为 0）

POST rework bl-add-collector-repo-gates--merge
  → 202 {"eventId":56228}；新增 task.rework {source:"board", route:"none", …}（route 依 routeOf 判，没重排）

负向对照（同一真路由）：
POST ask bl-tide-blueprint-change-impact--3.1（无 session）→ 409 ask_requires_session，且零事件写入
```

披露：为验证写了上述两行探针审计事件（id 56228/56270，`by: review-probe@local`），stub trigger 无回合、无状态迁移；这是 operator 明示的本卡动作。副作用可忽略、可按需清理。

## BLOCK 4（探针无定时读者）→ 解除

代码在位：`scripts/tide-inspect.mjs:95` `PROBE_SCRIPT`、`:104` `runBoardProbe`、`:156` main 每条巡检路径必读（节流 30min，判词持久化，坏态跨窗口重印）。

定时链实活：

```
launcher.sh pid 57871 存活，15s 一拍 → scripts/tide-drive.mjs:311 每拍 exec tide-inspect --apply
~/.facet/tide-board-probe.state.json = {"lastAt":1797119657570,"rc":0,"ok":true,...}（07:54 由调度链写入）
```

负向对照（本轮实跑，临时台账）：

```
缺列的完整 SQLite 台账 → boardProbe.ok:false rc:1 failedFaces:["attention","activity"]，
inspect 退出码 1；判词落 state 文件（坏了一次不是只在窗口内可见）
```

残留（记录，不挡）：`tide-drive.mjs:313` 的 catch 吞掉 inspect 非零退出时的输出，驱动日志里看不到 ✗ 行——坏态只能从 state 文件 / 手工 `tide inspect --json` / 调度岗小时巡检（inspect 注释声称的读者）看到。建议 drive 在 rc≠0 时打一行。另：`tide-inspect` 的 usage 写有 `[--db path]` 但从未解析（`:28` 只读 env TIDE_DB）——**先于本 change 存在**，不是本 change 引入，记为 known trap。

---

## 逐条对拍复查（spec 一致性，本轮抽样复跑）

| Requirement / Scenario | 判 | 本轮证据 |
|---|---|---|
| R1 组序 + 计数 = 台账同状态行（集合级） | 过 | failed 7/7、blocked 19/19、running 3/3 逐 task_id 集合相等（missing=0 extra=0） |
| R1 空态 / 不可读不冒充 / posture 如实 | 过 | 20/20 用例含真损坏台账 503、托管 `intervention.available:false`；真实例 `{available:false,reason:"authenticated_non_local"}` |
| R2 故事全景 = buildBoard 唯一真源 | 过 | 真数据 totals.stories=60（7 产品 4 领域组）；路由仅透出 |
| R2 无证据不 pass / 声明与判词分开 | 过 | 上轮真数据负向对照 0 行伪 pass、16 行 declared≠verdict；本轮代码未动该面 |
| R3 活动流倒序 / limit / since / change | 过 | 真库 `limit=5 → count=5 total=19368`；`limit=9999 → 生效 200 count=200`；首行 at≥末行 at；`change=add-human-tide-board` 100 行全匹配 total=303；`since=` 全真 |
| R4 ask 入账（CLI + 端点） | 过 | 端点真 202+行（BLOCK3）；CLI 分支 `scripts/tide.mjs:1394-1412` 仍在 execFileSync 之前写 |
| R5 写面（404/409/202+eventId/事件先行） | 过 | 15/15；本轮真实例 202(eventId)+409(零事件) |
| R6 诚实读面 sources/sampledAt | 过 | 三读面真实例均带 samples/sources；stories `cached` 新增不破坏契约 |
| R7 三视图 / 首屏 attention | 过 | 3.1 浏览器证据已验（operator 指示不重跑）；代码未动前端 |

`openspec validate --strict` rc=0（本卡验收第二条）。

## 四约束复核

1. **判据在真实数据上触发（有负向对照）**：✔ 读面集合比对 + 写面 202/409 真库 + probe 坏台账负例。
2. **验证链到真判定环**：✔ 主体（1.1/2.1 全部文件）在 70abd40f4 的绿 CI+image 内、blob 逐一对拍；⏳ 2.2 增量等下一快照（见 BLOCK1 残留）。
3. **闭环有探针 + 定时读者**：✔ inspect 即读者（drive 15s 一拍、判词持久化、退出码可判）。
4. **抓数据走爬虫平台**：N/A，本 change 不抓数据。

越界：无新增越界文件（package-lock 那条已不在 `33aafb736..HEAD` 范围）。未合并 main：✔。我未 commit、未改特性代码、未勾 checkbox。

## 仍开放的非阻塞项（给下一班，不打回）

- SHOULD FIX（沿用上轮编号 6）：`facet/tide-intervention-routes.js:306-307` rework 的 `eventId` 仍靠「重读最后一条」猜；并发写同一卡时 202 的 eventId 可能指向别人的事件。修法同前（`taskEventById` 返回 eventId）。上轮定级 should-fix，未升级。
- `tasks.md:24` 的 ⚠ 行仍称 `check-facet-image-modules.mjs rc=1`——现 rc=0，已过期，会骗下一班。
- 2.2 增量未进 CI 快照（见上）。
- drive 吞 inspect 非零输出（BLOCK4 残留）。

## 结论

**pass**。BLOCK1-4 四条解除证据全部本轮实跑核实：CI+image 在 blob 对拍的快照上绿；stories 冷构建期间 attention 30ms（原 22s）；真台账 `task.ask` 1 行 + 202/409 双向对照；probe 有 15s 拍的读者且坏态可判（退出码 1 + 持久化判词）。遗留为 should-fix 与管道时序残留，记入上节交下一班，不挡本轮准入。
