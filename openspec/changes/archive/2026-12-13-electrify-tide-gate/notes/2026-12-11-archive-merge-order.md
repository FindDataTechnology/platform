# 2026-12-11 — 5.3 可做半：electrify × wire 合并顺序执行清单

> 范围：只核对 delta 目标与主 specs 现状、写合并顺序清单、跑 `openspec validate --strict` 留证。
> **未执行 archive**（两处根均未动；wire 还有 5 个 env-gated 项，等真机轮）。所有归档演练在 `/tmp` 副本上做。

## 0. 结论（先读这段）

1. **两个 change 各自只能在自己的那个根里合入，当前没有一个根能同时容纳两者**：
   - `wire-tide-gate-verdict-into-settle` 的 `tide-coding-fleet / MODIFIED 完成判据` 只在**工作区根** `/Users/chengsishi/finddata/openspec` 有靶（`:92`）。在代码仓根里归档会 **abort（exit 1）**，见 §3 SIM-A。
   - `electrify-tide-gate` 只存在于代码仓 `openspec/changes/`，只能在该根归档，见 §3 SIM-B。
   - 所以 5.3 的 verify（「两 change 归档后两能力同时存在」）在当前形态下只能**两处根各查一次**才成立——这是拆脑，不是可接受终态，需决策（§5 D1）。
2. **归档顺序：wire 先，electrify 后**。electrify 的 pass-with-note 是对 wire「完成判据」的收窄，先有后者才有可收窄的靶；且 electrify 的 5.3 verify 显式依赖 wire 已归档。
3. **真正挡归档的不是顺序，是 wire 的 5 个 env-gated 任务**：`4.4 / 6.2 / 6.4 / 7.2 / 7.3`（`wire/tasks.md:26,37,39,44,45`）。`openspec archive -y` 对未打勾任务只警告不拦（§3 SIM-A/B/C 均打印 "N incomplete task(s) … Continuing"）——**机械可过 ≠ 政策可过**，tide 的完成只由 gate pass 产生。
4. **合入后有一处文义冲突**：wire 的「完成判据」要求「文件白名单未越界」，electrify 的 pass-with-note 要求 change-bound 越界判 `pass`。两段一旦进同一根的主 specs 就互相矛盾；跨根则矛盾被掩藏而非解决。处理方式见 §5 D2。

## 1. delta 清单（targets、类型、规模）

| change | 目标能力 | delta 类型 | 规模 | delta 文件 |
|---|---|---|---|---|
| `wire-tide-gate-verdict-into-settle` | `tide-verified-completion` | **ADDED** | 6 Requirement / 13 Scenario（98 行） | `wire.../specs/tide-verified-completion/spec.md:7` |
| 同上 | `tide-coding-fleet` | **MODIFIED**「完成判据」 | 替换 1 Requirement，补 3 Scenario（22 行） | `wire.../specs/tide-coding-fleet/spec.md:3,5` |
| `electrify-tide-gate` | `tide-gate-electrification` | **ADDED** | 4 Requirement / 10 Scenario（73 行） | `electrify.../specs/tide-gate-electrification/spec.md:7` |

- wire 的 `tide-verified-completion` 是**全新能力**：两处根的主 specs 都没有它（`ls openspec/specs | grep tide-verified` 为空），归档时 `create`，无冲突。
- electrify 的 `tide-gate-electrification` 同样全新：两处根都没有（`ls | grep tide-gate-electr` 为空），归档时 `create`，无冲突。
- **唯一有靶依赖的是 wire 的那条 MODIFIED**。

## 2. 主 specs 现状（两处根，逐项实测）

两处根并存，且 `tide-coding-fleet` 内容分叉：

