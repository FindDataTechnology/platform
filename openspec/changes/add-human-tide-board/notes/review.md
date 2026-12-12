# Review — add-human-tide-board (card 4.1)

- 角色：tide-reviewer（只出结论，不改代码、不合并、不勾 checkbox）
- change：`add-human-tide-board` · 分支 `drive/add-human-tide` · 基线/HEAD `33aafb736f1c389f96f29831756d1ad9c451e38e`
- 审的对象：最终文件内容 + 真台账 + live facet(:8080) + CI 查询（不认提交信息与口述）
- 判词：**verdict: block**（三维里 ② 代码质量 与 ③ 四约束 各有 MUST 打回；理由见下，逐条带 文件:行号 与复跑命令）

判据复跑（本轮实跑，非引用）：

```
openspec validate add-human-tide-board --strict      → Change 'add-human-tide-board' is valid (rc=0)
node --test facet/tide-human-board.test.mjs          → 16/16 pass
node --test facet/tide-intervention-routes.test.mjs  → 15/15 pass
node scripts/probe-human-board.mjs --db "$HOME/.facet/tide.db" --json → rc=0
```

---

## BLOCK 1（③ 四约束 · 验证链没到真判定环）：本 change 的任一 commit 都没有 CI run

```
gh run list --repo FindDataTechnology/platform --commit 33aafb736 --limit 5 --json …  → []
同 → []：ca9d6343e / 8238b0a5d / 0b287a79 / d007c536
对照（证明查询通路本身是好的）：
gh run list --repo FindDataTechnology/platform --limit 4
  → 4b23e2973 … CI/image/image-build-check = success ×3
```

更硬的一条：这些 commit 在 CI 那个远端上**根本不存在**——

```
gh api repos/FindDataTechnology/platform/commits/33aafb736 --jq .sha
  → HTTP 422 {"message":"No commit found for SHA: 33aafb736…"}
gh api repos/FindDataTechnology/platform/branches/main --jq .commit.sha → 4b23e2973f32536b4cff983ef11202e1dc142a75
```

为什么这是 MUST 而不是"环境问题"：本 change 改了两处**只能在镜像里被证明**的东西——
`Dockerfile:333`（facet COPY 行加 `tide-human-board.js` / `tide-intervention-routes.js`，漏一个就 `ERR_MODULE_NOT_FOUND`）与
`facet/index.js:298-330`（`if (localPosture.localMode)` 挂载 + `posture: localPosture` 注入）。
`node scripts/check-facet-image-modules.mjs` → `OK: all 36 facet modules … (30 on the COPY line)` rc=0 是**静态代理**，
真判定是 image build / 容器起得来。当前证据链止于本地单文件测试 = "本地绿测试"，按纪律不算证据。
解除条件：把 `drive/add-human-tide` 推到 github 并在该 sha 上出绿（至少 CI + image）。

## BLOCK 2（② 代码质量 · must-fix）：`GET /api/tide/stories` 6.5–22.2s，并把整个 facet 事件循环堵死

真端点、真台账、连跑 8 次（`curl -w %{time_total}`，facet pid 69231，`local board ENABLED`）：

```
22.223 / 11.872 / 8.606 / 9.080 / 11.360 / 8.749 / 6.540 / 7.481  (秒)
```

进程内只跑投影源：`buildBoard` = 4734 / 10484 / 6216 / 6808 ms（`scripts/tide-blueprint.mjs`，7 蓝图 + 每故事台账判词）。

复现「首屏被人拖住」（这是 spec R1/R7 的首屏）：

```
# 先打 stories，120ms 后再打 attention
attention alone           = 188ms
stories                   = 21587ms
attention fired during it = 22315ms     ← 首屏跟着挂 22s
```

根因（点名）：`facet/tide-overview-routes.js:340-345` 每请求同步 `buildBoardFn(...)`；`facet/tide-human-board.js:375`
`buildStoryPanorama` 与路由都没有任何缓存；`scripts/tide-blueprint.mjs` 是全量重算，单线程 Node 下 5–21s 直接占死事件循环。
这不是"以后再优化"：`design.md:79` 自己写死了判据——「若 p95 > 1s，再加内存缓存，且缓存必须回填真实的 `sampledAt`」。
实测 p95 8.6–22.2s，是判据的 8–22 倍，而这条补救没有实现。

最小修法（不引框架）：`buildBoard` 结果按 `now` 落一个 TTL 缓存（如 30s），`sampledAt` 填**缓存时刻**不许伪装实时；
或路由先把 stories 标 `ok:false/reason:"warming"` 再把重算挪到 `setImmediate` 之外的后台 worker。

