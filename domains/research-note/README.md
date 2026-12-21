# research-note — 投研备忘领域包（路线第 5 步：跨领域 domain pack）

这是「五类一等公民 + 关系断言 + 判定内核」的一次**可移植性实测**：一个不是 Tide、也不是 `openspec/changes` 里任何 change 的领域（投研备忘），只换领域语言与证伪执行器，**判定内核 `lib/commitment-chain.js`（A1–A12）与只读 CLI 一行不改**，用 `--file` 直接机检。

> 数据为**示例数据**（`data/returns-sample.csv`，12 个月度收益），非真实行情，结论不外推到任何真实标的。

## 领域语言（通用公民 → 本领域称谓）

| 通用公民 | 本领域称谓 | ID / 字段的领域含义 |
|---|---|---|
| Spec 承诺 | 研究命题 | `spec:research-momentum-positive`：可证伪的论断「样本月度收益均值 > 0」 |
| Change 行动 | 研究备忘 | `change:research-2026-12-21-momentum`：一次研究产出；`state=landed` = 已发布 |
| VerifyCondition 判定标准 | 证伪条件 | `vc:research-2026-12-21/momentum-mean`：`kind=command` 跑 `verify.mjs`，`expect` 写「exit 0 且 mean_return > 0（n=12）」 |
| Evidence 事实 | 观察 | `ev:sha256:…` 内容寻址；`commit` = 数据快照指纹 `snapshot:sha256:<csv 前 12 hex>`（本领域没有代码 commit，快照即版本）；`run_id` = 执行器输出指纹 `obs:sha256:<stdout 去首尾空白后 sha256 前 12 hex>` |
| Decision 裁决 | 裁决 | `dec:research-2026-12-21-momentum/1`：`issuer=role:research-reviewer`（研究负责人），`approve/reject` 对应「发布 / 证伪」 |

关系断言 A1–A12 原样适用：A1 备忘必须挂在命题上、A2 证伪条件四要素、A3/A4 观察单点绑定+内容寻址、A5 有效 approve 必须覆盖必需 VC 的 pass 观察、A6 快照新鲜度（`change.head` = 观察的 `commit`）→ `state=landed` 受 A7 唯一放行约束、A8/A11 撤回与 reject 的理由码、A12 不补造历史。

## 目录

```
domains/research-note/
├── README.md                                 ← 本文件（领域语言 + 怎么验）
├── data/returns-sample.csv                   ← 示例数据（12 个月度收益）
├── verify.mjs                                ← 证伪执行器：确定性 JSON + 退出码（0 未证伪 / 1 证伪）
└── notes/2026-12-21-momentum/commitment.json ← 一条真实五段链（tide-commitment/v0）
```

## 怎么验

```bash
# 1. 同一把尺子机检（内核与 CLI 未改，只换 --file）
node scripts/tide-commitment-chain.mjs --file domains/research-note/notes/2026-12-21-momentum/commitment.json

# 2. 复现观察：stdout 应为 {"n":12,"mean_return":0.012833,"win_rate":0.6667}，exit 0
node domains/research-note/verify.mjs

# 3. 测试（含反例：喂负收益样本 → 执行器 exit 1；把观察改成 fail 后仍 approve → 内核报 A5）
node --test test/tide-domain-pack.test.mjs
```

## 这个领域包证明了什么 / 没证明什么

- 证明：内核不依赖 Tide 的台账、change 目录或代码 commit 语义；换一套领域称谓与一个独立执行器即可跑通「命题 → 备忘 → 证伪条件 → 观察 → 裁决」。
- 没证明：示例数据上的 single case 只验证机制可移植，不代表任何投资结论；领域专有约束（如样本量下限、多重比较校正）尚未写进领域规范，留给后续。