| 根 | 路径 | `tide-coding-fleet` | `tide-verified-completion` | `tide-gate-electrification` |
|---|---|---|---|---|
| 代码仓根 | `paas-tide-elec-wt/openspec`（507 specs） | **存在但只有 2 条 Requirement**（`角色技能随包物化` :8、`逐岗工具面` :32），**无「完成判据」**，全文 49 行 | 无 | 无 |
| 工作区根（store `finddata`） | `/Users/chengsishi/finddata/openspec`（842 specs） | **7 条 Requirement，含「完成判据」:92**，全文 99 行；但该条只要求 **CI + acceptance 两项**（弱于 wire 的四项） | 无 | 无 |

补充事实：

- store 注册：`openspec store list` → `finddata  /Users/chengsishi/finddata`（`--store finddata` 即操作工作区根）。
- 代码仓根的 `tide-coding-fleet` 是批量归档 `7e73a2e6e`（2026-12-11 20:53，「MODIFIED→ADDED 修正 9 个新 spec delta」）时由 `tide-v2-task-lease-acp-workers` 的 delta 新建的，只带该 change 自己的两条 Requirement，**不是**工作区根那份的副本。
- 代码仓自己的规格已经承认这个分工：`openspec/specs/tide-role-stages/spec.md:61` 原话「…不与「完成判据」（tide-coding-fleet，**工作区根 openspec**）冲突…」——即 `完成判据` 的权威基座在工作区根。
- wire 的 delta 在工作区根也有同一份（`/Users/chengsishi/finddata/openspec/changes/wire-tide-gate-verdict-into-settle/specs/` 与代码仓逐字节相同），但 **tasks.md 陈旧**：根副本 17/23、缺 `3.2` 勾选、5 条 `BLOCKED(needs-environment)` 注记全无（`grep -c` 实测 0 vs 代码仓 5）、缺 3 份 `verify-*.md`；代码仓副本 18/23（`diff -rq` 实测）。若走「wire 合工作区根」，**必须先同步 tasks.md + notes**，否则归档的是旧台账。

## 3. 实跑证据

### 3.1 `openspec validate --strict`（代码仓根，本轮 5.3 取证）

```bash
$ openspec validate electrify-tide-gate --strict
Change 'electrify-tide-gate' is valid
EXIT=0
```

```bash
$ openspec validate wire-tide-gate-verdict-into-settle --strict
Change 'wire-tide-gate-verdict-into-settle' is valid
ℹ [INFO] tide-coding-fleet/spec.md: Archive would refuse this delta: tide-coding-fleet MODIFIED failed for header "### Requirement: 完成判据" - not found
EXIT=0
```

JSON 形态（同一事实，机读）：

```json
{"items":[{"id":"wire-tide-gate-verdict-into-settle","type":"change","valid":true,
 "issues":[{"level":"INFO","path":"tide-coding-fleet/spec.md",
 "message":"Archive would refuse this delta: tide-coding-fleet MODIFIED failed for header \"### Requirement: 完成判据\" - not found"}]}],
 "summary":{"totals":{"items":1,"passed":1,"failed":0}}}
```

→ **validate 是绿的，但 openspec 自己把归档会失败写在 INFO 里**。`--strict` 不把这条升成 error，所以「5.1 通过」不代表「5.3 可归档」。

### 3.2 同一 change 在 store 根上验证

```bash
$ openspec --store finddata validate wire-tide-gate-verdict-into-settle --strict
Using OpenSpec root: finddata (/Users/chengsishi/finddata)
Change 'wire-tide-gate-verdict-into-settle' is valid      # 无 INFO：靶存在
```

```bash
$ openspec --store finddata validate electrify-tide-gate --strict
Unknown item 'electrify-tide-gate'.                        # 该根无此 change
```

### 3.3 归档演练（`/tmp` 副本，不碰真实根）

副本：`cp -R <root>/openspec /tmp/osim-{repo,root}/openspec`（repo 46M，root 152M，删 `.git`）。

**SIM-A：wire 归代码仓根 → 拒绝**

