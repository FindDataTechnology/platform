# tide 运行优化提案集（b7 2026-12-12 夜）

来源：今晚 14:00–23:00 的值守观测与台账实测数据。每条含：现象（带数据）、机制根因、建议修法、验收判据。
分类：A=已由 b5 当日修复（不再提案，列此仅供归档）；B=提议新 change。

## A. 今日已修（归档，不提案）

| # | 形态 | 修法 commit |
|---|---|---|
| A1 | 环境失败（ACP exit/initialize/provider/Internal error）烧卡 | F36 + 结构判据 622aa118a |
| A2 | 判官卡被反复重审空转（74 会话/h） | 3f24850a3 路由 rework |
| A3 | rework 误 trigger merge 占位卡 force-redo 已 done 卡 | 671fdaa8c + 4bc25d3e2 |
| A4 | 新 change 无台账行 drive 永不点火 | --first-dispatch 81f322724 |
| A5 | merge 卡 ci 判据死等 6h 快照 | tide-merge-gate-ci-pending merge done |
| A6 | ci-only 卡派 worker 空转（21 例/2h） | 597f4d2f0 task.ci_only_deferred |
| A7 | live 打满时 steward/rework 拿不到槽（merge 等 511min 根因） | 29d44e1ca TIDE_RESERVED_SLOTS |
| A8 | 绝对路径泄漏族（5 实证） | 棘轮闸 3f290ed6b |
| A9 | 手写 watchdog 壳旁路（steward-queue/lane-batch3） | 已删除 |
| A10 | claude 溢出车道撞 doubao 20min 死线 | cf8ea6a27 按 harness 区分 |
| A11 | timeout 前的实质交付被重派覆盖 | collector 保住（5df0dac5e 等） |

## B. 新提案（按收益排序）

### B1. judge 段合批：review+verify 一回合（或 docs-only fast path）
- 现象：当前排队 38 implement / 34 review / 19 verify。每张判官卡是独立全回合（20-40min 档），56 张判官卡 ≈ 2 天池产能。且多数小 change 的 review 与 verify 读的是同一份 diff。
- 根因：tasks.yaml 模板一律三卡（implement/review/verify），没有按 change 体量区分。
- 修法：①tasks.yaml 支持 `review_verify: combined` 字段 → 一张 judg 卡，prompt 要求先按 reviewer 面写判词再按 verifier 面跑 gate，两个产物都落（wave_reviews 行 + task.gate byRole=verifier）；②docs-only change（白名单 ⊆ openspec/**/*.md + product-blueprints/*.yaml）自动 combined。
- 验收：组合卡在真 change 上跑通（两种产物齐）；同一 change 的判官回合数从 2 降 1；判官池排队深度一周内 <20。

### B2. 快照 CI 失败自动 rerun（flake 成本砍半）
- 现象：今天 6 刀快照里 4 刀有过红，其中至少 3 刀事后定性为 flake（task-lifecycle 无前提陈旧、paper-trading 饿死、archive-rsa tmp 路径）。每刀红推迟 merge 潮 20min–6h。
- 修法：public CI workflow 加 on-failure rerun-failed-jobs（1 次，仅失败 job）；或 make-public-snapshot 后接一个小守卫：run 红时先自动 `gh run rerun --failed`，仍红才判真红。
- 验收：flake 类红不再产生「真红」判词；真红判定不变。

### B3. dispatch 的结构化 env 判据扩展到「卡级」而非「回合级」
- 现象：F36 结构判据（回合零产物 → env 类）是回合级；但 19:45 那波 74 会话/h 的判官空转是「回合有产物（写了 review.md）但产物无信息量（重复判词）」。有产物 ≠ 有推进。
- 修法：判官卡增加「同一 change 同一 verdict 连续 N 次（N=2）→ 不再派判官，强制走 rework 或 escalate 事件」。即用 verdict 幂等性当空转判据。
- 验收：同一 change 同 verdict 的判官回合数 ≤2；超出的以 task.escalated 落账。

### B4. 蓝图产线的「领域覆盖」纳入 drive 常规轮
- 现象：11 个领域缺蓝图，当前靠载体 change 一批四卡（1.1-1.4）一次性推。carrier 卡做完后没有机制自动立下一批（serious-social 之后还有 7 个）。
- 修法：proposer 的 drive 轮增加「蓝图缺口扫描」：domains.json 有而 product-blueprints/ 无的领域 → 自动立一张下一批的提案卡（或者直接生成 add-domain-blueprints-<line> 的下一批 change skeleton）。
- 验收：载体四卡 anywhere 完成后 1 小时内自动出现下一批提案。

### B5. collector 提交前必须过仓库门（lint/locales）
- 现象：2.1 的 collector 保住 586 行产物但没跑 biome/locales，两处 FIXABLE lint 直接红了一刀快照（49b52e785）。
- 修法：collector 的提交路径在 commit 前跑 `biome check --write`（仅改自己 stash 的文件）+ locales 校验（若 facet/web 有变化）。
- 验收：collector 提交的 diff 上 biome/locales 必零红（可在 collector 内 assert）。

### B6. worktree 生命周期管理
- 现象：`git worktree list` 今晚峰值 60+ 个 worktree（paas-tide-* 前缀），磁盘和 inode 压力大；部分已合并分支的 worktree 长期滞留。8GB 机的内存页缓存被它们挤占。
- 修法：drive 收编（merge done / change 归档）后自动 `git worktree remove`（判据：分支已合入 main 且无未提交文件）；每周一次 worktree 清点报告。
- 验收：worktree 数量与在途 change 数强相关（如 ≤ 2× 在途 change）。

### B7. tier 化的 harness 选择（长任务走 claude，短任务走 doubao）
- 现象：doubao 30/h 窗口是稀缺资源；claude 40min 死线配 fable 更贵但更快更强。今晚 doubao 常年打满、claude 溢出期间出了多次 timeout 事故（死线修前）。
- 修法：dispatch 按任务预估体量选 harness：大卡（前端/多文件）优先 claude，小卡优先 doubao；预估来源=卡 acceptance 条数 + 白名单文件数。
- 验收：doubao 窗口不再 100% 饱和；claude 通道利用率 >30%。

## 提案纪律说明
- 以上 B1-B7 建议由提案岗按单独立 change 成文，逐条 proposals 到 `openspec/changes`；不建议合成一个大 change（验收互相拖累）。
- B1/B2/B5 建议优先（直接打击节流与关键路径）。
- 每条 change 的 acceptance 必须引用本文件的对应现象数据（例如「判官回合数从 2 降 1」在台账可数）。
