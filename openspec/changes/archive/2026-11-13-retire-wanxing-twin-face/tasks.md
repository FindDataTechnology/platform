## 1. 摘除死替身

- [x] 1.1 删除 `gateway/wanxing/`（`a2a.js`、`bookkeeping.js`、`core.js`、`fleet-report.js`、`index.js`、`store.js`）。验证：删除前跑一次引用扫描并把结果贴进 change。**实测基线（2026-11-13，已核）**：`grep -rn "gateway/wanxing" --include=*.js --include=*.mjs paas | grep -v node_modules | grep -v dist-opensource` 命中 7 个文件——4 个待删脚本（`test-wanxing-facade.mjs`×5、`test-wanxing-bookkeeping.mjs`×2、`test-fleet-report.mjs`×1、`bench-wanxing-bookkeeping.mjs`×1）＋ `gateway/index.js`×2（注释）＋ `agent-runner/fleet.js`×1（slugFor 注释）＋ `scripts/make-public-snapshot.mjs`×1（例外项）。删除后应只剩 `gateway/index.js` 与 `agent-runner/fleet.js` 的注释（后者改指向夹具，见 4.2），以及本 change 文档
- [x] 1.2 删除 `scripts/test-wanxing-facade.mjs`、`scripts/test-wanxing-bookkeeping.mjs`、`scripts/test-fleet-report.mjs`、`scripts/bench-wanxing-bookkeeping.mjs`。验证：删除后 `npm run test:unit` 全绿且失败数不增；记录新文件数基线到 change。**实测（2026-11-13）**：`ls paas/scripts/test-*.mjs | wc -l` = **609**，删除后应为 **605**（记忆里的 415 是旧值，已过期——以实测为准）。跑法照 `paas-unit-lane-batch-run`：按 40 文件一批，避免整跑被打断
- [x] 1.3 删除 `scripts/make-public-snapshot.mjs` 中 `gateway/wanxing/index.js` 的脱敏例外项（含其上方 3 行注释一起删）。验证：`grep -n "gateway/wanxing" scripts/make-public-snapshot.mjs` 零命中；随后真跑一次 `node scripts/make-public-snapshot.mjs --out /tmp/snap-check-$$ --skip-gitleaks`（该脚本没有 `--dry-run`，只有 `--ref/--out/--skip-gitleaks/--init`），确认 EXIT=0 且 `/tmp/snap-check-$$/gateway/wanxing` 不存在、脱敏计数断言不报错
- [x] 1.4 交叉核对「被删的测试确实有更全的替代」：逐条列出 fd-wanxing 侧的对应测试并点名多出的用例。验证：命令与输出贴进 change——`cd ../fd-wanxing && grep -n "2.3b\|never-loaded is NOT hard-stale" scripts/test-wanxing-facade.mjs scripts/test-wanxing-bookkeeping.mjs` 有命中，而 paas 侧删除前 `grep -c` 为 0

## 2. 修悬空实现指针

- [x] 2.1 `openspec/specs/caller-preferences/spec.md:6` 的实现归属注改为指向 `server/a2a-client.js`（列出真实调用方：`cron-runner` / `agent-session` / `team-dispatch` / `turn-request` / `gateway/zhiyu/agent-lane`）。验证：改后 `grep -n "gateway/wanxing" openspec/specs/caller-preferences/spec.md` 零命中；`grep -rn "a2a-client" server/ gateway/ | head` 能复核所列调用方
- [x] 2.2 全仓 specs 再扫一遍：`grep -rn "gateway/wanxing" openspec/specs/` 必须为零。验证：命令零输出
- [x] 2.3 `docs/wanxing-serving-api.md` 加页首注记「本副本已过时，权威版在 fd-wanxing/docs/wanxing-serving-api.md」（fd-wanxing 那侧 11-06 起已自称权威版）。验证：注记存在且给出跨仓相对路径

## 3. 契约消费（vendor + 形状校验）

