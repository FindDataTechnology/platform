# guard 验收口径：区分 claim 角色（finddata-39 2026-12-14 05:10 数据）

翻台签名 = 同一张卡在短窗内被 **implement/review** role 反复 claim。

**不算翻台**：`tide-steward` role 的 claim——steward 轮按设计处理 blocked merge
卡（巡收），是合法工作而非 reclaim 循环。

实测对照（2026-12-14 05:03 后）：
- bl-edge-entry-multi-live--1.1：零 claim（guard skip_blocked 生效）
- bl-add-wave-close-liveness--merge：零 claim
- bl-tide-blueprint-change-impact--merge：1 次 claim，role=tide-steward（合法）

验收方法：
```sql
SELECT json_extract(detail,'$.role'), COUNT(*)
FROM task_events
WHERE task_id='<card>' AND kind='task.claimed' AND at > <guard-landed-ms>
GROUP BY 1;
```
implement/review 计数 >1 = 翻台未止（红）；只有 tide-steward 行 = 正常（绿）。
