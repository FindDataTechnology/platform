# 实施事实与证据（2026-12-11，第 3 次派发）

本文件记录 `equip-tide-implementer-knowledge` 实做时的**命令与真实输出**，供 review 逐条对读。
两端改动：①本 worktree（`paas-tide-implknow-wt`，分支 `tide/impl-knowledge`）；
②`~/finddata/fleet-packs-implknow-wt`（分支 `tide/impl-knowledge`，base `05925fd`）。
**没有**动主仓 `~/finddata/fleet-packs`。

---

## 1. 三件技能正文（tasks 1.x）

落点是 pack manifest 的 `skills[].content`（agent 逐字读到的就是这段），不是磁盘副本。

| 件 | 行数 | 预算 | 五类/三条齐 | 指针（gate 可核 / 另核） |
|---|---|---|---|---|
| `tide-repo-discipline` | 61 | ≤70 | ①–⑤ 各「违规现象 / 正确做法 / 判据」 | 7 处全部可解析 |
| `tide-constraint-reflex` | 60 | ≤60 | ①–⑤ 各「什么时候会踩 / 看到什么信号 / 停手做什么」 | pack 内 1 处可解析；5 条 `finddata/constraints/*.md` 另核（见 §3） |
| `tide-components-contract` | 59 | ≤70 | 读索引 / schema / 不 fork / dataEndpoint / CSS 变量 | 3 处全部可解析 |

合计 180 行（design 风险表预算 ≤200）。

**指针形态**：全部「文件 + 章节标题」或 `文件::符号`；无一处行号（脚本对 `file::symbol` 做子串核验，
标题改名即红——这就是 §3 红/绿对照里被改坏的那一处）。

**与 spec 名下指针的两处**偏离（1.1 因此不勾，见 §5）：

- tasks 1.1 ② 写「指针 `AGENTS.md`「Gotchas」」。实况：`~/finddata/AGENTS.md` 的「Gotchas（花了真实时间才学到的）」
  一节**没有** Dockerfile COPY 条目；paas 仓 `AGENTS.md` 无 Gotchas 节。真正的判据在仓内
  `scripts/check-facet-image-modules.mjs`（从 `facet/index.js` 求 import 闭包比对 Dockerfile 那行逐文件
  COPY，缺一个即红并点名）。技能改指这个 + Dockerfile 白名单行原文。
- tasks 1.1 ④ 写「指针 `memory: revert-leaves-half-broken-files` 对应的 AGENTS.md 章节」。实况：本会话
  **fd-memory MCP 未接入**（无 `memory_query`/`memory_read_page` 工具），核不了那页；仓内也没有任何
  `--theirs` / `-X theirs` 的成文规则（grep `AGENTS.md`/`constraints/`/`docs/runbooks/` 零命中）。
  技能里保留该 memory 指针（标明「fd-memory 页，不是仓内文件」）并补一条仓内可核的近邻权威
  `AGENTS.md::验证真实性`（「动作前先证前提」）。

## 2. pack 挂载与 persona（tasks 3.1 / 3.2）

`python3 ~/finddata/fleet-packs/tooling/validate_manifest.py --paas <本 worktree> <manifest>`：

```
validator: real validator (/Users/chengsishi/finddata/paas-tide-implknow-wt/lib/pack-manifest.js)
✓ manifest.json (skills 11 / mcp 1 / agents 6)          rc=0
```

`template.json` 用同一 validator 是 `✗ — 12 error(s)`，但**改动前后错误集逐字节相同**
（`diff` 空）：12 条全是「agent 声明 `fd-memory` 而 template 本身不声明 mcpServers」的既有形态
（template 不承载 mcpServers 段），不是本 change 引入。

- `skills[]` 8 → 11（`tide-repo-discipline` / `tide-constraint-reflex` / `tide-components-contract`），
  与既有 8 条**零重叠**（脚本前置断言 `set(declared) & set(new) == ∅` 才允许写入，重跑第二次会拒）。
- `tide-implementer.resources.skills`：
  `[tide-openspec-workflow, tide-platform-map]` → `+ tide-repo-discipline, tide-constraint-reflex, tide-components-contract`（共 5 件）。
- 其余五岗 `resources.skills` 逐字段未动（脚本只索引 `id == tide-implementer` 的 agent）。
- persona 新增 `【开工前置】`（点名三件 + 「索引不是规则书」），`【阻塞处理】`补
  「五类 ↔ 五条约束触发信号同序一一绑定」——两处各 5 条，同序同语义，改一处必须同改另一处。

## 3. 指针有效性闸（tasks 2.1 / 2.2 / 3.3）

