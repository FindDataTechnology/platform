# meta record：commitment-chain iteration 1（2026-12-21）

- meta Change：`change:meta-commitment-chain-iteration-1`（state=decided）
- meta Spec：`spec:meta-paradigm`（`docs/meta/specs/meta-paradigm.md`）
- 机检链：`docs/meta/records/2026-12-21-commitment-chain-iteration-1.json`（`lintChain` ok=true）
- 覆盖的 Tide changes：
  - `tide-commitment-chain-v0` —— 声明 v0：五类一等公民、关系断言 A1–A12、只读影子 CLI
  - `tide-commitment-chain-gate` —— 竖切片：落盘形态、`--change` 读面、A7 硬闸、两条真实 dogfood 链

## 1. 猜想（Hypothesis）

把「验证条件 / 证据 / 裁决」升为一等公民，并用可机检的关系断言锁住它们，能让「缺证据可合」从口头问题变成机器可拒的事件；先冻结词表（声明 v0），再用一条真实 change 竖切，比直接改流程更能长出新范式。

可证伪判据（三条，任一不成立即猜想被证伪）：

1. 任一真实 change 能被一条命令答出五段链与缺环；
2. 声明了链的 change 缺环 / 违规时，合并准入必须给出「不可合」；
3. 存量未声明链的 change 判据零回归。

## 2. 规范约束（Constraint）

- `tide-commitment-chain-v0`：8 条 Requirement（五类公民 ID 与生命周期、A1–A12、链文档形状、版本与维护策略）；`lib/commitment-chain.js`（纯函数）+ `scripts/tide-commitment-chain.mjs`（只读 CLI，`--file`）。
- `tide-commitment-chain-gate`：3 条 ADDED Requirement——落盘位置 `openspec/changes/<id>/commitment.json` 与目录补全、`--change` 读面、A7 硬闸 opt-in（`missing` 追加段名 `commitment-chain`，挡住 F11 ci-only 降级）。
- 规模：新增 7 个文件共 1701 行（kernel 376、store 110、CLI 156、测试 1059）；三处既有文件接线（`server/tide-task-plan.js`、`scripts/tide.mjs`、`scripts/tide-inspect.mjs`）。落地：干净分支 `tide/commitment-chain`（worktree `~/finddata/paas-tide-cc-wt`）提交 `b5423d418c`；链的 `change.head` 指向 `b5423d418c`、`ancestors` 保留 `7e1cfba570`（A6 可追溯）；原 main worktree 的未提交副本保留未动。

## 3. 判定（Verification）

| 判据 | 命令 | 结果 |
|---|---|---|
| v0 纯函数机检 | `node --test lib/commitment-chain.test.mjs` | 14 pass / 0 fail |
| v0 CLI 只读 | `node --test scripts/test-tide-commitment-chain.mjs` | 7 pass / 0 fail |
| store + `--change` 读面 | `node --test test/tide-commitment-chain-store.test.mjs` | 3 pass / 0 fail |
| A7 硬闸 + admit 回归 | `node --test test/tide-commitment-chain-gate.test.mjs && node --test test/tide-admit.test.mjs` | 3 + 18 pass / 0 fail |
| 真实链读面 | `node scripts/tide-commitment-chain.mjs --change <id>`（v0 / gate） | 两条均 ok=true（各 3 VC / 3 Evidence / 1 Decision） |
| 规范 strict | `openspec validate <id> --strict`（v0 / gate） | 均 valid |

三条可证伪判据全部通过：判据 1 → 两条 `ok=true` 的真链；判据 2 → 坏链夹具 admit exit 1 且 `missing` 含 `commitment-chain`；判据 3 → `test/tide-admit.test.mjs` 原 18 用例全绿、未声明 change 判据不变。meta 层 4 条 VC 的实跑 Evidence 见同名 `.json`。

## 4. 反例（Counterexamples，本轮真实摩擦）

| # | 反例 | 在哪暴露 | 规范迭代 |
|---|---|---|---|
| 1 | 首条 Requirement 501 字符 > OpenSpec strict 500 上限 | `openspec validate --strict` 拒 | 压到 485 字符；规范文本自身也受工具约束 |
| 2 | `tide admit --json` 键集被 `test/tide-admit.test.mjs` 逐字锁为 8 键 | 想新增顶层键会破既有契约 | 不扩键：复用 `missing[]` 段名 `commitment-chain` |
| 3 | `mergeGateFor` 的 F11 ci-only 降级会把 `missing.length` 清零 | 硬闸插在降级之后会被洗白 | 硬闸放在 F11 之前；`onlyCiGateGaps` 只认 `:gate` 后缀，`commitment-chain` 自然挡住降级 |
| 4 | `tide-inspect` 的 stale-merge 判定复算「现在可合」 | 不同尺子会把被缺链挡住的 merge 卡误判为 stale | 两处都传 `loadCommitmentGate`，同一把尺子 |
| 5 | 工作树 dirty：HEAD `7e1cfba570` + 未提交新文件 | 证据 `commit=HEAD` 与文件内容不完全一致 | Evidence 里加 `note: worktree dirty` 明示，不假装干净 commit |
| 6 | 存量 change 没有 `commitment.json`（A12 禁止补造） | 全量强制会冻结合并流 | opt-in：未声明 → `loadCommitmentGate` 返回 `null` → 存量判据原样 |
| 7 | 链只有一次性脚本生成，没有正式写面 | 先造写者会过度设计 | 写面留 Open Question（归后续 change） |
| 8 | 工作树另有大量未提交 WIP，且 `scripts/tide-inspect.mjs` 的 WIP 与本次接线同文件 | 直接 `git add`/commit 会把 WIP 混入 | 保持未提交；落地需要一个干净载体（待定） |

