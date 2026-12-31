# content-real-vs-schematic Specification

## Purpose

每帧都能判出是真实素材还是示意：示意帧逐帧扫描必须有「示意」角标（缺角标判红）；
自称教程但未取得真实录屏的成片标为 animatic、不计入「已完成」，发布包不得称其为真实录屏教程。

## ADDED Requirements

### Requirement: 示意帧逐帧扫描必须带「示意」角标

`scanSchematicBadges` MUST 用 ffmpeg 逐帧解码视频并在右上角角标 ROI 检测暖橙「示意」角标，
`summarizeBadgeScan` MUST 把逐帧结果与 `schematic-scan-plan/1` 比对：
标记为 schematic 的任一帧没有角标 MUST 判红（`BADGE_MISSING_ON_SCHEMATIC_FRAME`，按连续帧段给帧号与时间码）；
非示意帧（品牌结尾卡）无角标不判红；非示意帧出现角标只记 warning。
视频实际帧数与计划 `total_frames` 不一致 MUST `SCHEMATIC_FRAME_COUNT_MISMATCH`。

#### Scenario: A1 一条使用图形化占位的成片

- **WHEN** 对逐帧计划扫描成片角标
- **THEN** 所有示意帧都有「示意」角标时 PASS；任一示意帧缺角标（如遮掉第 20–40 帧角标；TUT-01 曾在行间空档 14048–14061 失角标，2027-01-01 修复后全量 14490 示意帧 PASS）判红并点名帧段

### Requirement: 未取得真实录屏的教程成片标 animatic 不计入已完成，发布包不得称真实录屏教程

`classifyContentItem` MUST 将未取得真实录屏的成片标为 `animatic`（或 `unverified_no_real_capture`）且 `counts_as_completed=false`；
状态自称 delivered/published 的教程类 animatic MUST 判红 `ANIMATIC_COUNTED_AS_COMPLETED`。
`findRealRecordingClaims` MUST 在发布文案中找出「真实录屏 / 录屏教程 / screen recording」等声称（否定前缀引用不误报），
`auditContentCompletion` MUST 对这类内容项逐处判红 `PUBLISH_COPY_CLAIMS_REAL_RECORDING`。

#### Scenario: A2 一条自称为教程但未取得真实录屏的成片

- **WHEN** 与内容项完成定义核对并审计其发布包文案
- **THEN** 它被标为 animatic 且不计入「已完成」；发布文案里的「真实录屏」声称逐行点名判红，否定式说明不误报
