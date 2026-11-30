# Spec Delta

## ADDED Requirements

### Requirement: 内窗与外窗共用同一呈现与传输边界

壹座内窗与对外窗口 SHALL 共用同一 ChatKit 与 `conversation-contract`；传输差异（WS/A2A/SSE/AG-UI）SHALL 只存在于 adapter。宿主 MUST NOT 手解 SSE/`ReadableStream`/`EventSource` 构造窗口状态。

#### Scenario: 一种新传输不新增窗口
- **WHEN** 某窗口接入 AG-UI 或房间 SSE
- **THEN** 只新增 adapter，窗口组件不变

#### Scenario: 手写流退役
- **WHEN** 智语访客或萬星嵌入件迁移到共享 adapter
- **THEN** 手写 EventSource/SSE 循环被删除
