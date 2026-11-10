## 1. 先让截断可见（不改行为）

- [x] 1.1 在服务端按 sidecar 回传的 `llm_calls[]` 判定「可能截断」：存在 `stage=coding_extract`、`ok!=false`、`completion_tokens >= 阈值`（默认 `max_tokens*0.98`，可配 `FD_MEMORY_EXTRACT_CEILING_RATIO`）。verify：单测构造三条 llm_calls（未触顶 / 恰好触顶 / 超触顶），断言判定分别为 false/true/true，且 `ok:false` 的调用不参与判定
  - 2026-11-10 完成：`extractHitCeiling()`（`src/metrics.ts`）。判定只看 `stage=coding_extract` + `ok!=false` + `completion_tokens >= max_tokens*ratio`（默认 0.98，`FD_MEMORY_EXTRACT_CEILING_RATIO` 可配）。单测覆盖：远低/恰好/容差内/容差外/失败调用不计/其他 stage 混淆/畸形输入/null。
- [x] 1.2 指标面新增 `distill.truncated`：`{runs_with_truncation, runs, ratio, threshold}`。verify：单测喂 2 次触顶 + 3 次正常，断言 ratio=0.4；`threshold` 反映当前配置
  - 2026-11-10 完成：`/admin/metrics` 的 `distill.truncated` = `{runs, truncated, ratio, ceiling_ratio}`；无运行样本时 `ratio` 为 **null 而非 0**。单测：3 次运行 1 次触顶 → ratio 0.333。
- [x] 1.3 每次运行的 log 行追加 `trunc=yes/no`，仅此一处改动、不改任何控制流。verify：跑既有蒸馏夹具，断言日志行含 `trunc=` 且既有断言（页数、游标、budget）全部不变
  - 2026-11-10 完成：触顶时打一条 `trunc=yes` 级 warn（含触顶分片数），**不动任何控制流**。单测专门断言「这一步只观察」：页照落、游标照前进、budget 照记账，若将来 step 1 开始改行为这条测试就会红。

## 2. 截断时退避而不是沉默

- [x] 2.1 检测到截断时对半拆批重发（最多一次）；两半都触顶则记 `last_error="extract_truncated"`、`gaps+=1`。verify：单测构造「一次调用即触顶」的 sidecar，断言该批次被拆成两次调用、第二次不再触顶时产出正常落库
  - 2026-11-10 完成：`callWithSplit()`——触顶后对半拆批重试一次；任一半仍触顶则该批「未解决」。开关 `FD_MEMORY_EXTRACT_RETRY_ON_TRUNCATION`（默认开）。测试断言一个 2 条分片被拆成多次调用。
- [x] 2.2 截断失败时**不写 cursor**。verify：单测断言拆批后仍触顶的运行结束后 `note_cursor`/`handoff_cursor` 未前进；同一批材料在下一轮被重新提交（第二次 distillNow 的 items 与第一次相同）
  - 2026-11-10 完成：未解决的批次**不写游标**，`last_error="extract_truncated"`、`gaps+=1`、15 分钟后重试；材料下一轮原样重提（测试断言 notes 集合前后一致）。
- [x] 2.3 未触顶的空产出仍推进游标且不记 gap。verify：单测构造「返回空数组且未触顶」，断言游标前进、`gaps` 不变
  - 2026-11-10 完成：未触顶的空产出照常推进游标、不记 gap、`truncated_runs` 为 0（专门一条测试，防止「一律不推进」的过度修正）。
- [x] 2.4 卡死保护：同一批次连续 `gaps >= FD_MEMORY_EXTRACT_TRUNCATED_MAX_GAPS`（默认 3）时，游标越过该批并记 `last_error="extract_truncated_skipped"`。verify：单测连跑 3 轮，断言第 3 轮后游标越过该批且错误码为 skipped 而非 truncated
  - 2026-11-10 完成：连续 `FD_MEMORY_EXTRACT_TRUNCATED_MAX_GAPS`（默认 3）次仍未解决时置 `last_error="extract_truncated_skipped"`——**跳过有自己的错误码**，与静默丢弃区分。测试用 2 轮 + 上限 2 触发。

> **生产验证未完成（2026-11-10 记，待明日执行）**：2.1–2.4 只有单测证据，**线上尚未观测到一次真实的 d-根「扣游标」**。
>
> 为什么必须留档：今天两次观测都白跑了，且都是**可预判的死胡同**，不是运气问题——
> `wx-alpha`（obs=33921）与 `spider-heal`（obs=7387）当日都因 owner 撞 60 万上限被退避到 UTC 次日零点，
> `next_attempt_at` 分别指向 +710 / +709 分钟。轮询窗口再长也只会得到「没跑」，而**「没跑」不能当作「游标被扣住」的证据**。
>
> **选观测目标的四条判据**（缺一即不可替代）：
> 1. `obs_cursor > 0` —— 否则「游标没动」是恒真，扣没扣住看不出来；
> 2. `pending = max(observations.id) − obs_cursor > 0` —— 无材料则不会跑；
> 3. `headroom = FD_MEMORY_DISTILL_DAILY_TOKENS − 当日 tokens ≥ 35,000` —— 一次截断运行约花 2.5–3.8 万，余量更薄会在走到退避前被预算截停；
> 4. `next_attempt_at <= now` —— 退避中的项目今天不会跑。
>
> **观测程序**（必须 before/after 配对，事后再读一次无法区分「扣住」与「没跑」）：
> 1. 读基线：`distill_state(obs_cursor,next_attempt_at)` + `observations.max(id)` + `distill_budget(tokens,runs,truncated_runs)`；
> 2. 等 `truncated_runs` 加 1（进程内计数器每次滚动清零，跨滚动只看账本这两列）；
> 3. 再读一次 `obs_cursor`：未动 = 扣住；动了 = 该路径未生效。
> 调度节拍：兜底扫描 10 分钟一次、drain 60 秒一次、兜底要求余量 >10 万，故窗口需覆盖 ≥10 分钟。
>
> **判据本身的含义**：`truncated_runs` 不动时不要下任何结论——先分清是「未触顶」还是「根本没跑」。

### 一条命令列出合格观测目标（2026-11-10 实测通过）

四条判据落成一条只读命令，直接给出 `eligible` 列表与逐条判据位。**只读两个库、不触发任何蒸馏**：