**复用不重写**：`scripts/check-skill-pointer-validity.mjs`（`equip-proposer-product-blueprint` 已落）。
本次只做三件**扩展**，都在这一个文件里（不新建第二套）：

1. **默认作用域 = 整个 pack**（原来是 `--skill` 单件）。方向与 `unit-shard.mjs` 同款：
   新技能一进 `skills[]` 就被闸住，不需要有人记得去加。`--skill <name>` 仍保留单件模式。
2. **pack 相对指针的第二个根**：短语料里 `blueprints/schema.md` 指向的是 pack 自己那只仓，
   不是 paas。`rootsFor()` 在 `path.resolve(packDir,'..','..')` 带 `.git`（目录或 worktree 文件）时
   把它加成第二根。
3. **孤儿技能 warn**（3.3）：`skills[]` 声明但没有任何岗位 `resources.skills` 引用 → 打一行
   `!` 警告，**不翻转退出码**（design Open Question 的「warn 起步档」）；`--strict-orphans` 留给
   以后升硬闸。

顺带定了一条判据边界（写进文件头注释）：**只引文件名**（`tasks.md`、`schema.md`、`catalog.json`）
是「文件类型」不是路径——无目录无从指错文件，所以解析不到时记 `skipped` 不判红；**但只要带
`::章节` 断言就一律核验**，目录相对路径（`missing/y.js`）一律核验。这条让两件既有技能里
4 处「散文式文件名」不再假红，同时没有放过任何真指针。

### 红/绿对照（真实输出）

```
# 绿：真 pack（19 处 / 11 件技能）
$ node scripts/check-skill-pointer-validity.mjs --pack ~/finddata/fleet-packs-implknow-wt/tide/tide-coding-roles
✔ 指针全部可解析（19 处 / 11 件技能）                        rc=0
```

```
# 红：在 pack 自己的仓里改坏一处标题（把 tide-repo-discipline 的 AGENTS.md::本仓工作方式 改成 NO_SUCH_SECTION_XYZ）
✘ tide-repo-discipline（7 处，1 失效）
    ✘ AGENTS.md::NO_SUCH_SECTION_XYZ — 符号/章节不存在（AGENTS.md 里没有「NO_SUCH_SECTION_XYZ」）
✘ 1 件技能有失效指针，共 1 处                                  rc=1
```

```
# 3.3 夹具：加一件没人引用的技能
! 孤儿技能「tide-orphan-fixture」：skills[] 声明了，但没有任何岗位的 resources.skills 引用它（警告，不判红）
✔ 指针全部可解析（20 处 / 12 件技能，1 件孤儿（警告））        rc=0
$ ... --strict-orphans
✘ 1 件孤儿技能（--strict-orphans：skills[] 声明了但无岗位引用）  rc=1
```

`--self-test` 从 5 例扩到 **15 例**，全绿：

```
$ node scripts/check-skill-pointer-validity.mjs --self-test
... 15 行 ✓ ...
self-test: 15/15 OK                                            rc=0
```

新增的 10 例覆盖：整 pack 扫描与指针计数、散文技能 n/a 不判红、孤儿 warn、pack 模式点名坏件、
整 pack 零指针不算空过、声明但无正文判红、纯文件名跳过、带章节的文件名仍核验、
pack 相对指针解析到 pack 仓根、`rootsFor` 仅在 `.git` 存在时加第二根。

### 2.2 覆盖报告（既有技能）

| 技能 | 结果 |
|---|---|
| `tide-openspec-workflow` | n/a（1 处只引文件名 `tasks.md`） |
| `ponytail-review` / `ocr-code-review-delegate` / `tide-recon-web` / `tide-recon-github` | n/a（无指针） |
| `tide-blueprint-map` | ✓ 2 处（`blueprints/<vertical>/blueprint.json` 例、`blueprints/schema.md`，均解析到 pack 仓根） |
| `tide-platform-map` | n/a（1 处只引文件名 `catalog.json`） |
| `tide-product-blueprint` | ✓ 6 处 |

**第一版 pack 全扫是 rc=1**（3 件既有技能 6 处红），逐条看下去全是假红：4 处是不带目录的文件名、
2 处是 pack 仓相对路径。修的是闸的判据边界（§3 上两段），不是把技能改成迎合闸——所以现在
既有技能的正文一个字没动。

`finddata/constraints/*.md` 的五条指针被闸按设计跳过（`OUTSIDE_PREFIXES` 含 `finddata/`，
跨仓不猜）。另跑一次存在性核对，5/5 命中：

