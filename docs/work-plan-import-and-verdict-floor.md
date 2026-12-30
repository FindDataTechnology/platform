# 计划直接进内核：plan→work、失败地板、严格验收

补上三件"看起来支持、其实没有"的能力。三件都在 `facet_work`（PostgreSQL，schema `fleet`）
上做过真实跑量，不是只在单测里过。

## 1. `facet work import-plan --id <planId>`：execution-plan/1 → run-card

以前一张计划只有一个出口：物化成代码变更台账的 wave。内容、视频、运营类计划不是"一次代码
合入 + CI"能判定成败的，却为了拿到顺序被迫挤进代码台账。

现在同一张波次图可以直接编译成工作卡：

- 卡 id：`<planId>--<cardId>`，自动 merge 卡为 `<planId>--merge`；**幂等**，重复导入只跳过。
- `needs`：计划里的卡间依赖原样落成内核依赖边（上游未 committed 则 `skipped upstream_pending`）。
- 到期：所有卡共用一个一次性到期点（`now + --at-delay-ms`，默认 2s）。**声明时**已过期的
  一次性卡才会被判 expired，所以后几波可以一次性声明、等上游提交后自动放行。
- space：默认 `plan:<planId>`（计划自成一条产品线），`--space` 显式指定则落到指定 space；
  依赖闸门只在同一 space 内生效。
- 提示词：带计划目标、波次位置、岗位、上下游、可改文件范围与验收断言，末尾要求
  `RESULT: done|blocked|failed` 自报。
- 冲突：卡 id 全局唯一，同一计划已在 space A 落地后再往 space B 导入会报
  `PLAN_WORK_SPACE_CONFLICT`（不静默跳过、不谎称 B 已就位）。

实测（`facet_work.fleet`，space `kernel-plan-verify`，三卡计划 a → b → merge，桩 harness）：

| 轮次 | 开始执行 | 结算 | 被挡 |
| --- | --- | --- | --- |
| 1 | `--a` | `--a: committed` | `--b: upstream_pending`、`--merge: upstream_pending` |
| 2 | `--b` | `--b: committed` | `--merge: upstream_pending` |
| 3 | `--merge` | `--merge: committed` | — |

## 2. 结算地板：执行器自报失败，判定绝不为绿

`evaluateEvidence` 只看卡的断言，从不看执行器对自己说了什么。于是"额度已用完"
（`success:false / quota_exhausted`）只要碰上一个宽松断言就能结算成 `committed`。

现在结算走 `settleVerdict = evaluateEvidence + 执行器自报失败的单向下限`：

- 执行器报 `success:false` → 强制 `fail`，并把失败来源写成 `executor-self-report` 失败项。
- 自报失败永远不能把断言失败"抬"回通过；断言通过也不能掩盖自报失败。
- 自报成功不会把 `unknown` 变成 `pass`（未知仍是未知）。

实测（space `content:verify`，卡 `quota-verify`，断言 `output-contains "done"` 本会命中）：

```
state: predicate_failed
failureClass: quota_exhausted
failureRetryable: false
verdict: fail
failed: [{ id: executor-report, kind: executor-self-report, outcome: fail,
           reason: 额度已用完，请充值后再试, failureClass: quota_exhausted }]
```

## 3. 额度耗尽：独立失败类，且不再当作可重试抖动

`quota_exhausted` 早就有类名，但一直被标成 `retryable: true`：同一 tick 内重试只会继续烧
一个已经空了的账号，还把运维信号拖后。

现在三处分类（会话内 quota notice、stopReason 白名单、报文模式）统一 `retryable: false`：

```
facet_work.fleet.work_tasks.failureClass = 'quota_exhausted'
facet_work.fleet.work_tasks.failureRetryable = false
```

## 4. 严格验收（可选）：跑 harness 的卡必须带产物型断言

默认**关**。开了以后，`requires.kinds` 含 `harness` 的卡至少要有一条产物型断言
（`artifact-exists` / `output-contains` / `file-contains` / `exit-code` / `command-succeeds`），
只靠 `llm-judged` 不收，报 `CARD_WEAK_ACCEPTANCE`。

- `--strict-acceptance` 或 `FACET_WORK_STRICT_ACCEPTANCE=1`：全局收紧。
- `--strict-acceptance-spaces content-a,content-b` 或 `FACET_WORK_STRICT_ACCEPTANCE_SPACES`：
  只收紧列出的 space —— 内容/视频 space 该严，几百张历史代码卡不被回头卡住。

实测（`content:verify`，只有 `llm-judged` 的卡）：默认 `ok:true` 落地；加
`--strict-acceptance` 或 white-list 命中后 `ok:false, code: CARD_WEAK_ACCEPTANCE`。

## 测试

```
node --test test/facet-work-plan-import.test.mjs     # 6 条：plan→work、波次、地板、严格验收
node --test test/facet-work-*.test.mjs               # 150 条（147 pass / 0 fail / 3 skip：PG 用例需 FACET_WORK_STORE_TEST_URL）
node --test facet/cli/work-commands.test.mjs         # 22 pass / 1 skip
```