```bash
$ cd /tmp/osim-repo && openspec archive wire-tide-gate-verdict-into-settle -y
Task status: 18/23 tasks
Warning: 5 incomplete task(s) found. Continuing due to --yes flag.
Specs to update:
  tide-coding-fleet: update
  tide-verified-completion: create
tide-coding-fleet MODIFIED failed for header "### Requirement: 完成判据" - not found
Aborted. No files were changed.
EXIT=1
```

**SIM-B：electrify 归代码仓根 → 成功（但仅因未打勾的 5.3 被 `-y` 放过）**

```bash
$ cd /tmp/osim-repo && openspec archive electrify-tide-gate -y
Task status: 14/15 tasks
Warning: 1 incomplete task(s) found. Continuing due to --yes flag.
Applying changes to openspec/specs/tide-gate-electrification/spec.md:
  + 4 added
Change 'electrify-tide-gate' archived as '2026-12-11-electrify-tide-gate'.
EXIT=0
```

**SIM-C：wire 归工作区根 → 成功**

```bash
$ cd /tmp/osim-root && openspec archive wire-tide-gate-verdict-into-settle -y
Task status: 17/23 tasks            # ← 旧副本，佐证 §2「根副本陈旧」
Specs to update:
  tide-coding-fleet: update
  tide-verified-completion: create
Applying changes to openspec/specs/tide-coding-fleet/spec.md:
  ~ 1 modified
Applying changes to openspec/specs/tide-verified-completion/spec.md:
  + 6 added
EXIT=0
```

合入效果（`diff -u` 原文件 vs 副本）：`完成判据` 由「CI + acceptance 两项」被替换为四项 + 「执行者不得自证完成」+ 新增 3 条 Scenario；`tide-verified-completion` 以 6 条 Requirement 新建、Purpose 非 TBD 占位。

**SIM-D（旁证，第三个 change）：`flotilla-multi-device-session-layer` 的 ADDED 同一根 → 静默改写**

```bash
$ cd /tmp/osim-root && openspec archive flotilla-multi-device-session-layer -y
  tide-coding-fleet: update
  ~ 1 modified                     # 该根已有同名 Requirement「实施岗以外部 coding harness 执行」(:32)
EXIT=0
```

→ **ADDED 命中同名 header 不会报错、也不会重复，而是直接覆盖原 Requirement 正文**（`diff` 可见 harness 从 `claude-code` 被改成 `flotilla`）。这条对合并顺序有两个含义：
- 不能靠「先随便 ADD、反正会合」来绕开靶缺失——会静默改掉别人的规格；
- flotilla 与 wire 的根亲和性相反：wire 只能进工作区根，flotilla 的 ADDED 只在代码仓根是干净追加（代码仓无该 header）。**每个 change 恰好适配一个根，这不是巧合，是两处根已分叉的证明。**

### 3.4 受影响单文件测试（tasks.md 有改动，跑归档卫生闸）

```bash
$ node --test scripts/test-openspec-archive-hygiene.mjs
✔ a change with every task ticked is archived, not merely listed as complete
✔ the check itself fails on a synthetic offender
✔ today() reads the LOCAL calendar date …
✔ deferrals carry a reason and an unexpired date; stale ones are reported
ℹ tests 4  ℹ pass 4  ℹ fail 0
```

本 change 仍留 1 条未打勾（5.3），故「全勾未归档」闸不触发——这是有意的：5.3 未完成。

## 4. 合并顺序执行清单

前置（现在都不满足，故本轮不执行）：

- [ ] P1 wire 的 5 个 env-gated 任务全部转绿并打勾：`4.4`（真机 >LEASE_MS 回合）、`6.2`（`fd-infra-deploy` 登记探针）、`6.4`（集群 CronJob）、`7.2`（CI 全量 + 真机派发一轮）、`7.3`（真身份 ego 四态）。
- [ ] P2 决策 §5 D1（根的选择）与 D2（白名单文义冲突写法）。
- [ ] P3 若定案「wire 进工作区根」：同步 `tasks.md` + 3 份 `notes/verify-*.md` + `consumer-inventory.md` 到根副本（当前根副本 17/23，缺 3.2 证据、5 条 BLOCKED 注记）。
- [ ] P4 重跑 `openspec validate --strict`（代码仓根 ≤ 2 项；工作区根 `--store finddata`）。