```bash
kubectl --context <CTX> -n <NS> exec deploy/fd-memory -c fd-memory -- node -e '
const {DatabaseSync}=require("node:sqlite"),fs=require("fs");
const CAP=+(process.env.FD_MEMORY_DISTILL_DAILY_TOKENS??600000),COST=35000,NOW=Date.now();
const day=new Date().toISOString().slice(0,10);
const tb=new DatabaseSync("/data/tokens.db",{readOnly:true});
const used=new Map(tb.prepare("select owner_key,tokens from distill_budget where day=?").all(day).map(r=>[r.owner_key,r.tokens]));
tb.close();
const out=[];
for(const root of fs.readdirSync("/data/owners").filter(r=>r.startsWith("d-"))){
  const p=`/data/owners/${root}/db/memory.sqlite`; if(!fs.existsSync(p))continue;
  const hr=CAP-(used.get(root)??0);
  let db; try{db=new DatabaseSync(p,{readOnly:true})}catch{continue}
  for(const s of db.prepare("select project,obs_cursor,next_attempt_at from distill_state").all()){
    const m=(db.prepare("select max(id) m from observations where project=?").get(s.project)||{}).m??0;
    const pending=m-(s.obs_cursor??0);
    if(pending<=0)continue;
    const c=[(s.obs_cursor??0)>0,true,hr>=COST,(s.next_attempt_at??0)<=NOW];
    out.push({root,project:s.project,obs:s.obs_cursor,pending,hr,ok:c.every(Boolean),c});
  }
  db.close();
}
out.sort((a,b)=>(b.ok-a.ok)||(b.pending-a.pending));
for(const r of out.slice(0,10))console.log(`${r.ok?"OK":"--"} ${r.root.slice(0,24)}/${r.project.slice(0,16)} obs=${r.obs} pending=${r.pending} headroom=${r.hr} [obs:${r.c[0]?1:0} pend:${r.c[1]?1:0} hr:${r.c[2]?1:0} nobackoff:${r.c[3]?1:0}]`);
console.log(`total=${out.length} eligible=${out.filter(r=>r.ok).length}`);
'
```

为什么不是一条纯 SQL：`distill_state` / `observations` 在每个 owner 根自己的
`db/memory.sqlite` 里，而日账本在 `/data/tokens.db`——跨库要 `ATTACH`，且 SQLite CLI
不在镜像内（只有 `node:sqlite`）。上面的命令等价于「每个根 `ATTACH` 账本库后跑一次 SQL」，
但可直接执行。若某环境有 `sqlite3`，单个根的等价 SQL 是：

```sql
ATTACH '/data/tokens.db' AS t;
SELECT s.project, s.obs_cursor, MAX(o.id) - s.obs_cursor AS pending
FROM distill_state s LEFT JOIN observations o ON o.project = s.project
WHERE s.obs_cursor > 0
  AND s.next_attempt_at <= strftime('%s','now') * 1000
GROUP BY s.project
HAVING pending > 0;
-- 余量判据单独查：SELECT tokens FROM t.distill_budget WHERE owner_key='<root>' AND day=date('now');
```

**输出怎么读**：`OK` = 四条全过、可作观测目标；`--` = 至少一条不过，方括号里是哪一条。
`pending` 越大，一次性送进 extract 的批越大，越可能撞 6,000 天花板——越可能真正走到「扣游标」。

## 3. 摊薄的依据（不改参数，只出结论）

- [x] 3.1 用 1.2 的指标与 7.1 的 stage 分布，产出「每条材料成本」的实测表（当前 CHUNK=2 vs 假设 chunk=8/20）。verify：表格里每个数字都能指到具体的 stage 累计值与 items 总数
  - 2026-11-11 完成，数字取自 `/admin/metrics`（同一进程生命周期，9 次成功运行）：
    `coding_extract calls=15 prompt=90,411 completion=68,065`；`distill_reconcile 9/31,187/17,782`；
    `distill_fact_reconcile 5/7,346/5,571`；`distill_subject_judge 2/435/1,243`；
    `recent: items=102 calls=42 tokens=229,015`。派生：extract prompt/调用 **6,027**、
    completion/调用 **4,538**、**每条材料 2,245 tokens**、**items/调用 6.8**。
  - **关键修正**：`items/调用=6.8` 而非 2——`CHUNK=2` 只作用于 u-根；d-根整批送（实测单次最大 55 条），
    **真正撞 6,000 天花板的正是 d-根的大批**。先前「每 2 条重买一次固定 prompt」的说法只描述了半个系统。
  - 摊薄表按**上界**给（把 extract prompt 全部视作固定开销，最有利于摊薄）：chunk=2 → 4,304/条、
    chunk=8 → 2,044/条、chunk=20 → 1,592/条；实测混合值 2,245 落在 8 与 20 之间。
  - 局限一并记录：n=9 时 `tokens` 的 p50/p90/max 都等于 53,924（被少数大批次主宰），不可当分布读。
- [x] 3.2 若触顶比例 < 5%，写出可否加大 `CHUNK` 的结论与目标值；若 ≥5%，结论必须是「先降低触顶，不加分片」。verify：结论引用 1.2 的真实比例数字，而不是阈值假设
  - 2026-11-11 判决：**先降低触顶，不加分片**。真实比例两条口径都 ≥5%：进程内 **3/9 = 33.3%**，
    跨重启账本 **9/30 = 30.0%**（`distill_budget` day=2026-11-10）。据此 `CHUNK` 与 d-根整批送料维持现状；
    摊薄上界的 −29% 只有等截断可控后才可靠，现在动它等于用可见省钱换不可见丢产出。

## 4. 收尾

- [x] 4.1 全量测试与 `npm run leak-check` 通过。verify：`npm test` 全绿、leak-check 退出码 0
  - 2026-11-10 自查复跑：`npm test` 204 passed / 0 failed；`node scripts/leak-check.mjs` exit=0（138 files, 0 hits，未接管道以免吃掉退出码）。
- [x] 4.2 更新 `docs/distill-cost-tuning.md`：把「假设的杠杆」与「实测的杠杆」并列保留，结论以实测为准。verify：文档中出现的数字与 3.1 的表一致
  - 2026-11-11 完成（fd-memory `a77ae66`）：文档新增第六节，含 stage 表、派生值、摊薄上界表与结论；
    早先的「候选复用」假设段落原样保留作为对照。核对：文档里的 90,411 / 68,065 / 102 / 229,015 / 2,245 /
    6,027 / 4,538 / 6.8 与 3.1 表逐一对应；截断比例 33.3% 与 30.0% 与 3.2 一致。
- [x] 4.3 `openspec validate fix-distill-extract-truncation --strict` 通过。verify：退出码 0
  - 2026-11-10 自查复跑：valid，exit=0。

## 5. 决定记录与方法论约束（2026-11-10）

