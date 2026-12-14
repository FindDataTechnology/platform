---
stories: [us-tide-verify-evidence-not-verdict, us-stories-climb-to-verified, us-tide-blueprint-drives-itself]
---

## Stories

- us-tide-verify-evidence-not-verdict
- us-stories-climb-to-verified
- us-tide-blueprint-drives-itself

# Proposal: story-verification-mechanism

## Why（用户 2026-12-14 深夜点破）

「验证也是有问题，我觉得验证的机制是有问题的，可能需要专门的验证流程优化」。

实测三个断点（今天做 tide-blueprint-evidence 时逐个撞到）：

1. **全场景覆盖律无人执行**：`storyVerdict` 要求故事的**每一个** acceptance 场景
   都有证据，但一条故事声明了几个场景、acceptance.yaml 只绑了其中几个——没有任何
   东西在立案时检查这个。我今天的 change 最初 15 条故事只有 6 条全场景覆盖，
   gate 全绿也永远 verified 不了，直到人工逐条审计才发现。
2. **声明与叙述双源漂移**：proposal 写「两条故事不在本 change 声明」，后来
   acceptance.yaml 扩到 19 条却没回改 proposal——review 判官逐条对拍才抓到。
   机制上应该有一个机检。
3. **场景→测试的可绑性没人管**：5 条故事的场景找不到任何可跑测试（watch 订阅 /
   dispatch 具名延迟 / reconcile / card 生命周期 / evidence note 格式），只能
   诚实留 ready。立案时不知道哪些场景绑不上，直到实施中期才发现。

**根因**：验证链的每一步（场景声明 → 证据绑定 → 全场景覆盖 → 叙述一致）都靠人
记得，没有一道闸在立案时就把不可验证的形态挡住。

## What Changes

1. `tide-run-backlog` 立案时（或 plan 校验时）逐条检查：
   a) acceptance.yaml 的声明覆盖该 change 所有故事 links 的**全部场景**，缺的用具名
      warning 列出（warn 级，不阻塞——与 judge_file_undeclared 同款校准）；
   b) proposal 头部 stories 与 acceptance.yaml 声明的故事集合一致（既是双侧登记，
      也防叙述漂移）。
2. `tide blueprint` 读数加「可验证度」列：每故事 declared/total 场景数——把
   「这条故事现在能不能 verified」摆到看板上。
3. 给 watch/reconcile/card-lifecycle/evidence-note 这几条无测试场景补最小回归
   （或证明它们可由现有 CLI 命令机检）。

## Out of scope

- 不改 storyVerdict 的语义（全场景覆盖律是对的，坏在没人执行）。
- 不做 LLM 语义评审——本 change 只加确定性检查。
