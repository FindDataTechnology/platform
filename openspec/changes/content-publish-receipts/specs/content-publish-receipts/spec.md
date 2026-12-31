# content-publish-receipts Specification

## Purpose

把「每次发布都留下可复核回执」落成结构：六项必填缺一即不完整；「已发布」不能凭发布成功页，
必须有平台侧可见证据，否则一律记为待复核。

## ADDED Requirements

### Requirement: 回执六项必填，缺一即不完整

`RECEIPT_REQUIRED_FIELDS` MUST 包含 platform（平台）、account（账号）、title（标题）、submitted_at（提交时间）、
cover（封面）、work_id（作品标识）。`createPublishReceipt` 缺任一项 MUST 抛 `RECEIPT_INCOMPLETE`
并在 `details.missing` / `details.missing_labels` 点名缺项；齐备时 MUST 产出 `publish-receipt/1` 回执且六项逐项在案。

#### Scenario: A1 已完成的上传提交回写回执

- **WHEN** 一次已完成的上传提交回写回执；另一条回执缺「封面」与「作品标识」
- **THEN** 前者六项齐全落成 `publish-receipt/1`；后者抛 `RECEIPT_INCOMPLETE` 点名「封面、作品标识」，CLI 审该回执文件退出码 1 并输出「缺: 作品标识」

### Requirement: 「已发布」必须有平台侧可见证据，只见发布成功页记为待复核

`claimPublished(receipt,{evidence})` MUST 仅在 `evidence.kind="platform_visible"` 且带 `url` 或 `detail` 时置
`status="published"`；`success_page_only` 或无证据 MUST 置 `status="pending_verification"` 并在 `verification.reason`
写明「只见到发布成功页…记为待复核」。`auditReceipts` / CLI MUST 对声称已发布却无平台可见证据的回执判红（退出码 1）。

#### Scenario: A2 回执记为已发布后复核公开状态

- **WHEN** 回执声称已发布，证据只有「发布成功页已确认」；以及另一条有平台侧 URL/已开放浏览证据
- **THEN** 前者 `status=pending_verification` 且 CLI 判红输出 `[unverified] … status=pending_verification`；后者 `status=published` 且 CLI 退出码 0