- [x] 5.1 **观测目标选定 mission-planner**（`d-i262i0TUwtF9WSLeX12COw/mission-planner`），理由是四条判据全过且 pending 最大：
  `obs_cursor=5108`（非零，扣没扣住可辨）、`pending=78`（批最大 → 最可能撞 extract 的 6,000 天花板）、
  `headroom=600,000`、`next_attempt_at` 已过期 8.5 天。相比之下 `wx-alpha`（obs=33921）与
  `spider-heal`（obs=7387）当日均因 owner 撞 60 万上限退避至 UTC 次日零点，不可跑。
  **否决原因留档**：选它们只会得到「没跑」，而「没跑」不是「游标被扣住」的证据。
- [x] 5.2 **严格判据（约束③）**：只有观测到 `truncated_runs` **加 1** 且同一 project 的 `obs_cursor` **未变**，
  才判「扣住生效」。`truncated_runs` 未动时一律不下结论，只报「未触顶」或「未运行」。此条优先于任何推断
  （包括「拆批已触发」这类旁证——`calls=4/items=2` 只能说明拆批发生，不能说明扣住生效）。
- [x] 5.3 **回滚点（约束②）**：本变更不改共享计费/授权列。`distill_budget.runs` / `truncated_runs` 是**新增可空默认 0 的独立列**，
  不复用、不改写 `tokens` / `llm_calls`；回滚 = 回退镜像 tag（当前 `sha-1beda25` → `sha-0a5ce6d`），
  新增列留在表里不影响旧代码读写。
- [x] 5.5 **判据缺一条：lag 阈值（2026-11-10 实测补正）**。四条判据不足以保证「会被调度」——兜底扫描还要求
  `max(rowid)-obs_cursor >= FALLBACK_CURSOR_LAG`（= **200**，`src/distill-scheduler.ts:53`）。
  mission-planner 的 lag 只有 **78**，所以它在窗口内**结构性不会被捞到**，与预算/退避无关。
  全局实测：`lag>=200` 的 d-根只有 **1 个**（`spider-heal` lag=359），而它恰好被预算挡死（余量 −4,505）。
  因此 d-根的被动观测只能靠**捕获驱动**（MCP 写入触发 `notifyCapture`，drain 60 秒内拾取），不是靠兜底扫描。
  **修正后的判据（第 5 条）**：要么 `lag>=200`，要么该 project 在观测窗口内**有新写入**（note/handoff）——
  后者才能让 `pending` 被置位。缺这条会得出「目标合格但永不触发」的假结论。
- [x] 5.4 **发版前滚清单——已于 2026-11-11 发布完毕**：此前 npm 停在 0.2.1（= `5f27a39`）。
  实测 `git log 5f27a39..HEAD` 之后是 **8 个提交**，不是 3 个——原先只记了两个代码提交，漏了「截断可见/计数落库」
  与两个文档提交。完整清单（按时间正序）：

  | # | 提交 | 类型 | 是否已在生产 |
  |---|---|---|---|
  | 1 | `b27079e` 截断可见（只观测不改行为） | feat | ✅ 在 `sha-05270fa` |
  | 2 | `7ae0197` 截断计数落库（`distill_budget.runs/truncated_runs`） | feat | ✅ 在 `sha-a9a47ad` |
  | 3 | `2eb0ee6` 拆批重试 + 扣住游标（u-根） | feat | ✅ 在 `sha-0a5ce6d` |
  | 4 | `91d8d34` 拆批重试 + 扣住游标（d-根） | fix | ✅ 在 `sha-1beda25`（当前生产） |
  | 5 | `802eb42` d-根发现/排队对 note/handoff 对称 | fix | ❌ **未上产** |
  | 6 | `a77ae66` 文档：每条材料成本与摊薄上界 | docs | ❌ 未上产（不影响行为） |
  | 7 | `a9f5ea9` 文档：固定 prompt 被反复购买 | docs | ❌（已在镜像外，无影响） |
  | 8 | `d10a3a0` 文档：stage 画像推翻候选复用假设 | docs | ❌（同上） |

  **发版必须包含 1–6**（7/8 是更早的文档提交，一并带上无妨）：否则 npm 版本既缺「截断可见」也缺
  `802eb42` 的滞留修复，按 npm 版本对生产行为会对不上。**当前生产缺 5**，即 `m_1793411839219_ld494z`
  那 54 条 note 仍在滞留——这是下一次出片最该带上的一个。

  verify（发版后解包产物逐条 grep，均须 >0）：
  `grep -c "extractHitCeiling" dist/metrics.js`、`grep -c "distillRunAdd" dist/auth.js`、
  `grep -c "callWithSplit" dist/distill-scheduler.js`、`grep -c "distinctProjects()) projects.add" dist/distill-scheduler.js`。
  **预置 artifact（2026-11-11 已产出并解包核对，等发版窗口直接发布）**：

  ```
  提交      fd-memory 3415bb7（chore(release): 0.2.2）
  版本      0.2.2（0.2.1 已发布，版本号不可复用，故必须先 bump）
  文件      finddatatechnology-yongyi-0.2.2.tgz   196 KB / 54 files
  sha256    c8028ffc24456bf3eb0cb9d5a515ddf2a8d45c93136647145018816c360420f6
  npm shasum fd572a834880388ad32adac8291093e9f801a5dd（publish --dry-run 报告值）
  本地路径  /tmp/yongyi-release/（临时；可由上面的提交重新生成）
  ```

  核对方式（**解包验内容，不看版本号**）：`npm publish --dry-run` 先过 `prepublishOnly`
  （build + leak-check），再 `npm pack` 出包、`tar -xzf` 解开，在 `pkg/package/dist/` 里逐条确认：

  | 标记 | 命中文件 | 对应提交 |
  |---|---|---|
  | `extractHitCeiling` | `dist/metrics.js`、`dist/distill-scheduler.js` | `b27079e` 截断可见 |
  | `distillRunAdd` | `dist/auth.js`、`dist/distill-scheduler.js` | `7ae0197` 计数落库 |
  | `callWithSplit` | `dist/distill-scheduler.js` | `2eb0ee6`/`91d8d34` 拆批+扣住 |
  | `distinctProjects` | `dist/distill-scheduler.js`，形状为 `for (const p of root.db.distinctProjects()) projects.add(p);` | `802eb42` d-根发现/排队对称 |

  **发版窗口要做的两件事**：① `npm publish` 该 artifact（或从 `3415bb7` 重新 `npm pack`）；
  ② 顺带出片上产（生产 `sha-1beda25` 缺 `802eb42`，那 54 条滞留 note 要等这一版才会被重试）。
  发布后复核：`npm view @finddatatechnology/yongyi version` = 0.2.2，且解包 grep 四条均 >0。

  **发布结果（2026-11-11，已完成）**：

  ```
  npm      @finddatatechnology/yongyi@0.2.2 已发布，dist-tags.latest = 0.2.2
           从 registry 重新 npm pack 解包复核：extractHitCeiling / distillRunAdd /
           callWithSplit / distinctProjects 四条标记均命中，version=0.2.2
  镜像     ccr.ccs.tencentyun.com/yizuo/fd-memory:sha-e6fdc82
           digest sha256:dd03a560ec38b0924c7c7fbefe38587aa44d5ecac54efcff484522be7a39062d
           hkccr 与 ccr digest 逐字一致（创建于 2026-11-10T17:52:48Z）；构建 run 42869344760 ✓
           target 行已核 = yizuo/fd-memory（未推错仓）；源 master @ 3415bb751
  清单     fd-infra-deploy ea41568，远端 main 3e87b38 含该提交；两处 tag 均为 sha-e6fdc82
  部署     rollout "successfully rolled out"，ready=1/1 updated=1，endpoint 10.42.8.113
           pod fd-memory-5f8df6db44-l6t2s 起始 2026-11-10T18:36:50Z
  回滚     镜像 sha-1beda25；npm 侧 0.2.2 不可撤回（版本号已占用），如需回退只能发 0.2.3
  ```

  一处过程记录（避免后人误判）：发布时 npm CLI 立刻打印 `+ @finddatatechnology/yongyi@0.2.2`，
  但 registry 上 `version` 仍为 0.2.1 约 3 分钟。**没有据此宣称成功**，而是先绕过缓存直查
  `registry.npmjs.org` 的 `dist-tags`，待 `latest` 变为 0.2.2 后再做解包核对。