## BLOCK 3（③ 四约束 · 判据没在真实数据上触发）：写面正向路径零真数据证据，`task.ask` 在真台账 0 行

```
SELECT COUNT(*) FROM task_events WHERE kind='task.ask'   → 0        （~/.facet/tide.db，2026-12-13）
task_events 前 8 类：merge_admission 4979 / transition 1072 / gate 713 / created 340 / … 无 task.ask
```

即 R4（`ask 轮次入账`）的「真台账生效」从未被证明，唯一证据是 fixture 用例
`facet/tide-human-board.test.mjs:429`。`tasks.md:30` 要求「真点一次 rework（或 ask），台账出现对应事件」，
3.1 的 verify note §7 只做了 `POST` 的 404 探针，正向 202 一次没走过。

负向对照我跑了（非破坏性，不写台账）：

```
POST /api/tide/intervene {"taskId":"__review_probe_nonexistent__","action":"rework"} → 404 task_not_found
POST /api/tide/intervene {"taskId":"x","action":"nuke"}                              → 400 action_invalid
```

解除条件：在真台账上对一张 failed/blocked 卡走一次 `action=rework`（或对已有 session 的卡走一次 `ask`），
贴 `202 + eventId` 与 `task_events` 新增行；`task.ask` 至少落一行。

## BLOCK 4（③ 四约束 · 闭环只有探针、没有定时读者）

```
grep -rn "probe-human-board"（排除 notes/ 与 node_modules）→ 仅 scripts/probe-human-board.mjs 自身 + tasks.yaml + 一处测试注释
crontab -l → 无该探针
```

`scripts/probe-human-board.mjs` 是一个合格的探针（真台账、组序/计数/sources/sampledAt、rc 可判），
但没有任何 cron / tide-inspect / CI 步骤定期读它。读面坏掉（DB 换路径、驱动缺、posture 翻转）不会有任何人被叫醒——
这正是"闭环"缺的那一半。解除条件：给出定时读者（`tide inspect` 增一路，或 launchd/cron 每日跑并落台账事件）。

## SHOULD FIX 5（越界文件）：`web/package-lock.json`

`ca9d6343e` 的 diff 里 `web/package-lock.json` −21 行，不在 `tasks.yaml` 1.1/2.1 的 `files` 白名单内。
删的是 `@types/node@26.6.12` 与 `undici-types@8.9.0`（`dev` / `optional` / `peer`），运行时无影响，
但它是一次 `npm install` 的副产物（可选 peer 被 prune），混进本 change 的 diff 会盖住真正的依赖变化。建议回滚该文件。

## SHOULD FIX 6（小竞态）：rework 的 `eventId` 靠"重读最后一条"猜

`facet/tide-intervention-routes.js:306-307`：

```js
const after = ledger.listTaskEvents(v.taskId);
const eventId = after.length ? after[after.length - 1].id : null;
```

`lib/wave-ledger.js:2111 taskEventById` 只返回 `{ok:true}`，不返回 id，所以这里重读全表取末行。
同一张卡并发写（终端 `tide rework` + 看板同时点）时，202 带的 `eventId` 可能指向别人的事件。
修法：`taskEventById` 照 `recordAskEvent`（`lib/wave-ledger.js:2175`）的写法在自己的事务里
`SELECT id … ORDER BY id DESC LIMIT 1` 并返回 `eventId`，路由直接用。

## NICE TO HAVE

- `tasks.md:23` 的 ⚠「`facet/tide-human-board.js` 与 `facet/tide-intervention-routes.js` 未进 Dockerfile COPY」**已过期**：
  `Dockerfile:333` 已含两模块，`node scripts/check-facet-image-modules.mjs` rc=0。留着会骗下一班去派一张不需要的卡。
- `facet/tide-human-board.js:91-97 parseSince`：`since=abc` 静默变成"不过滤"，既不报错也不回显；空态/错误态纪律同样适用于参数。

---

## 逐条对拍（这些是过的，写下来是为了不打回已经对了的东西）

