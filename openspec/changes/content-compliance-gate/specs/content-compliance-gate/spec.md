# content-compliance-gate Specification

## Purpose

把「多平台合规变体」从口头承诺落成可执行、可复核的闸门：违规逐条指出来自哪一帧或哪个字面；
只有通过了该平台规则闸、且成片与字幕在过闸后未被改动的版本才允许上传。

## ADDED Requirements

### Requirement: 平台合规规则逐条定位违规

系统 MUST 按平台规则表（`CONTENT_PLATFORM_RULES`，版本 `1`）扫描整条字幕，
对 `xiaohongshu` 至少识别站点 URL（`site_url`）、英文站名（`english_site_name`）、导流其他平台（`other_platform`）
三类违规；每条违规 MUST 带规则名、字面、来源定位（`frame:<n>` 或 `cue:<i>@<at>s` 与秒数）。
未知平台 MUST 显式报错 `CONTENT_COMPLIANCE_UNKNOWN_PLATFORM`，不得默认按无规则放行。

#### Scenario: A1 含站点 URL 与英文站名的通用成片以小红书规则过闸

- **WHEN** 一条字幕里含 `finddatatech.cloud`（cue 1 @2.5s）与 `Tide`/`finddatatech`（帧 12）、`抖音`（帧 88）的成片按 `xiaohongshu` 规则评估
- **THEN** 结果 `verdict=fail`，违规逐条给出字面与定位（`cue:1@2.5s`、`frame:12`、`frame:88`），干净字幕行不产生违规；同片按 `standard` 评估为 `pass`

### Requirement: 未过闸或证据缺失一律阻断上传

`assertUploadAllowed` MUST 在发出任何上传请求之前校验：证据存在（否则 `COMPLIANCE_EVIDENCE_MISSING`）、
schema 合法（`COMPLIANCE_EVIDENCE_INVALID`）、`verdict=pass`（否则 `COMPLIANCE_NOT_PASSED`）。
任一不满足时 MUST 返回 `allowed:false` 且不调用 `upload`。

#### Scenario: A1 未通过合规闸的成片尝试上传

- **WHEN** 成片在 `xiaohongshu` 规则下 `verdict=fail`，尝试 `assertUploadAllowed`
- **THEN** 返回 `allowed:false`、`code=COMPLIANCE_NOT_PASSED`，`upload` 调用次数为 0；证据文件存在且 `verdict=fail`

### Requirement: PASS 证据绑定指纹，过闸后被改动即失效

证据 MUST 记录视频 sha256 + 字节数与归一字幕 sha256。`assertUploadAllowed` MUST 重新计算当前成片与字幕指纹并与证据比对：
视频不符 → `COMPLIANCE_FINGERPRINT_MISMATCH`（`details.kind=video`）；字幕不符 → `COMPLIANCE_FINGERPRINT_MISMATCH`（`details.kind=cues`）；
均 MUST 返回 `allowed:false` 且零上传请求。匹配时才允许 `upload` 被调用一次。

#### Scenario: A2 过闸后成片改 1 字节 / 字幕改 1 个字

- **WHEN** 已过闸的成片被改 1 个字节或字幕被改 1 个字后再次尝试上传
- **THEN** 冻结的 PASS 证据因指纹不匹配失效，上传被阻断且零请求发出；未改动的原始成片上传放行 1 次