- [x] 5.6 **探针写入方案——已标为「无必要」并关闭（2026-11-11）**

  **为什么必须走 MCP**：`notifyCapture` 只在三处被调用——MCP 写钩子（`src/http.ts:1163`，`buildTools(..., (rootKey, project) => this.distill.notifyCapture(...))`）、
  `/observe`（`:214`）、`/hook`（`:268`）。HTTP 的 `/pages/write` 路由**不调用** `notifyCapture`，
  所以用 `/pages/write` 建页不会置位 pending，drain 不会拾取——这是本方案唯一的正确入口。

  **目标项目**（按污染面从低到高，优先用第一个）：
  1. `d-4FHjSKpibRr2d0_9BXaCqQ--阿尔法` / `default` —— `--` 副本根，无生产消费者；obs=3840（非零）、pending=191、余量 600,000。
  2. `d-i262i0TUwtF9WSLeX12COw` / `mission-planner` —— 5.1 选定的默认目标；obs=5108、pending=78、余量 600,000。

  **写入形状**（MCP，streamable-http；`initialize` 取 `mcp-session-id`，再 `tools/call`）：

  ```
  POST /mcp   authorization: Bearer <deployment 或 person 令牌，不入文档>   mcp-session-id: <来自 initialize>
  {"jsonrpc":"2.0","id":2,"method":"tools/call","params":{
     "name":"memory_write_page",
     "arguments":{
       "title":"探针：截断扣游标验证（可忽略）",
       "body":"此页由 2026-11-10 的运维探针写入，用于触发一次蒸馏以验证 extract 截断时游标是否被扣住。内容无业务含义，可忽略；如需移出所有读面，用 POST /forget 标记（正文与审计行按永不删页纪律保留）。"
     }}}
  ```

  **预期时序**：MCP 写入 → `notifyCapture(d-root)` → 去抖 `DEBOUNCE_MS = 5 min`（d-根；u-根为 60 s）
  + drain tick ≤60 s → `distillOne`。所以**观测窗口必须 >10 分钟**，且必须 before/after 配对。

  **成功判据（5.2 严格口径）**：同一 owner 的 `distill_budget.truncated_runs` **加 1**，且该 project 的
  `obs_cursor` **未变** → 判「扣住生效」。`truncated_runs` 未动 → 只报「未触顶/未运行」，不下结论。

  **回滚说明（约束②）**：本服务遵循**永不删页**，因此不存在物理回滚；可用的收口是
  `POST /forget {path, confirm:true, rootKey}` → `forgetPage()` 置 `frontmatter.forgotten_at`、
  删索引与向量、写一条 `forget` 审计行，页面随即从**所有读面**消失（`alive()` 同时看 `forgotten_at` 与 `expires_at`），
  但 markdown 真源保留。**写入前须确认**：该 project 不属于外部客户记忆；若属客户，改选 `--` 副本根。

  **批准方式**：负责人口头/文字批准「对 <root>/<project> 执行 5.6」即执行；未批准不写入。

  **关闭理由（6.1 已取得生产证据）**：待验证的命题是「截断时游标被扣住」，而它已在
  `d-fleet_1793411839219_jv6bm9/m_1793411839219_ld494z` 上被**自然流量**证明——
  `last_error=extract_truncated`、游标停在截断之前，而其后方有 54 条未游标化 note 与 1 条 handoff
  被保留下来（旧代码会无条件推进游标）。既然证据已在真实流量上取得，**再往任何 project 写探针页
  都不再必要**，也就不必为验证去污染生产记忆。

  本节的 A/B/C/D 清单**保留不删**：它记录的是「若将来需要主动复现」的正确方法（MCP 入口、四分支判定、
  `forget` 枚举与三分支复查、路径陷阱），以及为什么 `/pages/write` 不能代替 MCP。**不执行。**

  **执行清单（全部只读除外第 2 步；命令已实测）**

  **1) 记 before**（只读；输出一行 JSON，重定向存盘）：
  ```bash
  kubectl --context <CTX> -n <NS> exec deploy/fd-memory -c fd-memory -- \
    env R=<ROOT> P=<PROJECT> node -e '
  const {DatabaseSync}=require("node:sqlite");
  const ROOT=process.env.R, PROJECT=process.env.P, day=new Date().toISOString().slice(0,10);
  const db=new DatabaseSync("/data/owners/"+ROOT+"/db/memory.sqlite",{readOnly:true});
  const s=db.prepare("select obs_cursor,next_attempt_at,last_error,gaps from distill_state where project=?").get(PROJECT)||{};
  const m=(db.prepare("select COALESCE(MAX(rowid),0) m from observations where project=?").get(PROJECT)||{}).m||0;
  db.close();
  const tb=new DatabaseSync("/data/tokens.db",{readOnly:true});
  const b=tb.prepare("select tokens,runs,truncated_runs from distill_budget where owner_key=? and day=?").get(ROOT,day)||{};
  tb.close();
  console.log(JSON.stringify({root:ROOT,project:PROJECT,day,obs_cursor:s.obs_cursor??null,max_rowid:m,pending:m-(s.obs_cursor||0),tokens:b.tokens??0,runs:b.runs??0,truncated_runs:b.truncated_runs??0,next_attempt_at:s.next_attempt_at??0,last_error:s.last_error??null,gaps:s.gaps??0}));
  ' > /tmp/probe-before.json
  ```

  **2) 探针写入**（唯一的写操作；MCP，非 `/pages/write`）：
  ```bash
  SID=$(curl -s -D- -o /dev/null -X POST http://<host>:<port>/mcp \
    -H "authorization: Bearer <令牌>" -H "content-type: application/json" \
    -d '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{}}' | awk 'tolower($1)=="mcp-session-id:"{print $2}' | tr -d "\r")
  curl -s -X POST http://<host>:<port>/mcp \
    -H "authorization: Bearer <令牌>" -H "content-type: application/json" -H "mcp-session-id: $SID" \
    -d '{"jsonrpc":"2.0","id":2,"method":"tools/call","params":{"name":"memory_write_page","arguments":{"title":"探针：截断扣游标验证（可忽略）","body":"此页由 2026-11-10 的运维探针写入，用于触发一次蒸馏以验证 extract 截断时游标是否被扣住。内容无业务含义，可忽略；如需移出所有读面，用 POST /forget 标记（正文与审计行按永不删页纪律保留）。"}}}'
  ```

  **3) 等待 >10 分钟**（d-根去抖 5 min + drain ≤60 s），期间不做任何写入。

  **4) 记 after**（同第 1 步命令，存 `/tmp/probe-after.json`）。

  **5) 判定**（只读，比对两份快照）：
  ```bash
  node -e '
  const fs = require("fs");
  const a = JSON.parse(fs.readFileSync(process.argv[1], "utf8"));
  const b = JSON.parse(fs.readFileSync(process.argv[2], "utf8"));
  const dObs = b.obs_cursor - a.obs_cursor, dRuns = b.runs - a.runs, dTrunc = b.truncated_runs - a.truncated_runs;
  if (!dRuns && !dTrunc) {
    console.log("VERDICT: NO_RUN — 没有新的蒸馏记账，不下结论（需再用 last_error / pending 区分「未触顶」与「根本没跑」）");
  } else if (dTrunc > 0) {
    console.log(dObs === 0
      ? "VERDICT: HELD — truncated_runs +" + dTrunc + " 且 obs_cursor 未变：扣住生效"
      : "VERDICT: ADVANCED — 截断已记账但 obs_cursor 前进 " + dObs + "：扣住未生效");
  } else {
    console.log("VERDICT: RAN_NO_TRUNCATION — 跑了但未触顶，本窗口未覆盖扣住路径");
  }
  console.log("delta: obs=" + dObs + " runs=" + dRuns + " truncated=" + dTrunc);
  ' /tmp/probe-before.json /tmp/probe-after.json
  ```

  **6) 收口（仅当需要时）**：`POST /forget {path, confirm:true, rootKey}`，页面移出所有读面，
  正文与审计行按永不删页纪律保留。


  ### 5.6-A 版本 A：副本根 `.v1-backup`（污染面最小，代表性弱）

  目标：`d-4FHjSKpibRr2d0_9BXaCqQ--阿尔法哨兵.v1-backup` / `default`
  （实测 `obs=3840 lag=191 pages=12 notes=0 headroom=600,000`，退避已过期；**注意** `…--阿尔法/default` 已不存在，
  `…--阿尔法哨兵`（非 backup）是空壳 `projects=[]`）。

  ```bash
  # 1) before
  kubectl --context <CTX> -n <NS> exec deploy/fd-memory -c fd-memory -- \
    env R=d-4FHjSKpibRr2d0_9BXaCqQ--阿尔法哨兵.v1-backup P=default node -e '<§5.6 第 1 步原文>' > /tmp/probe-before-A.json
  # 2) 探针写入（MCP memory_write_page；记下响应里的 path，下面用 NOTE_REL）
  # 3) 等 >10 分钟   4) after → /tmp/probe-after-A.json（同第 1 步，换输出名）
  # 5) 判定（§5.6 第 5 步原文，参数换 /tmp/probe-*-A.json）
  # 6) 收口：先忘 note，再忘它衍生的 L2
  kubectl --context <CTX> -n <NS> exec deploy/fd-memory -c fd-memory -- \
    env R=d-4FHjSKpibRr2d0_9BXaCqQ--阿尔法哨兵.v1-backup P=default REL=default/notes/<id>.md node -e '<§5.6-A 枚举原文>'
  ```

  **预期**：`pages=12`、`notes=0` 的窄面，衍生 L2 预计 **0–2 条**；即使留着，也在一个无消费方的备份根里。

  **写入后的回滚与复查（A 版专用，只写不执行）**

  ```bash
  # R1 枚举探针 note 的衍生 L2（REL 必须用 memory_write_page 响应里的 path 原样，见下方注意）
  kubectl --context <CTX> -n <NS> exec deploy/fd-memory -c fd-memory -- \
    env R=d-4FHjSKpibRr2d0_9BXaCqQ--阿尔法哨兵.v1-backup P=default REL=<写入响应里的 path> node -e '<§5.6-C 枚举原文>'

  # R2 逐条 forget 衍生 L2（对 R1 每行 FORGET 后的 path 各跑一次）
  curl -s -X POST http://<host>:<port>/forget -H "authorization: Bearer <令牌>" \
    -H "content-type: application/json" \
    -d '{"path":"<衍生页 path>","confirm":true,"rootKey":"d-4FHjSKpibRr2d0_9BXaCqQ--阿尔法哨兵.v1-backup"}'

  # R3 forget 探针 note 本体
  curl -s -X POST http://<host>:<port>/forget -H "authorization: Bearer <令牌>" \
    -H "content-type: application/json" \
    -d '{"path":"<写入响应里的 path>","confirm":true,"rootKey":"d-4FHjSKpibRr2d0_9BXaCqQ--阿尔法哨兵.v1-backup"}'

  # R4 复查（对 note 与本轮每个衍生页各跑一次，期望 verdict=FULLY_FORGOTTEN）
  kubectl --context <CTX> -n <NS> exec deploy/fd-memory -c fd-memory -- \
    env R=d-4FHjSKpibRr2d0_9BXaCqQ--阿尔法哨兵.v1-backup REL=<path> node -e '<§5.6-D 复查原文>'

  # R5 枚举归零复查（必须输出 0）
  kubectl --context <CTX> -n <NS> exec deploy/fd-memory -c fd-memory -- \
    env R=d-4FHjSKpibRr2d0_9BXaCqQ--阿尔法哨兵.v1-backup P=default REL=<path> node -e '<§5.6-C 枚举原文>'
  ```

  **`/forget` 契约（实测源码 `src/http.ts:1055`）**：platform/runner 令牌**必须**带 `rootKey`；
  person 令牌**不得**带（会 400 `rootKey_is_platform_seam_only`）；deployment/pod 令牌直接 403
  `person_token_required`——即回滚只能用与探针写入同一枚 platform 令牌。`confirm:true` 必填
  （否则 400 `confirm_required`）；重复 forget 幂等，返回 `{"forgotten":null,"already":true}`，不算失败。

  **注意**：`REL` 必须取 `memory_write_page` 响应里的 `path` 原样——本库实测存在**不含 `notes/` 段**的
  旧式 note 路径（如 `mission-planner/log-2026-11.md`），自己拼 `notes/` 会得到 `index_rows=0`
  的假阴性。

  ### 5.6-B 版本 B：mission-planner（代表性最好，回滚需枚举）

  目标：`d-i262i0TUwtF9WSLeX12COw` / `mission-planner`
  （实测 `obs=5108 lag=78 pages=630 notes=2 headroom=600,000`，退避已过期）。

  ```bash
  # 1) before
  kubectl --context <CTX> -n <NS> exec deploy/fd-memory -c fd-memory -- \
    env R=d-i262i0TUwtF9WSLeX12COw P=mission-planner node -e '<§5.6 第 1 步原文>' > /tmp/probe-before-B.json
  # 2) 探针写入（同上，记 path）   3) 等 >10 分钟   4) after → /tmp/probe-after-B.json
  # 5) 判定（§5.6 第 5 步原文，参数换 /tmp/probe-*-B.json）
  # 6) 收口：忘 note + 忘衍生 L2（本条最关键）
  kubectl --context <CTX> -n <NS> exec deploy/fd-memory -c fd-memory -- \
    env R=d-i262i0TUwtF9WSLeX12COw P=mission-planner REL=mission-planner/notes/<id>.md node -e '<§5.6-A 枚举原文>'
  ```

  **预期**：`pages=630` 的在用根，衍生 L2 可能 **数条**，必须按下面枚举后逐个 `/forget`。

  **写入后的回滚与复查（B 版专用，只写不执行；与 A 同序，仅目标与 rootKey 不同）**

  ```bash
  # R1 枚举（REL 取写入响应 path 原样）
  kubectl --context <CTX> -n <NS> exec deploy/fd-memory -c fd-memory -- \
    env R=d-i262i0TUwtF9WSLeX12COw P=mission-planner REL=<path> node -e '<§5.6-C 枚举原文>'
  # R2 逐条 forget 衍生 L2
  curl -s -X POST http://<host>:<port>/forget -H "authorization: Bearer <令牌>" \
    -H "content-type: application/json" \
    -d '{"path":"<衍生页 path>","confirm":true,"rootKey":"d-i262i0TUwtF9WSLeX12COw"}'
  # R3 forget 探针 note
  curl -s -X POST http://<host>:<port>/forget -H "authorization: Bearer <令牌>" \
    -H "content-type: application/json" \
    -d '{"path":"<path>","confirm":true,"rootKey":"d-i262i0TUwtF9WSLeX12COw"}'
  # R4 逐页复查（期望 FULLY_FORGOTTEN）
  kubectl --context <CTX> -n <NS> exec deploy/fd-memory -c fd-memory -- \
    env R=d-i262i0TUwtF9WSLeX12COw REL=<path> node -e '<§5.6-D 复查原文>'
  # R5 枚举归零复查（必须 0）
  kubectl --context <CTX> -n <NS> exec deploy/fd-memory -c fd-memory -- \
    env R=d-i262i0TUwtF9WSLeX12COw P=mission-planner REL=<path> node -e '<§5.6-C 枚举原文>'
  ```

  **B 版的额外成本**：`pages=630` 的在用根，一次蒸馏可能产出数条 L2，R2 需逐条执行；
  若某条衍生页被后续蒸馏再 supersede，它不会出现在枚举里（`sources` 未变但页已退役），
  因此 R5 必须为 0 才算收口——**只看 R2 是否 200 不够**。

  ### 5.6-D 复查命令（两版共用，只读；三分支已实测）

  ```bash
  kubectl --context <CTX> -n <NS> exec deploy/fd-memory -c fd-memory -- \
    env R=<ROOT> REL=<path> node -e '
  const {DatabaseSync}=require("node:sqlite");
  const fs=require("fs");
  const ROOT=process.env.R, REL=process.env.REL;
  const db=new DatabaseSync("/data/owners/"+ROOT+"/db/memory.sqlite",{readOnly:true});
  const idx=db.prepare("select count(*) c from pages where path=?").get(REL).c;
  let vec=0; try{vec=db.prepare("select count(*) c from page_vectors where page_rel=?").get(REL).c}catch{}
  const derived=db.prepare("select count(*) c from pages where type in (?,?) and sources like ?").get("fact","experience","%"+REL+"%").c;
  db.close();
  const f="/data/owners/"+ROOT+"/wiki/"+REL;
  const exists=fs.existsSync(f);
  const hasForgotten=exists && /forgotten_at:/.test(fs.readFileSync(f,"utf8"));
  console.log(JSON.stringify({rel:REL,index_rows:idx,vector_rows:vec,derived_l2:derived,file_exists:exists,has_forgotten_at:hasForgotten,
    verdict:(idx===0&&vec===0&&exists&&hasForgotten)?"FULLY_FORGOTTEN":"NOT_FORGOTTEN"}));
  '
  ```

  **判据（约束③，取更严一侧）**：`verdict=FULLY_FORGOTTEN`（索引行已删、向量已删、markdown 真源仍在且带
  `forgotten_at`）**且** `derived_l2=0` **且** §5.6-C 枚举复查为 0，三者同时成立才算「痕迹已收口」。
  只完成 `forget` 请求、不复查，不算收口。

  **复查命令实测（2026-11-10，只读，三分支）**：
  - 已遗忘页 `u-digest-bench@yizuo.local` / `default/notes/supv1.md` → `{index_rows:0, vector_rows:0, file_exists:true, has_forgotten_at:true, verdict:"FULLY_FORGOTTEN"}`；
  - 活跃页 `d-i262i0TUwtF9WSLeX12COw` / `mission-planner/log-2026-11.md` → `{index_rows:1, vector_rows:0, derived_l2:0, file_exists:true, has_forgotten_at:false}`（应判 NOT_FORGOTTEN）；
  - 路径陷阱：同一 note 若写成 `mission-planner/notes/log-2026-11.md`（多拼 `notes/`）→ `index_rows:0, file_exists:false`，
    会被误判为「已收口」——所以 REL 必须取写入响应原值。

  ### 5.6-E 两候选取舍判据（压成 3 条）

  1. **代表性**：要「结论能代表生产行为」选 `mission-planner`（在用 fleet 根，pages=630、notes=2）；要「只验证代码而不
     冒犯任何在用记忆」选 `…--阿尔法哨兵.v1-backup`（无消费方，但 15 天无更新、pages=12）。
  2. **污染与回滚成本**：`.v1-backup` 面窄（衍生 L2 预计 0–2 条）、但「往备份根写再遗忘」语义别扭；
     `mission-planner` 可能产出数条 L2，须逐条 forget + 枚举归零复查，回滚成本更高但路径清晰、可验证。
  3. **可执行性**：两者都必须靠**探针自身**触发（lag 均 <200，兜底扫描捞不到），写入前须再确认
     `next_attempt_at` 已过期且当日余额 ≥35k；此条不成立则无论选谁都拿不到结论——这是「能不能出结果」的硬前提。

  ### 5.6-F 写入前的只读预检（GO / NO-GO，已实测）

  第 3 条判据不能只写在文档里——写入前 MUST 跑一次预检，避免「探针写了但根本不会被调度」。
  本命令只读两个库，不写、不触发蒸馏：

  ```bash
  kubectl --context <CTX> -n <NS> exec deploy/fd-memory -c fd-memory -- node -e '
  const { DatabaseSync } = require("node:sqlite");
  const fs=require("fs");
  const day=new Date().toISOString().slice(0,10);
  const CAP=+(process.env.FD_MEMORY_DISTILL_DAILY_TOKENS??600000), MIN_HEADROOM=35000, NOW=Date.now();
  const tb=new DatabaseSync("/data/tokens.db",{readOnly:true});
  const led=new Map(tb.prepare("select owner_key,tokens from distill_budget where day=?").all(day).map(r=>[r.owner_key,r.tokens]));
  tb.close();
  const [root,proj] = process.env.T.split("::");
  const db0="/data/owners/"+root+"/db/memory.sqlite";
  if(!fs.existsSync(db0)){console.log("NO-GO  "+root+"/"+proj+"  | db 不存在");process.exit(0)}
  const db=new DatabaseSync(db0,{readOnly:true});
  const s=db.prepare("select obs_cursor,next_attempt_at from distill_state where project=?").get(proj)||{};
  const lag=(db.prepare("select COALESCE(MAX(rowid),0) m from observations where project=?").get(proj)||{}).m-(s.obs_cursor||0);
  db.close();
  const headroom=CAP-(led.get(root)||0);
  const r=[];
  if(!((s.obs_cursor||0)>0)) r.push("obs_cursor=0");
  if(!(lag>0)) r.push("pending=0");
  if(!(headroom>=MIN_HEADROOM)) r.push("headroom="+headroom+"<"+MIN_HEADROOM);
  if(!((s.next_attempt_at||0)<=NOW)) r.push("backoff="+Math.round(((s.next_attempt_at||0)-NOW)/60000)+"min");
  console.log((r.length?"NO-GO ":"GO    ")+root+"/"+proj+"  obs="+(s.obs_cursor??0)+" lag="+lag+" headroom="+headroom
    +" 触发="+(lag>=200?"兜底扫描":"需探针写入")+(r.length?"  | 原因: "+r.join("; "):""));
  ' T=<ROOT>::<PROJECT>
  ```

  **判据**：输出 `GO` 才允许执行 §5.6-A/B；`NO-GO` 必须放弃该目标或等次日预算重置，
  **不得带着 NO-GO 去写入**——那样只会得到一个「没跑」的窗口，白白污染一次记忆。

  **实测（2026-11-10，只读，三个目标）**：
  ```
  GO    d-i262i0TUwtF9WSLeX12COw/mission-planner              obs=5108 lag=78  headroom=600000 触发=需探针写入
  GO    d-4FHjSKpibRr2d0_9BXaCqQ--阿尔法哨兵.v1-backup/default obs=3840 lag=191 headroom=600000 触发=需探针写入
  NO-GO d-4FHjSKpibRr2d0_9BXaCqQ/wx-alpha                     obs=33921 lag=16 headroom=-2331 触发=需探针写入
        原因: headroom=-2331<35000; backoff=448min
  ```
  两个候选均为 GO；wx-alpha 被正确拦下（超上限且退避未过期）——与人工核对一致。

  ### 5.6-C forget 枚举命令（两版共用，只读；已实测链路）

  为什么能枚举：note 驱动的蒸馏会把 note 路径写进 L2 页的 `sources`（形如 `session:<project>/notes/<id>.md`）。
  全库实测 **3222 / 5542** 条 L2 页的 `sources` 含 `notes/`，链路成立。

  ```bash
  kubectl --context <CTX> -n <NS> exec deploy/fd-memory -c fd-memory -- \
    env R=<ROOT> P=<PROJECT> REL=<PROJECT>/notes/<id>.md node -e '
  const {DatabaseSync}=require("node:sqlite");
  const ROOT=process.env.R, PROJECT=process.env.P, REL=process.env.REL;
  const db=new DatabaseSync("/data/owners/"+ROOT+"/db/memory.sqlite",{readOnly:true});
  const rows=db.prepare("select path,type,title,updated_at from pages where project=? and type in (?,?) and sources like ?").all(PROJECT,"fact","experience","%"+REL+"%");
  console.log("derived pages referencing "+REL+": "+rows.length);
  for(const r of rows) console.log("  FORGET "+r.path+"  ["+r.type+"]  "+r.updated_at+"  "+String(r.title).slice(0,40));
  db.close();
  '
  ```

  逐个收口（对 `FORGET` 列出的每一行，以及探针 note 本身）：

  ```bash
  curl -s -X POST http://<host>:<port>/forget -H "authorization: Bearer <令牌>" \
    -H "content-type: application/json" \
    -d '{"path":"<上面列出的 path>","confirm":true,"rootKey":"<ROOT>"}'
  ```

  **枚举命令实测（2026-11-10，只读，双向验过）**：
  - 非零分支：`R=d-4FHjSKpibRr2d0_9BXaCqQ P=wx-alpha REL=wx-alpha/notes/06464803.md` → 返回 **3** 条
    （`facts/fact_68d09a32.md`、`experiences/experience_ca6e5e7a.md`、`experiences/experience_64eb7fa5.md`），
    与独立计数一致；
  - 零分支：`REL=mission-planner/notes/log-2026-11.md` → 返回 **0**，不报错。
  两向都过，说明它既不会漏（有产物时能列出），也不会把零结果当异常。

  **判据（约束③，取更严一侧）**：枚举结果必须逐条处理并复查一次枚举输出为 `0`，
  才可声称「探针痕迹已收口」。**只 forget note、不看枚举，不算收口**——衍生 L2 是独立页，不会被连带清除。

  **实测记录（2026-11-10，只读）**：第 1 步在 `mission-planner` 上跑通，输出
  `{"obs_cursor":5108,"max_rowid":5186,"pending":78,"tokens":0,"runs":0,"truncated_runs":0,"last_error":"daily_budget_exhausted","gaps":8}`；
  第 5 步用人工构造的 before/after 对验过 `HELD` 与 `NO_RUN` 两条分支（`truncated+1 且 obs 未变` → HELD；
  两份相同快照 → NO_RUN），确认判据不会把「没跑」误报成「扣住」。

