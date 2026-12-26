## ADDED Requirements

### Requirement: 叙事已读联动确认通知回执

`POST /api/work-narratives/:id/read` MUST 在标记叙事已读后 best-effort 调用通知中心，按 tenant+narrative+recipient 将已送达的 in_app 回执批量确认（ackSource=`narrative_read`），并在响应中返回 `notificationsAcked:{acked,receiptIds}`（无确认或被跳过时不返回伪造成功）；通知存储失败 MUST NOT 阻断 read 响应。

#### Scenario: 叙事已读自动确认已送达通知且失败不阻断
- **WHEN** 对一个含已送达通知的叙事调用 read，再让通知存储抛错后重复调用 read
- **THEN** 首次响应 200 且附带 notificationsAcked（acked>=1、receiptIds 非空）；通知存储抛错时响应仍 200 且不含 notificationsAcked
