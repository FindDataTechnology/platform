# Review — add-tide-work-pool-ordering（tide REVIEWER）

- reviewer role: tide-reviewer（只读；未改特性代码、未勾选 tasks、未 commit、未合并）
- change: `add-tide-work-pool-ordering`（capability `tide-task-allocation`，ADDED）
- wave: `backlog-1797132623628-3lkhpr`
- base / branch: `d7105db175d918ec819caec40c1d0666d5e3d097` / `drive/add-tide-work-`（HEAD == base，改动全在工作树）
- verdict: **fail（block）** — 4 条 must-fix / 1 条 should-fix / 1 条 nice-to-have；证据在下文复跑命令与真实输出。

---

## 一、spec 一致性（逐条对拍，真 sqlite）

被测 delta：`openspec/changes/add-tide-work-pool-ordering/specs/tide-task-allocation/spec.md`

| Scenario | 判据 | 复跑命令 | 结果 |
|---|---|---|---|
| 池序压过台账序 | pri=9 queued 与 pri=0 running | `node --test lib/tide-pool.test.js` ①：台账 `task-queued-high,task-running-low`，池序 `task-running-low,task-queued-high` | 符合 |
| blocked 不扣住池槽 | ceiling=2、1 running、2 blocked | ③′：`active=1 freeToPool=1 reserved=1 freeToOffer=1` | 符合 |
| 超满波次不出负数槽位 | capacity=1、3 running/leased | ④′：`reserved=3 active=4 freeToPool=0 freeToOffer=0` | 符合 |
| 同毫秒建卡不漂 | 同态同 pri 同 created_at 读两次 | ②/②′：两次排面一致；但 `task_id ASC` 实现为 `localeCompare`，与 SQLite BINARY 序分叉 | 排面稳定，决胜键实现偏离 spec |

Requirement 条文：状态序 / 同态 `priority DESC → created_at ASC` / `freeToPool = ceiling − 池序行数` / 槽位地板 0 / `reserved` 只计 running+leased / 纯读无状态变更 —— 条文层面符合；但「纯读」被 F5 真实现反证。

---

## 二、四约束复核（工作树纪律）

- 只改点名文件：`git status` = 3 改 + 4 新，落在本 change 实现面；`.facet-acp-sessions.json` 为 ACP 会话登记器自动追加，非实施手改。结算必须逐文件 `git add`，禁止 `-A`。
- 未跑全量测试：tasks.md 只声明单文件测试，本轮按要求只跑单文件；未声称全量绿。
- 未合并 main：`git rev-parse HEAD` == base，无 merge commit。
- 未 commit：全部改动在工作树。

---

## 三、发现（must / should / nice）

### F1（must-fix）安装包丢 `lib/tide-pool.js`，新命令在发布形态直接死
- **位置**：`scripts/build-facet-tide.mjs:33` 只登记 `scripts/tide-pool.mjs`；`scripts/tide-pool.mjs:18` 却 `import "../lib/tide-pool.js"`，CLOSURE 无该文件。
- **复跑**：`node scripts/build-facet-tide.mjs --out /tmp/ftb-cur3.hdY2qK` → exit 1，第 5 条 `scripts/tide-pool.mjs: Error [ERR_MODULE_NOT_FOUND]: Cannot find module '/private/tmp/ftb-cur3.hdY2qK/lib/tide-pool.js'`；`ls /tmp/ftb-cur3.hdY2qK/lib` = `temp-registry.mjs turn-claim.js wave-ledger.js`。
- **负向对照**：`git archive d7105db17 | tar -x -C /tmp/base-tree3.IcxPSX` 后同命令构建 → exit 1，仅 4 条失败且无 tide-pool 条目；第 5 条由本 change 引入。
- **最小修**：CLOSURE 在 `lib/wave-ledger.js` 旁加 `"lib/tide-pool.js",`，再跑 build，失败条目数回到 4。

### F2（must-fix）`--wave` 写错即抛 TypeError 崩溃
- **位置**：`lib/tide-pool.js:155-159`：`getWaveLedger()` 返回 null 后仍取 `wave.waveId`。
- **复跑**：`node scripts/tide-pool.mjs --db /tmp/review-pool/fleets.db --wave typo-wave` → `tide pool: TypeError: Cannot read properties of null (reading 'waveId')`（栈指向 `lib/tide-pool.js:159`），exit 1。
- **最小修**：`if (!wave) throw new Error(\`WAVE_NOT_FOUND: ${targetWaveId}\`)`，并补一条负例测试。