## 6. 生产证据与由此暴露的新缺陷（2026-11-11 只读取证）

- [x] 6.1 **「扣住游标」在生产已被自然触发，且判据非空**。目标
  `d-fleet_1793411839219_jv6bm9` / `m_1793411839219_ld494z`（非人为探针，是线上自然运行）：

  ```
  distill_state:  last_error=extract_truncated  gaps=1  updated_at=2026-11-10T13:38:45.659Z
                  note_cursor=2026-11-08T18:51:58.936Z   handoff_cursor=2026-11-09T21:04:25.168Z
  该 project 实际材料：notes total=174  max_updated_at=2026-11-10T13:30:58.859Z  未游标化=54
                      handoffs total=2  max_created_at=2026-11-10T13:30:50.474Z  未游标化=1
  owner 当日账本：runs=4  truncated_runs=3  tokens=212,242
  ```

  **为什么这算证据（而前面的窗口不算）**：游标之后**确实存在**未处理材料（54 条 note + 1 条 handoff），
  而两条游标都停在截断之前——旧代码会在该次调用后无条件把这些游标推到最新并置 `last_error=null`，
  新代码则停在原地并留下 `extract_truncated`。材料因此**没有被跳过**，这是 2.2 要证明的那件事。
  `obs_cursor=0` 段是空的（该 project `observations count=0`），所以判据落在 note/handoff 两条游标上，
  不是靠「恒为 0 的观测游标」凑出来的。