**第 1 步 — wire 先归档（ADDED + 1 条 MODIFIED）**

```bash
# 定案 A（工作区根）
openspec --store finddata validate wire-tide-gate-verdict-into-settle --strict   # 必须无 INFO
openspec --store finddata archive wire-tide-gate-verdict-into-settle -y
# 定案 B（代码仓根，需先把 MODIFIED 修正为 ADDED，见 D1）
openspec validate wire-tide-gate-verdict-into-settle --strict                   # 必须无 INFO
openspec archive wire-tide-gate-verdict-into-settle -y
```

期望产物：`tide-verified-completion/spec.md` 新建（6 Requirement）；`tide-coding-fleet/spec.md` 的「完成判据」被四项版替换（1 处 `~`）。

**第 2 步 — electrify 后归档（纯 ADDED）**

```bash
openspec validate electrify-tide-gate --strict          # exit 0
openspec archive electrify-tide-gate -y
```

期望产物：`tide-gate-electrification/spec.md` 新建（4 Requirement / 10 Scenario）。

**第 3 步 — 落地验证（5.3 的 verify 本体）**

```bash
# 代码仓根（electrify 必在此）
openspec show tide-gate-electrification --type spec | grep -c '^### Requirement:'    # 期望 4
# wire 所在根（定案 A 用 --store finddata，定案 B 用本仓）
openspec --store finddata show tide-verified-completion --type spec | grep -c '^### Requirement:'   # 期望 6
openspec --store finddata show tide-coding-fleet --type spec | grep -n '^### Requirement: 完成判据'
# 两 change 必须已离开 changes/
openspec --store finddata list | grep -c wire-tide-gate-verdict-into-settle           # 期望 0
openspec list | grep -c electrify-tide-gate                                          # 期望 0
# 全局 strict 不许因本次归档新增红
openspec validate --all --strict --report findings
```

**第 4 步 — 收尾**

- [ ] 勾掉本 change `tasks.md:31` 的 5.3（verify 以第 3 步输出为准）。
- [ ] 按 AGENTS.md 台账纪律更新 `docs/registry-maintenance.md`（§9 发布记录/归档记录）。
- [ ] 若第 1 步选了定案 A：处置代码仓里的 wire 残留副本（归档后仍在 `changes/`）并在 `archive-pending.json` 之外留一条说明——否则 `openspec list` 永远显示它在飞。

## 5. 需拍板的决策点（不自行拍板）

**D1 根的选择**

- **方案 A（推荐，今天就能跑）**：wire → 工作区根（`--store finddata`），electrify → 代码仓根。
  - 依据：`tide-role-stages:61` 已把「完成判据」的权威基座指向工作区根；工作区根 README 自述是「跨仓能力规格真源」，而 `tide-coding-fleet`（六岗编制）正是跨仓契约；代码仓根则承载代码本地的 27 条 `tide-*`。
  - 代价：两能力落在两处根（5.3 的 verify 要分根查）；wire 根副本陈旧需先同步（P3）；D2 的冲突被跨根掩藏。
- **方案 B（单一根，但要改 wire）**：两 change 都进代码仓根。前提是把 wire 的 `tide-coding-fleet` delta 由 `MODIFIED` 改为 `ADDED`（先例：`7e73a2e6e` 批量归档对 9 个新 spec delta 就是这么做「MODIFIED→ADDED 修正」的）。
  - 代价：**要改另一个已评审 change 的 delta**，超出本 change 与实施岗权限；且 ADDED 在仓库根是干净追加，但语义上等于「仓库根此前没有完成判据」这一事实被固化。
  - 收益：主 specs 单根自洽，5.3 verify 一条命令可证，后续仓库内 change 引用 `tide-verified-completion` 不用再修 delta。

