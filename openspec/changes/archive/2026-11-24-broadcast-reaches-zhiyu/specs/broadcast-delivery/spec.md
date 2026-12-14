# Spec Delta: broadcast-delivery

## ADDED Requirements

### Requirement: 广播在用户可感知的 IM 面留下持久消息

广播 SHALL 在每个收件人可感知的 IM 面上留下一条消息，MUST NOT 仅在聚合待办页可见。

该消息 SHALL 是持久的：进入任意页面 SHALL NOT 使其在未读数上消失，只有收件人处理它（读或标为已读）SHALL 使其转为已读。

该消息 SHALL 携带广播的标题、正文，以及广播声明的 `action`（如有）。

投递到 IM 面 SHALL 逐收件人独立进行：某一收件人的 IM 投递失败 MUST NOT 影响其他收件人，也 MUST NOT 影响该收件人在聚合收件箱中的通知。

#### Scenario: 广播出现在 IM 面

- **WHEN** 管理员发起一次广播，命中一名用户
- **THEN** 该用户在 IM 面看到一条携带标题与正文的消息

#### Scenario: 进入 IM 页不吞掉广播

- **WHEN** 用户打开 IM 页，尚未处理该广播
- **THEN** 该广播仍为未读

#### Scenario: IM 投递失败不影响收件箱

- **WHEN** 某收件人的 IM 投递因任何原因失败
- **THEN** 该收件人在聚合收件箱中仍收到通知，且失败被记录为该收件人的结果
