# Verifier evidence — bl-add-tide-work-pool-ordering--verify

- verdict: **block**
- byRole: verifier (tide VERIFIER — evidence only; no feature edits, no checkbox ticks, no commit, no merge)
- at: 2026-12-13T03:54:48Z (timestamped note follows: `verify-20261213-115448.md`)
- change: `add-tide-work-pool-ordering`
- wave: `backlog-1797132623628-3lkhpr`
- base: `d7105db175d918ec819caec40c1d0666d5e3d097`  branch: `drive/add-tide-work-`（HEAD==base，改动全在工作树）

**卡片停在未过：CI no-run + reviewer must-fix F1/F2/F4 仍开。不写 pass 行。**

## 完成判据（硬约束）核对

| 判据 | 结论 | 证据 |
|---|---|---|
| CI 绿 | ✗ 不满足 | `gh run list --repo FindDataTechnology/platform --commit d7105db175d918ec819caec40c1d0666d5e3d097 --limit 5 --json headSha,conclusion,status,databaseId` → `[]`（exit 0，无任何 run）。no-run 不是绿。 |
| acceptance 打到真实判点 | ✓ 4/4 Scenario 打到真 sqlite / 真 CLI | `node /tmp/vp-pool-probe.mjs` 见下 |
| reviewer must-fix 未阻断 | ✗ F1（bundle 缺 `lib/tide-pool.js`）、F2（坏 `--wave` TypeError）、F4（软链路径静默空转）复跑仍红 | 见下 |

两条硬约束缺 CI 绿 ⇒ change 不得完成、不得进 merged。

## CI（唯一指定命令，真实返回）

```
gh run list --repo FindDataTechnology/platform --commit d7105db175d918ec819caec40c1d0666d5e3d097 --limit 5 --json headSha,conclusion,status,databaseId
```
真实输出：`[]`，exit 0。一次返回、未超时 ⇒ 不是 BLOCKED(ci-unreachable)，是 no-run / unknown，无 run id 可报。

## acceptance — 逐 Scenario 真判点

探针 `node /tmp/vp-pool-probe.mjs`（仓外临时文件，真建波次／真建卡／真 offer→claim→start→settle(blocked)，再走生产 IO `readPoolFace`）。真实输出：

```
PASS S1 池序压过台账序 :: ledger=["task-queued-high","task-running-low"] pool=["task-running-low","task-queued-high"]
PASS S2 blocked 不扣住池槽 :: slots={"ceiling":2,"reserved":1,"active":1,"freeToPool":1,"freeToOffer":1} blocked=stuck-1,stuck-2
PASS S3 超满波次不出负数槽位 :: slots={"ceiling":2,"reserved":3,"active":3,"freeToPool":0,"freeToOffer":0}
PASS S4 同毫秒建卡不漂 :: read1=["task-a","task-B"] read2=["task-a","task-B"] (tie-break task_id)
```

CLI 判点：`node scripts/tide-pool.mjs --db <db> --wave wave-s4 --json` 连跑两次 → `/tmp/vp-cli-1.json` 与 `/tmp/vp-cli-2.json` 逐字节相同（`diff` 无输出）；`node scripts/tide.mjs pool --db <db> --wave wave-s2` → `slots: ceiling=2 reserved=1 active=1 freeToPool=1 freeToOffer=1` + `blocked（不占池槽）: 2`，wrapper 真派发。
单测：`node --test lib/tide-pool.test.js` → 11 pass / 0 fail。
strict：`openspec validate add-tide-work-pool-ordering --strict` → `Change 'add-tide-work-pool-ordering' is valid`，exit 0。

### 逐任务判定

- 1.1 / 1.2 / 3.2（纯函数次序 + 槽位边界 + 同毫秒确定性）PASS — 11/11 + S1/S4 真 sqlite。
- 1.3 / S1–S3 PASS — 真 ledger API 造行（非纯函数桩），readPoolFace 结果如上。
- 2.1 CLI PASS — `--json` 两次一致、blocked 单列、槽位正确。
- 2.2 wrapper PASS — `tide pool` 真派发到 `tide-pool.mjs`。
- 2.3 bundle FAIL — 见 F1。

## 失败项（复跑命令 + 真实输出）

**F1（reviewer must-fix，仍开，阻断完成）** 安装包丢 `lib/tide-pool.js`，`tide pool` 在发布形态直接死：
复跑 `node scripts/build-facet-tide.mjs --out /tmp/vp-build.LHntu1` → 5 条 closure smoke failed，其中
`scripts/tide-pool.mjs: Error [ERR_MODULE_NOT_FOUND]: Cannot find module '/private/tmp/vp-build.LHntu1/lib/tide-pool.js' imported from .../scripts/tide-pool.mjs`；
`ls <out>/lib | grep tide-pool` → 空。`scripts/build-facet-tide.mjs:33` 只登记 `scripts/tide-pool.mjs` 未登记依赖 `lib/tide-pool.js`，tasks.md:14「安装版不丢命令」不成立。

**F2（reviewer must-fix，仍开）** `node scripts/tide-pool.mjs --db <db> --wave typo-wave` → `tide pool: TypeError: Cannot read properties of null (reading 'waveId')` at `lib/tide-pool.js:159`（:155 未判 null）。

**F4（reviewer must-fix，仍开）** `node /tmp/spacefree/scripts/tide-pool.mjs --db <db> --wave wave-s2` → 零输出、exit 0（静默空转）。`scripts/tide-pool.mjs:98` 用 `import.meta.url === \`file://${process.argv[1]}\`` 比，`file`→`/private/file` 软链路径下不解析 realpath、URL 编码，main 不执行。

**F5（reviewer should-fix，仍开）** `mktemp -d` 下 `--db <bad>` 落盘 159744 字节 `fleets.db`（纯读却建库）。

**回归红测（非本 change 引入）** `node --test scripts/test-tide.mjs scripts/test-facet-cli-modules.mjs` → 46 pass / 1 fail；唯一红 `test-facet-cli-modules.mjs:317` provider gate（本机 provider 环境差异，`facet/cli/facet.js` 未触碰）。本轮 CI 为 no-run，不拿本地测试冒充 CI。

## 最终 gate（原样报告）

见时间戳 note `verify-$(date +%Y%m%d-%H%M%S).md` 中 `tide-regate` 段落（本文件写成后执行）。退出码 0=pass / 1=block / 2=unknown，原样记录，不升级。

## 可复跑命令清单

```
gh run list --repo FindDataTechnology/platform --commit d7105db175d918ec819caec40c1d0666d5e3d097 --limit 5 --json headSha,conclusion,status,databaseId
node --test lib/tide-pool.test.js
openspec validate add-tide-work-pool-ordering --strict
node /tmp/vp-pool-probe.mjs                              # 真 sqlite 四 Scenario（仓外）
node scripts/tide-pool.mjs --db <db> --wave wave-s4 --json   # 两次 diff
node scripts/tide.mjs pool --db <db> --wave wave-s2
node scripts/build-facet-tide.mjs --out /tmp/vp-build.LHntu1 # F1
node scripts/tide-pool.mjs --db <db> --wave typo-wave        # F2
node scripts/tide-regate.mjs bl-add-tide-work-pool-ordering--verify --role verifier --db /Users/chengsishi/.facet/tide.db
```