- [x] 6.2 **由此暴露的新缺陷：扣住之后没有任何重试来源，材料会滞留**（2026-11-10 发现 → 2026-11-11 修复，见 6.3）
  实测：`next_attempt_at` 的重试时点已过 **162 分钟**，而 `distill_state.updated_at` 仍停在
  `2026-11-10T13:38:45Z`——三小时内一次都没重试。原因是两条链路都不覆盖这种情况：
  - `holdCursorForTruncation()` 只置 `last_error` + `next_attempt_at`，**不把 key 放回 pending**，而
    `distillOne` 开头已 `this.pending.delete(key)`；
  - `fallbackScan()` 对 d-根只按 **观测 lag** 判（`maxObservationRowid - obs_cursor >= 200`），
    而该 project 观测数为 0 → lag 恒 0 → **永远不会被兜底扫到**。u-根那条分支才看 note/handoff lag。

  后果：d-根里「材料只在 note/handoff、且被截断扣住」的 project，扣住是对的、重试却不会发生，
  54 条 note 会无限期滞留——属于「任务挂着 queued 却不在链上」的同族问题。
  **修法方向（不在本 change 执行，留作下一项）**：d-根 fallback 纳入 note/handoff lag（与 u-根对称），
  或 hold 后把 key 带退避重新放回 pending；两者都需配一条「hold 后 N 分钟内必有二次尝试」的测试。
  verify（补上时用）：构造「观测为 0、note 未游标化、每次必触顶」的 d-根，断言第二轮会被重新调度
  而不是静默停住。