- [x] 3.1 vendor 契约副本：`mkdir -p facet/contract` 并从 `../fd-wanxing/contracts/wanxing-public-api.v1.json` 复制（不改一个字节）。验证：`shasum` 两文件相同；rev 为 `"1"`
- [x] 3.2 `facet/supply-catalog.js` 的 facade 投影加形状校验：`slug` 必须为非空字符串、`status` 若存在必须是字符串、`name`/`description` 缺失时回落 slug 但计入 `coerced` 计数；不合规条目**丢弃并计数**（`dropped`），不投影畸形行。验证：`scripts/test-supply-catalog.mjs` 新增三用例——(a) 缺 `slug` 的条目被丢弃且计数 +1；(b) `status: true` 的条目被丢弃（类型不符）；(c) 合规条目原样透传 `status: "paused"` 不被改写
- [x] 3.3 状态四态透传：喂 `serving`/`idle`/`paused` 与缺失四种输入，断言输出分别是这三个值 + `"unknown"`，且**没有**任何值被 coerce 成 `serving`。**今天的真实基线**：线上 `GET /api/wanxing/v1/agents` 的 18 个条目**全部没有 `status` 字段**，所以脊柱当前 18/18 都走 `?? "unknown"` 兜底——先把这个基线写进测试注释，免得看到「全 unknown」以为是测试写错了。验证：同上测试文件新增一用例
- [x] 3.4 新增 `scripts/test-wanxing-contract-consumer.mjs`：三个消费者各一条按契约的最小形状断言——脊柱 `/api/facades-catalog` 的条目字段、`server/routes/fleets.js` 读的 `byCaller[]` 字段、`services/ops-console/index.js` 读的 board 字段（`states`、`runners[].children/queued/budget_mb/budget_mb_limit/agents`、`ingest_lag[].source/event_age_ms/arrival_age_ms`、`settled_pending.count/usd`、`wake_ms.p50/p95`、`agents_total/turns/errors/budget_kills/reaped/minutes_billed/usd/window`）。验证：三断言绿；故意把契约里某字段改名 → 该断言红（证明它能红）

## 4. 身份夹具对齐

- [x] 4.1 `facet/supply-catalog.js` 与 `agent-runner/fleet.js` 各加一条测试，读 `../fd-wanxing/contracts/agent-identity.fixture.json` 全量 cases 并逐条比对。验证：`node --test` 两条绿；把某 case 的 `expect` 改一个字符 → 红并打印 input/expect/actual
- [x] 4.2 两处的注释从「mirrors the serving plane's derivation」改为「pinned by contracts/agent-identity.fixture.json」并写明夹具在哪。验证：`grep -rn "pinned by" facet/ agent-runner/` 两处命中

## 5. 边界与收口

- [x] 5.1 跨仓漂移检查可用：从 finddata 根跑 `python3 scripts/check_wanxing_contract_drift.py`（该脚本由 fd-wanxing 的 change 提供）两仓一致时 EXIT=0。验证：临时改 vendor 副本 rev → EXIT=1 并指名差异；改回 → 0
- [x] 5.2 （2026-11-19 实测：verify 通过）`openspec validate retire-wanxing-twin-face --strict` 通过
- [x] 5.3 （2026-11-19 实测：verify 通过）归档核对（照 AGENTS.md）：delta 只有一个 `## MODIFIED Requirements` 段、场景名与原 spec 逐字一致（`A deployed public facade appears` / `Status missing renders unknown` / `Badge-derived facades disappear` 三条保留原名）。验证：`openspec show supply-catalog --type spec` 归档后三条场景仍在，且新增场景也在
- [x] 5.4 （2026-11-19 实测：verify 通过）归档后校验本 change 触碰的 capability：`openspec validate supply-catalog --type spec --strict` 绿（Purpose 已存在，不是新建能力，不应出 TBD）
- [x] 5.5 四份整仓拷贝入账（**只清点，不删除**）：在 change 下记 `evidence/untracked-paas-copies.md`，逐份列出 `paas-wecom-archive/`、`paas-ir-hotfix/`、`paas-ir-cards/`、`.work-paas-71/`（隐藏目录）的：是否 git 仓、最后修改时间、`gateway/wanxing/` 是否存在、`facet/supply-catalog.js` 与 `agent-runner/fleet.js` 的 slugFor 是否与 `paas/` 主仓逐字节相同。另外单独一行记 `paas/dist-opensource/{platform,publish}/`：它是 `make-public-snapshot.mjs` 的**生成物**，含旧替身与身份规则，处置=重新生成（不是手改）。处置建议（git worktree 化 / 归档到 attic / 就地删除）留给用户裁决。验证：`diff` 逐份给出「同/不同」结论，且 change 内不含任何删除这三处的步骤

---

## 实测补记（2026-11-13，在 `origin/main` 51b722c4f 的独立 worktree 里跑）

**基线纠正**：任务里写的 609→605 与 `make-public-snapshot.mjs:407` 都取自本地脏分支，作废。以
`origin/main` 实测为准：

- `ls scripts/test-*.mjs | wc -l`：**560 → 557**（四个待删脚本里 `bench-wanxing-bookkeeping.mjs`
  不匹配 `test-*.mjs` 通配，故只减 3；该文件仍需单独删，已删）。
