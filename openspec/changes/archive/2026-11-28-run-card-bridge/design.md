# Design

## Context

见 `proposal.md`。`task-flow` 是唯一解释判据与裁定的层；`run-card/1` 是工作区里已存在的便携信封。桥接只能搬运，不能判定。卡片判据词表当前在 `server/task-flow.js` 的 `CARD_ASSERTION_KINDS`，求值在 `evaluateAcceptance` / `machineAssertionPasses`。

## Goals / Non-Goals

**Goals:**
- 一张 task-flow 卡片可导出为 Run Card 并原样导入。
- 判据词表只扩两项，求值仍只有一份。
- 板面读得出耗时/质量/成本，未知不填 0。

**Non-Goals:**
- 不改五档分栏、四个写入动词、任务真相。
- 不接统一账本（v1 成本为 `unknown`）。
- 不把 run-card 发布成 paas 的依赖（先按字符串词表对齐；发布后再 import）。

## Decisions

### D1 词表扩展而不是第二套求值

`file-contains` 与 `exit-code` 只加进 `CARD_ASSERTION_KINDS` 与 `machineAssertionPasses`，不走新的求值器。原因：两份求值必然漂移，而漂移表现为同一份证据两个结论。`run-card` 包与这里共用同一组 kind 名；在包发布前，测试用同一组 fixture 双向钉住。

### D2 `command-succeeds` 的 target 变为可选

便携卡片没有具名 shell 命令：执行本身就是命令。求值本来就只读 `success`，target 只是声明期的说明。把它设为可选是向后兼容的（既有声明仍可带 target），并让 Run Card 能被导入而不必编造一个命令名。

### D3 往返携带一个不解释的透传块

`source: {state, history, flow}` 随信封走，桥接层不解释它；导入后由 task-flow 读回。会话 id 不进信封——它是执行者地址，不是任务身份。

### D4 截止时间必须由调用方给出

task-flow 没有截止时间字段；导出时不伪造默认值。缺 `deadlineSeconds` 即拒绝导出并指名缺失字段。这与 `run-card` spec 的「缺 deadline 被拒」一致。

### D5 成本先显示 unknown

统一账本的读面未接在这一层。v1 的 readout 返回 `cost: null` 与原因，不从 token 数反推金额。只有账本读面接上后，才把 `usd` 填进去。

## Risks / Trade-offs

- [词表两处维护] → 测试用同一组 kind fixture；发布 `run-card` 后改为 import。
- [透传块被误当语义] → 桥接层显式不读 `source` 的字段，只原样搬运；测试断言导入后由 task-flow 解释。
- [读模型改动影响 UI] → 只新增纯函数 `completionReadout`，不改分栏与动词；UI 接入留到后续。