```
OK finddata/constraints/criterion-must-fire-on-real-data.md          ← # Constraint: criterion-must-fire-on-real-data
OK finddata/constraints/verification-chain-must-reach-the-judge.md   ← # Constraint: ...
OK finddata/constraints/closed-loop-must-have-probe-and-reader.md    ← # Constraint: ...
OK finddata/constraints/crawl-through-platform-not-hand-rolled-jobs.md ← # Constraint: ...
OK finddata/constraints/subproject-task.md                           ← # Constraint: subproject-task
```

## 4. 坑位（下次别再踩）

### 4.1 `validate_manifest.py` 的镜像规则**落后于**真校验器（skills 上限 10 vs 200）

只给 `--paas` 不给可用的 node 时，harness 退回**镜像规则**，而镜像里的
`skills[].length ≤ 10` 是停更的旧市场默认。真规则在 `lib/pack-manifest.js:88` `maxSkills: 200`
（`scripts/test-pack-validate.mjs:525` 断言「default ceiling (raised from the v1 marketplace default 10)」）。
11 件技能因此在镜像下报 `skills must be an array of at most 10 entries`，在真校验器下 **✓**。

**判法**：先看 validator 第一行是不是 `validator: real validator (...)`；出现
`! real validator unavailable (...)` 就说明这一轮的判词来自镜像，额度类红先别信。

### 4.2 真校验器要 Node ≥ 22（本机 /usr/bin 是 20，`ERR_UNKNOWN_FILE_EXTENSION .ts`）

`lib/pack-manifest.js:75` 静态 import `../packages/core/src/lib/surfaces.ts`。Node 20 直接
`ERR_UNKNOWN_FILE_EXTENSION`，validator 于是退回镜像（见 4.1）。CI 用 node 25（`ci.yml` node-version），
本机用 `/opt/homebrew/bin/node`（v26.13.0）即可：

```
PATH=/opt/homebrew/bin:$PATH python3 ~/finddata/fleet-packs/tooling/validate_manifest.py \
  --paas /Users/chengsishi/finddata/paas-tide-implknow-wt <manifest>
```

### 4.3 闸在 CI 里跑不了：没有 pack 检出

`DEFAULT_PACK` = `<repo>/../fleet-packs/tide/tide-coding-roles`；GitHub runner 上没有这个目录：

```
$ node scripts/check-skill-pointer-validity.mjs --pack /tmp/no-such-pack
✘ 找不到 pack manifest：/tmp/no-such-pack/manifest.json          rc=2
```

所以 2.3「进 CI」不是加一行 `run:` 就完事：要么给 job 加一次 pack 仓检出（跨仓凭据），
要么在缺 pack 时**显式跳过并打一行原因**（不能静默绿）。

## 5. 未完成（BLOCKED，附解除条件）

| task | 状态 | 事实 | 解除条件 |
|---|---|---|---|
| 1.1 | 未勾 | 正文已写（61 行，五类齐、每类三栏、指针无行号）；但 spec 点名两处指针在本机立不住：②「`AGENTS.md`「Gotchas」」没有 Dockerfile COPY 条目（真判据是 `scripts/check-facet-image-modules.mjs`），④要核 fd-memory 页而本会话 MCP 未接入 | 一台装了 fd-memory MCP 的机器核 `revert-leaves-half-broken-files` 页；并把 ② 的权威落成文（要么在 `AGENTS.md` 补 Dockerfile COPY 一节，要么把 spec 的指针改成 `scripts/check-facet-image-modules.mjs`，后者本 implementation 已按此写） |
| 2.3 | 未勾 | 见 §4.3：CI 无 pack 检出，rc=2；且 `.github/workflows/ci.yml` 不在本簇文件白名单 | 把 `.github/workflows/ci.yml`（gates job）纳入白名单，或允许新增 `scripts/test-skill-pointer-validity.mjs`（进 `scripts` 车道即自动随 unit 分片跑）；两种都要先定「无 pack 检出时判什么」 |
| 4.1 | 未勾 | 需要真跑一轮实施岗任务（真 harness + 真 change），本机无调度面 | 由主理人开一轮真实施，notes 里留「技能规则 → 实际行为」一条 |
| 4.2 | 未勾 | `openspec` CLI 本检出未安装（`node_modules/.bin/openspec` 不存在、`package.json` 无该依赖、`npx --no-install` 无），无法跑 `openspec validate --strict`；归档更必须在主理人合并之后 | 装 openspec CLI 的机器跑 `openspec validate equip-tide-implementer-knowledge --strict`（退出码 0），合并后由归档环节跑 archive |

结构自检（替代不了 CLI，只证明四件套形态齐）：

```
OK proposal.md / OK design.md / OK tasks.md / OK .openspec.yaml
specs/tide-implementer-knowledge/spec.md: 6 requirements / 10 scenarios / WHEN-THEN=(10, 10) /
  requirements without a scenario=none        → structural check: PASS
```