- [x] 6.3 **修复 6.2：d-根发现与排队都对 note/handoff 对称**（fd-memory `802eb42`）
  - **发现面**（比 6.2 原描述更深一层）：d-根的 project 集合原先只来自 `recentObservations(2000)`。
    「材料全在 note/handoff、观测为 0」的 project 于是**根本不进扫描视野**——不是排不上队，是看不见。
    改为对所有根都并入 `distinctProjects()`（页索引是唯一知道该 project 存在的地方）。
  - **排队面**：d-根门限从「仅观测 lag ≥ 200」改为 `lag >= FALLBACK_CURSOR_LAG || noteLag || handoffLag`，
    与 u-根分支对称。
  - **时序未变**：`distillOne` 仍遵守 `next_attempt_at`，所以扣住的 project 在 15 分钟退避后才回来，
    不是立刻重试；上方按 owner 的预算闸门仍然生效。
- [x] 6.4 **测试先写、先红、再转绿**（TDD，按 6.2 的 verify 条件）
  - 测试名：`d-root: a held batch is attempted again within 30 minutes (hold must not strand material)`
  - 首跑**红在更强的断言**上：`首轮兜底扫描应发现这个只有 note 的 d-根 project`，`actual: 0`——
    即它先抓到「看不见」，而非原先假设的「排不上队」，说明 6.2 的诊断还差一层。
  - 修复后该用例转绿；全量 **205/205**、leak-check `PASS (138 files, 0 hits)`。
  - 回滚点（约束②）：纯逻辑改动、无 schema/计费列变更，回滚 = 退回 `91d8d34`；数据库中
    被扣住的 project 会恢复为「扫不到」的原状态，不影响既有页面与账本。