| Requirement / Scenario | 判 | 证据（真数据优先） |
|---|---|---|
| R1 注意力队列（组序 + 行内摘要 + sources/sampledAt/intervention） | 过 | 同快照集合比对 `SET-EQUAL failed 4/4 · blocked 2/2 · awaiting-verdict 91/91 · running 5/5 → SAME-SET=true`，`ORDER=failed>blocked>awaiting-verdict>running` |
| R1·排序在真实台账上成立 | 过 | 同上（谓词 `facet/tide-human-board.js:507-512` 与台账逐组比 task_id 集合，不是比计数） |
| R1·可读但无待关注项 | 过 | `buildAttentionQueue` `total===0 → empty.reason`（:285）；用例 :143 |
| R1·台账不可读不冒充无事 | 过 | 真损坏文件用例 :346；真 express 503 + `counts===undefined` 用例 :539 |
| R1·介入能力随 posture 如实上报 | 过 | live `intervention={"available":true,"reason":"loopback_no_login"}`；托管/会话身份 `false` + `authenticated_non_local`（用例 :560-570）。**3.1 巡检 §7 的 `posture_unknown` 缺陷已由 `8238b0a5d` 修，`facet/index.js:330` 注入 `localPosture`，非仅 fallback** |
| R2 故事全景（buildBoard 唯一真源） | 过 | `facet/tide-overview-routes.js:19` 只 import 不重算；`buildStoryPanorama` 原样透出 `stories` |
| R2·全量故事不丢 | 过 | 真数据 60 = 60 = 60（7 产品：career 23 / facet-core 5 / ops 5 / serious-text 6 / tide-dashboard 9 / tide 8 / yizuo 4） |
| R2·无证据不显示成 pass | 过 | 真数据负向对照：`scenarios.total>0 && covered===0 && verdict==="pass"` → **0 行** |
| R2·声明状态与台账判词分开 | 过 | 真数据 60 行同时有 `declaredStatus`+`verdict`，其中 **16 行不一致**（例 `us-a-fetch-truth` declared=ready / verdict=blocked / 2 条 reasons） |
| R3 活动流（倒序 / limit / since / change / sources） | 过 | live `count=100 total=8218`；`limit=9999 → limit=200 count=200`；`first.at 1797096013283 > last.at 1797095868522`；`change=add-ops-blueprint → 100 行全匹配 total=136`；`since=1797090000000 → 100 行全 > since` |
| R4 ask 入账（代码路径） | 过（仅代码） | `scripts/tide.mjs:1394-1412` 在 `execFileSync`(:1416) 之前写；失败只 stderr 一行；`missing_session` 齐备。**真数据 0 行 → 见 BLOCK 3** |
| R5 写面（route-not-present / 事件先行 / 202+eventId / 无会话 409） | 过 | 真 express 用例：托管 404（:345）、非 loopback bind 404（:360）、event-first 注入 trigger 回读（:202-215）、无 session 409 且零 `task.ask`（:309） |
| R5·非 loopback 不渲染按钮 | 过 | `facet/web/src/HumanBoardView.tsx:325,379` 只读 `intervention.available`，无前端自算 |
| R6 诚实读面（sources/sampledAt/错误无 KPI/空态可区分） | 过 | 三条读面 live 均带 `sources`+`sampledAt`；503 用例断言 `counts` 不存在；`EmptyState` 与 `ErrorState` 是两个组件（:311,:319） |
| R7 三视图（首屏 attention / 深链 / 不重排） | 过 | `App.tsx:127-132,377,427` hash→state；`HumanBoardView.tsx:330` 按响应 `map`，全文件无 `.sort(` |

`openspec validate --strict` rc=0；五语 copy 各 35 键（`web/src/locales/{zh-CN,en,ja,fr,es}/common.json`），
`node scripts/check-locales.js` → `all 7 locale bundles OK` rc=0。

---

## 四约束复核（逐条）

1. **判据在真实数据上触发（有负向对照）**：读面 ✔（集合比对 + 负向对照见上表）；写面 ✘（`task.ask` 0 行，见 BLOCK 3）。
2. **验证链到真判定环**：✘ 全 change 无 CI run、commit 不在 CI 远端（BLOCK 1）。
3. **闭环有探针 + 定时读者**：探针 ✔，定时读者 ✘（BLOCK 4）。
4. **抓数据走爬虫平台不手搓 Job**：本 change 不抓数据，N/A。

越界文件：`web/package-lock.json`（SHOULD FIX 5）。未合并 main：`ca9d6343..HEAD` 无 main→分支 的 merge commit（唯一的 merge `ab1b79628` 是本分支合进 `integrate/tide`）✔。

---

## 结论

**block**：先把 ①CI（至少 CI+image 在该 sha 上绿）②stories 读面 5–21s 占死事件循环（按 `design.md:79` 自己写的
1s 判据补缓存）③写面真数据一次 202 + `task.ask` 落一行 ④探针给一个定时读者 这四件做完，第 5 轮再审。
第 1/2 条挡住的是"能不能合"，第 3/4 条挡住的是"合了以后有没有人知道它坏了"。