### F3（should-fix）决胜键不是 spec 写的 `task_id ASC`
- **位置**：`lib/tide-pool.js:71`、`:84` 用 `localeCompare`；spec 的 `task_id ASC` 对应 SQLite BINARY 序。
- **复跑**：`node -e 'const a="task-a",b="task-B"; console.log(a.localeCompare(b), a<b?-1:1)'` → `-1` 与 `1`（相反）；`["task-a","task-B"].sort((x,y)=>x.localeCompare(y))` = `task-a,task-B`，`.sort()` = `task-B,task-a`。真实建卡时间不同时 `created_at` 先决胜，故本例排面仍稳定；一旦同毫秒同优先级混大小写/`task-B` 与 `task-a` 同时出现就分叉。
- **最小修**：字节比较 `a.taskId < b.taskId ? -1 : a.taskId > b.taskId ? 1 : 0`。

### F4（must-fix）直跑入口在符号链接路径下静默空转、exit 0
- **位置**：`scripts/tide-pool.mjs:98` 用字符串 `file://${process.argv[1]}` 比 `import.meta.url`，argv[1] 不解析 realpath、不做 URL 编码。
- **复跑**：`node /private/tmp/spacefree/scripts/tide-pool.mjs --db /tmp/review-pool/fleets.db --wave wave-smoke` → 正常出排面；`node /tmp/spacefree/scripts/tide-pool.mjs …`（`/tmp`→`/private/tmp` 软链）→ **无任何输出，exit 0**。
- **后果**：文件头第 8 行宣传的直跑用法在常见检出路径下「什么都没发生但报成功」。
- **最小修**：`pathToFileURL(process.argv[1]).href === import.meta.url`，负例从软链与含空格路径各跑一次。

### F5（should-fix）`--db` 写错会造出一本台账，并把路径错读成「没有波次」
- **位置**：`scripts/tide-pool.mjs:33-35` 无条件 `mkdirSync`；`lib/wave-ledger.js:80-88` 的 `getWaveDb()` 建表。
- **复跑**：空目录 `BAD=$(mktemp -d /tmp/bad-db.XXXXXX)` → `node scripts/tide-pool.mjs --db "$BAD/fleets.db"` 打印 `tide pool: 无可用波次（先 dispatch 起一个）`，exit 0，同时落盘 159744 字节 `fleets.db`。文件头 `:5` 自称「Pure read — no claims, no writes」，与实测相反。
- **最小修**：`existsSync(dbPath) || throw new Error(\`LEDGER_NOT_FOUND: ${dbPath}\`)`，把建库留给写路径。

### F6（nice-to-have）两处死代码 + 缺值崩溃
- **位置**：`lib/tide-pool.js:136-137` `const db = getWaveDb(); void db;`（`listWaves` 自身会抛同一未配置错误）；`scripts/tide-pool.mjs:20-21` `REPO_ROOT` 算完即 `void`。`node scripts/tide-pool.mjs --db` → `TypeError [ERR_INVALID_ARG_TYPE]: The "path" argument must be of type string. Received undefined`（`scripts/tide-pool.mjs:34`）。
- **最小修**：与 F2/F5 同批做 arg 校验即可，共减 4 行。

---

## 四、复跑命令与真实输出

```
node --test lib/tide-pool.test.js                       → 11 pass / 0 fail，exit 0
node --test scripts/test-tide.mjs scripts/test-facet-cli-modules.mjs → 46 pass / 1 fail
  唯一红：scripts/test-facet-cli-modules.mjs:317 期望 /未配置 provider/，
  实得 'facet: turn ended without any assistant output (model unavailable or refused)'；
  落点 facet/cli/facet.js，本 change 未触碰，本机 provider 环境差异；CI 为 unknown（HEAD==base，无本 change 的 CI run），tasks.md:16 的证据缺口仍在。
openspec validate add-tide-work-pool-ordering --strict  → valid，exit 0
node scripts/build-facet-tide.mjs --out /tmp/ftb-cur3.hdY2qK → exit 1（5 条失败，含 tide-pool，base 同条件 4 条）
node scripts/tide-pool.mjs --db /tmp/review-pool/fleets.db --wave typo-wave → TypeError，exit 1
node /tmp/spacefree/scripts/tide-pool.mjs ...          → 无输出，exit 0
node scripts/tide-pool.mjs --db <空目录>/fleets.db      → “无可用波次” + 落盘 159744 字节，exit 0
```

---

## 五、下一轮实施输入

1. CLOSURE 补 `lib/tide-pool.js`（F1），以 build 冒烟失败条目数 == base 的 4 为收口证据。
2. 未知 `--wave` 给明确错误（F2），补 `readPoolFace({waveId:"no-such"})` 负例。
3. `isMain` 改 `pathToFileURL`（F4），负例从 `/tmp` 软链与含空格路径各跑一次，必须出排面而非 exit 0。
4. 决胜键改字节序（F3）；`--db` 不存在时报错而非造库（F5）；两处死代码与缺值崩溃（F6）同批清。
5. 本轮未声称 CI 通过；结论只认工作树 diff、单文件测试与 bundle 冒烟，CI 仍为 unknown。

---

verdict: fail