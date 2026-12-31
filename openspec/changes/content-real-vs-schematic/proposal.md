---
stories: [S-cp-real-vs-schematic]
---

# content-real-vs-schematic — 逐帧判出真实素材 vs 示意；animatic 不冒充真实录屏教程

## Stories

- `S-cp-real-vs-schematic` — 每帧都能判出是真实素材还是示意：示意帧逐帧扫描必带「示意」角标，缺角标判红；自称教程但未取得真实录屏的成片标为 animatic 且不计入「已完成」，发布包不得称其为真实录屏教程（`product-blueprints/content-production.yaml`）

## 为什么

TUT-01 的 04-审片与证据.md 写明「v1 横版成片包是『示意界面 + 示意配音』的脚本样片（animatic），不是真实录屏教程……全片未取得真实后台/终端录屏，除品牌结尾卡外常驻『示意』角标」；但内容台账与发布文案里没有一道机器闸：角标是不是每帧都在没人逐帧查过，发布文案 `03-发布文案.md` 还在写「全流程真实录屏，可复现」。

## 做什么

1. **逐帧角标扫描（A1）**：`scanSchematicBadges` 真跑 ffmpeg 解码视频，裁右上角角标 ROI 并 area 缩到 96×33，逐帧数暖橙 #F59E0B 像素（默认 ROI 1700,18,192×66，阈值 150 像素）；`summarizeBadgeScan` 把逐帧有/无角标与 `schematic-scan-plan/1` 的帧段比对：kind=schematic 的帧缺角标按连续帧段判红 `BADGE_MISSING_ON_SCHEMATIC_FRAME`（附帧号与时间码），非示意帧出现角标只记 warning。
   - CLI：`scripts/scan-schematic-badges.mjs --video <mp4> --plan <plan.json> [--out <report.json>] [--json]`（PASS exit 0 / FAIL exit 1 / 用法读盘计划错 exit 2）。
2. **内容项完成定义核对（A2）**：
   - `classifyContentItem` 判 recording_type：`real_capture` / `animatic` / `unverified_no_real_capture` / `script_only`；未取得真实录屏的成片标 animatic、`counts_as_completed=false`，状态自称 delivered/published 也判红 `ANIMATIC_COUNTED_AS_COMPLETED`（限教程类）；
   - `findRealRecordingClaims` 扫发布文案里的「真实录屏 / 真实录制 / 录屏教程 / screen recording」等声称，带否定前缀（不是 / 未取得 / 不得称…）的说明性引用不误报；
   - `auditContentCompletion` 汇总为 `content-completion-check/1`；
   - CLI：`scripts/audit-content-completion.mjs --backlog <content-backlog-v1.json> [--copy <ITEM_ID>=<发布文案>]... [--out <report.json>] [--json]`（PASS exit 0 / FAIL exit 1 / 用法读盘错 exit 2）。
3. **真实跑**：
   - TUT-01 成片全量 14916 帧逐帧扫描 → 14476 个示意帧中 14 帧缺「示意」角标（帧 14048–14061，468.27s 起，位于 7-1→7-2 行间空档，`locate()` 把空档误归到本章最后一句 7-3 brand_end 深色场景）判红；品牌结尾卡 426 帧（14490–14915）按设计无角标不判红。2027-01-01 修复 `locate()`（空档取上一句尾帧，`prev`）并重建 v1.1：全量 14490 示意帧 0 缺失 PASS、0 unexpected、violations=0。
   - 真台账 `content-backlog-v1.json`：TUT-01 判 animatic、不计入已完成；`TUT-01/03-发布文案.md` 原第 74/137/161 行三处「真实录屏」判红——2027-01-01 已按审计结论校正为 v1 实际口径（animatic、8:17.20、实测章节时间轴，violations=0）；坏文案负例改由测试内合成 fixture 保留。