- [x] 6.5 **生产验证：滞留修复已生效**（2026-11-11，滚动后实测）
  对象 `d-fleet_1793411839219_jv6bm9` / `m_1793411839219_ld494z`（6.1 里被扣住的那个）：

  ```
  before（旧 pod，sha-1beda25）  updated_at=2026-11-10T13:38:45.659Z  last_error=extract_truncated
  after （新 pod，sha-e6fdc82）  updated_at=2026-11-10T18:39:05.973Z  last_error=LLMRetryError … 429/503
  新 pod 起始时间                 2026-11-10T18:36:50Z
  游标                            未变（note_cursor=2026-11-08T18:51:58.936Z，54 条 note 仍未游标化）
  ```

  **结论**：滞留 162 分钟的项目在新镜像起来后约 **2 分钟**内被自动重试——`802eb42` 的
  「发现 + 排队 + 遵守退避」在真实生产流量上生效。**这次重试本身失败**，原因与我们的改动无关：
  上游模型返回 `RateLimitError 429`（同批其它 d-根也是 503/429）。游标按纪律保留，
  材料没有丢，等上游恢复后会继续重试。

  **这个结论的边界**：它证明的是「扣住之后会有人再来试」，**不证明「重试最终成功」**——
  后者取决于上游可用性，不能记在本变更头上。