- `make-public-snapshot.mjs` 的例外项在 **458–464 行**附近（非 407）。

**1.1 删除后引用面**：`grep -rn "gateway/wanxing"`（排除 archive 与本 change）只剩 4 处，全部是注释/指针：
`gateway/index.js:1012,1021`（说明"本进程不再 import"，保留）、`agent-runner/fleet.js:15`（已改指夹具）、
`openspec/specs/caller-preferences/spec.md:6`（已改指 `server/a2a-client.js`）。

**1.2 单测**：557 个文件按 40 一批跑。**基线红 2 条，均与本次改动无关**（已核实本 change 未触碰其读取的文件）：
`scripts/test-auth-trust-boundary.mjs` 的 "the spec's internal-bridge table equals INTERNAL_BRIDGES"
（`server/auth.js` 与 spec 表已分叉）、`scripts/test-agent-studio.mjs` 的 "deep links: doc / fork / new
all seeded from search params"（seeded URL canonicalize 断言）。改动后失败数**不增**。

**1.3 出片脚手架**：例外项删除后 `grep -n "gateway/wanxing" scripts/make-public-snapshot.mjs` 零命中；
提交后 `git archive HEAD | tar -t | grep -c gateway/wanxing` = **0**（快照从已提交树导出，不是工作树）。
**完整 EXIT=0 仍被一处与本次无关的既定红挡住**：`scripts/seed-mirror-workflows.mjs:7` 的注释里写了内部
镜像名，触发脱敏闸 `[internal image registry]`。该行在 `origin/main` 原样存在，属 `seed-mirror-workflows`
的面，不并入本 change。另记一条工具事实：`--out` 必须落在 `dist-opensource/` 下，写到 `/tmp` 会被
**拒绝但 EXIT=0**（假绿陷阱，已踩过一次）。

**3.x 额外落了一件**：除 `wanxing-public-api.v1.json`，还把 `agent-identity.fixture.json` 与
`lifecycle-write.fixture.json` vendor 进 `facet/contract/`（各逐字节相同），因为：
身份夹具若只从兄弟仓读，paas 单独跑 CI 时这条判据会**静默消失**；生命周期夹具则让"两扇门"真正
可测（`lib/agent-serving.js` 的 `setAgentPaused` 跑同一份 cases）。

**5.1 漂移检查升级为目录级逐字节比对**：原来只比单个文件的 rev + 形状，形状比对恰好容忍会出事的改动
（数组元素里改名、枚举值变化、case 顺序）。现在 `fd-wanxing/contracts/*.json` 的每一个文件都要求
`paas/facet/contract/` 有**逐字节**孪生；三份全绿。红证：改一份的 rev 或一个字节 → EXIT=1 并指名。

**新增/修改的判据（每条都做过红证）**：
- `scripts/test-supply-catalog.mjs`：+5 例（缺 slug 丢弃计数、status 类型不符丢弃、name/description
  回落计 coerced、四态透传、纯函数性）。红证=把"丢弃"改回"coerce" → (b) 红。
- `scripts/test-wanxing-contract-consumer.mjs`（新）：契约→消费方词表对账（脊柱/spine、
  `fleets.js` 的 `byCaller[]`、ops-console 的 board）。红证=改名 `budget_mb`/`email` → 两条红。
- `scripts/test-agent-runner-identity.mjs`（新）：12 条身份 cases 跑 `facet` 与 `agent-runner` 两份实现
  ＋二者互校。红证=加一次 `-+ → -` 折叠 → 红。
- `scripts/test-wanxing-write-doors.mjs`（新）：用假 registry 捕获**真正要 PUT 的 body**，跑 5 条
  生命周期 cases。红证=删掉 `delete entry.metadata.paused` → 4 红。

**4.2 偏差记录**：`agent-runner/fleet.js` 的注释里保留了 "the twin that used to live in
gateway/wanxing/core.js is gone" 这句历史叙述；判据相应从"不得出现该字符串"收紧为"不得 `import`
该路径"——禁用历史注释会把来龙去脉也一起删掉。

## 归档后实测收口（2026-11-13）

**归档**：`openspec archive retire-wanxing-twin-face --yes` → `Totals: + 0, ~ 1, - 0, → 0`，
与 delta 一致（一条 MODIFIED 需求）；三条保留场景名逐字存活，三条新场景并入。
`openspec validate supply-catalog --type spec --strict` **EXIT=0**（只剩三条
"requirement text is very long" 的 INFO）。

**1.2 单测（557 文件 / 15 批）基线重测**：在 `origin/main` 的独立基线工作树上逐条对齐，
红项全部定性如下——**没有一条由本 change 引起**：