## 5. 规范迭代（Spec revision）

- v0（词表 + 影子 lint）→ gate（落盘 + `--change` 读面 + A7 硬闸 + 两条真实链）。三条新 Requirement 写回 `openspec/changes/tide-commitment-chain-gate/specs/commitment-chain/spec.md`。
- 本轮结论：猜想未被证伪；但样本只有 2 条真实 change，不足以宣称范式成立。下一步：
  1. 路线第 4 步「指标」：定 5 个固定指标做前后对比；
  2. 路线第 5 步「跨领域」：把「五类一等公民 + 关系断言 + 判定 kernel」复制到一个非 Tide 领域（domain pack）验可移植性。

## 6. 指标基线（路线第 4 步）

只读脚本 `scripts/tide-commitment-metrics.mjs`（schema `tide-commitment-metrics/v0`，5 个固定指标）在仓库 `tide/commitment-chain` @ `5c33b85c94` + main worktree 同内容上的首测基线（2026-12-21 17:47 +08:00，台账 `~/.facet/tide.db` 只读扫 19.6s）：

| 指标 | 定义 | 基线 |
|---|---|---|
| M1 declared_coverage | 有 `commitment.json` 的活跃 change / `openspec/changes` 下非 archive 目录 | 2.0%（2/100） |
| M2 chain_completeness | lint ok 的声明链 / 声明链 | 100%（2/2，failed=[]） |
| M3 evidence_reproducibility | 带非空 run_id + reproduce 的 Evidence / 声明链全部 Evidence | 100%（6/6） |
| M4 decision_coverage | 有效 approve 的 pass Evidence 覆盖的必需 VC / 必需 VC | 100%（6/6） |
| M5 hard_gate_blocks | 台账 `task_events` 中 kind=`task.merge_admission` 且 detail 含 `commitment-chain` 的行数 | 0（60668 条 merge_admission 里 0 条被 A7 硬闸拦） |

覆盖率分母 0 时读数为 `null`（n/a）；`--no-ledger` 时 M5 为 `null`。基线解读：质量类指标（M2–M4）当前满分只因样本只有 2 条真实链，不构成范式成立的证据；M1 说明存量 100 个活跃 change 里 98 个未声明（opt-in 设计使然）；M5=0 说明硬闸上线以来尚未实际拦截过合并。

## 7. 跨领域 domain pack（路线第 5 步：投研备忘）

- 位置：`domains/research-note/`（不是 Tide change、不进 `openspec/changes`）：`README.md`（领域语言映射）、`data/returns-sample.csv`（示例数据，非真实行情）、`verify.mjs`（证伪执行器）、`notes/2026-12-21-momentum/commitment.json`（五段链）、`test/tide-domain-pack.test.mjs`（4 用例）。
- 领域语言映射：Spec→研究命题 `spec:research-momentum-positive`；Change→研究备忘 `change:research-2026-12-21-momentum`（`landed`=已发布）；VerifyCondition→证伪条件 `vc:research-2026-12-21/momentum-mean`（`kind=command`）；Evidence→观察（`commit`=数据快照指纹 `snapshot:sha256:295e0f58bd70`，`run_id`=执行器 stdout 指纹 `obs:sha256:ed380815d0c2`）；Decision→裁决（`role:research-reviewer`，approve=发布）。
- 可移植性实测：内核 `lib/commitment-chain.js` 与 CLI **一行未改**，`node scripts/tide-commitment-chain.mjs --file domains/research-note/notes/2026-12-21-momentum/commitment.json` → `ok: true`（exit 0）；`node domains/research-note/verify.mjs` → `{"n":12,"mean_return":0.012833,"win_rate":0.6667}`、exit 0，stdout 指纹与 `evidence.run_id` 一致；`node --test test/tide-domain-pack.test.mjs` 4/4 通过。
- 反例转红：负收益样本 → 执行器 exit 1；把观察改为 `fail` 后仍 approve → 内核报 A5；改证据内容不改 id → 内核报 A4。
- 局限：单条示例链只证机制可移植，不是投资结论；样本量下限/多重比较等投研领域专有约束未写进领域规范，留给后续。