**D2 「白名单未越界」与 pass-with-note 的写法**（两案都必须解决，只是落点不同）

- wire 的完成判据说「文件白名单未越界」是四项之一；electrify 说 change-bound 越界判 `pass` 并记录。二者同根即矛盾。
- 三种写法，择一：
  1. 归档前改 wire 的完成判据正文，把第三项写成「文件白名单未越界；change-bound 任务的越界按 `tide-gate-electrification` 的 pass-with-note 记录」——一次写清，但改 wire 文本；
  2. 归档后补一个 MODIFIED change（如 `align-tide-completion-whitelist-clause`）改写该条——不动在飞 change，但主 specs 会短暂自相矛盾；
  3. 接受 electrify proposal:34 / design:65 的口头优先声明（「两 change 按序归档时以本 change 的 pass-with-note 为准」），并在两处 change 的 notes 里留同一句话——最省事，但机器不可读。

**D3 flotilla 的连带影响**（不阻塞本 change，但定 D1 时必须一起看）

`flotilla-multi-device-session-layer` 对 `tide-coding-fleet` 是 ADDED「实施岗以外部 coding harness 执行」：在代码仓根是干净新增，在工作区根会静默覆盖同一 header（SIM-D 实证）。**若 D1 选 A，flotilla 必须继续留在代码仓根**，两套根的分工要写进台账；若 D1 选 B，flotilla 天然正确、wire 需修正。

## 6. 本轮边界（明确未做）

- 未在任一真实根执行 `archive`；`openspec archive` 的两次成功/一次 abort 全在 `/tmp/osim-*` 副本，副本可随时删除。
- 未修改任何主 specs、未改 wire 的任何文件（不在本 change 白名单）。
- 未 commit（本轮规则：tide 由 gate 结算，实施岗不提交）。

## 7. 复现命令（照抄可跑）

```bash
cd /Users/chengsishi/finddata/paas-tide-elec-wt

# 现状：delta 目标与两处根基座
grep -rn '^### Requirement:' openspec/specs/tide-coding-fleet/spec.md                 # 2 条，无完成判据
grep -n '^### Requirement: 完成判据' /Users/chengsishi/finddata/openspec/specs/tide-coding-fleet/spec.md   # :92
openspec store list                                                                   # finddata -> /Users/chengsishi/finddata
openspec validate electrify-tide-gate --strict                                        # valid, exit 0
openspec validate wire-tide-gate-verdict-into-settle --strict --json                  # INFO: archive would refuse
openspec --store finddata validate wire-tide-gate-verdict-into-settle --strict        # valid，无 INFO

# 归档演练（副本，不动真实根）
rm -rf /tmp/osim-repo /tmp/osim-root && mkdir -p /tmp/osim-repo /tmp/osim-root
cp -R openspec /tmp/osim-repo/openspec
cp -R /Users/chengsishi/finddata/openspec /tmp/osim-root/openspec && rm -rf /tmp/osim-root/openspec/.git
(cd /tmp/osim-repo && openspec archive wire-tide-gate-verdict-into-settle -y); echo "sim-a exit=$?"        # 1 / abort
(cd /tmp/osim-repo && openspec archive electrify-tide-gate -y); echo "sim-b exit=$?"                     # 0
(cd /tmp/osim-root && openspec archive wire-tide-gate-verdict-into-settle -y); echo "sim-c exit=$?"      # 0
(cd /tmp/osim-root && openspec archive flotilla-multi-device-session-layer -y); echo "sim-d exit=$?"     # 0（同名 ADDED 静默改写）
rm -rf /tmp/osim-repo /tmp/osim-root
```