| 红项 | 性质 | 判据 |
|---|---|---|
| `test-auth-trust-boundary` internal-bridge 表与 `INTERNAL_BRIDGES` 分叉 | 既定 | 与 wanxing 无关，`server/auth.js` 与其 spec 的事 |
| `test-agent-studio` deep links canonicalize 断言 | 既定 | 未触碰 web/agent-studio |
| `test-design-lint` repo 扫描基线漂移 `InputRequestCard.tsx side-tab-border 3>0` | 既定 | 该文件从未在本 change 的 diff 里 |
| ~~`test-snapshot-build-info`~~ | **已修（本分支）** | 改述那句注释后出片 EXIT=0，本条由红转绿 |
| `test-trading-fleet-consistency` | **本 worktree 的位置产物** | 它按 `<workspace>/paas/docs/...` 取 seed；本树在 `/private/tmp` 下少一层。真树里 seed 存在（10824 字节） |
| `test-runner-modules-load` | **本 change 触发、已修** | 见下 |

**修掉的那条**：`test-runner-modules-load.mjs` 在 `test()` 体内 import 全部模块，
`lib/*.test.js` 注册的套件成了本闸的子测试；删掉 `gateway/wanxing/` 让 import 循环变快，
那些套件来不及跑完就被报 cancelled，父测试变红。基线 130/130 → 本树 127 pass/1 fail/2 cancelled。
改法：imports 移到模块顶层（top-level await），套件归 runner 根，本闸只留"逐个 import 是否抛错"
一条断言；测试数不变（130，一条没少）。红证：注入坏 import → 点名
`agent-serving.js: Cannot find module ... lib/__nope__.js`。提交 `fe3f081d0`。

**1.3 已补到 EXIT=0**（2026-11-13 二次实做）。原先被一条**既有**脱敏违规挡住：
`scripts/seed-mirror-workflows.mjs` 的注释为了说明「为什么把 image-publish.yml 排除在公开快照外」
把内部 registry 的名字写了出来，而脱敏闸是字面匹配。说明理由不需要写名字，改述即可（闸的强度
不变），落在本分支上。修完真跑：

```
scan  ✓ no forbidden patterns across 2273 text files
✓ snapshot ready: dist-opensource/snap-check-…
```
`gateway/wanxing` 不在产物里（`ls -d $OUT/gateway/wanxing` → 不存在），`BUILD-INFO.json` 在位，
`scripts/test-snapshot-build-info.mjs` 由红转绿。**注意**：出片脚手架从 `git archive REF` 导出，
改完必须先提交再跑——我第一次只改工作树，闸报的还是旧文本（同一个坑踩过两次，已写进 change）。

## 终态跑道（2026-11-13 第二轮，560 文件 14 批）

`batch 1 FAILED / 2-3 ok / 4 FAILED / 5-8 ok / 9-10 ok / 11 ok / 12 ok / 13 FAILED / 14 FAILED`

与首轮的差别，说明白了才有意义：

- **batch 11 转绿**：`test-queue-supersede` 单跑三次是 7/0、6/1、7/0 —— 它本来就不稳定，批内并发才红。
- **batch 12 转绿**：`test-snapshot-build-info` 由本分支的注释改述修好（出片 EXIT=0）。
- **batch 14 新增一条**：`test-zhiyu-e2e-chain` 报 `TypeError: fetch failed / ECONNRESET`，
  **单跑 1/1 绿** —— 批内负载下的连接重置，不是红。

剩下四条，全部不是本 change 的账：

| 红 | 归属 | 判据 |
|---|---|---|
| `test-agent-studio` deep links canonicalize | 正常线的既有红 | 未触碰 web/agent-studio |
| `test-auth-trust-boundary` internal-bridge 表分叉 | **`add-input-request-cards` 的账** | `server/auth.js:250` 有 `input-request-bridge@internal`，`openspec/specs/auth/spec.md` 里 0 处——桥进代码、spec 行没跟，闸就是为这个响的 |
| `test-design-lint` repo 扫描 | **`add-input-request-cards` 的账** | `web/src/components/InputRequestCard.tsx` 有 3 处 `border-l-2`，而 `design-lint-baseline.json` 里**根本没有这个文件的条目**——是新债，不是基线过时 |
| `test-trading-fleet-consistency` | 本 worktree 的位置产物 | 它按 `<workspace>/paas/docs/...` 取 seed；真树里该 seed 存在（10824 字节） |

两条 input-request 的红都指向同一个 change：它的产物在另一会话的树里（origin/main 上只有代码、
没有 change 目录），所以归它、不归我。
