---
stories: [S-cp-compliance-gate-blocks]
---

# content-compliance-gate — 合规闸：违规逐条指出来源，未过闸或过闸后被改动一律阻断上传

## Stories

- `S-cp-compliance-gate-blocks` — 一条含站点 URL 与英文站名的通用成片以小红书合规变体过闸必须被拦下并逐条指出违规出自哪一帧/哪个字面；过闸后改一个像素或一个字幕，冻结的 PASS 证据因指纹不匹配失效，上传被阻断且零请求发出（`product-blueprints/content-production.yaml`）

## 为什么

内容生产蓝图里「合规闸」一直是文字承诺：多平台变体（小红书等）禁用站点 URL、英文站名、导流其他平台，但没有任何可执行载体把这条规则变成可复核的证据。人工审片无法证明「上传那一刻的成片就是过闸的那一版」，也无法在成片被二次剪辑后让旧的 PASS 结论失效。

## 做什么

1. **平台规则表**（`CONTENT_PLATFORM_RULES`，规则版本 `1`）：`standard` 无额外规则；`xiaohongshu` 三条模式规则 —— 站点 URL（`site_url`）、英文站名（`english_site_name`）、导流其他平台（`other_platform`）。未知平台显式报 `CONTENT_COMPLIANCE_UNKNOWN_PLATFORM`。
2. **字幕归一与指纹**：`normalizeCues` 把任意字幕（`{index,start,end,frame,text}` 或数组）归一为稳定 JSON 并算 sha256；`loadCues` 读 `cuesPath`（数组或 `{cues:[...]}`），坏格式抛 `CONTENT_COMPLIANCE_CUES_INVALID`；`fingerprintFile` 流式算视频 sha256 + 字节数，缺文件抛 `CONTENT_COMPLIANCE_VIDEO_MISSING`。
3. **合规评估**：`evaluateCompliance(cues,{platform})` → `{verdict, platform, rules_version, cues_scanned, violations[]}`；每条违规带 `rule/label/literal/cue_index/at_sec/frame/where/text`，`where` 为 `frame:<n>` 或 `cue:<i>@<at>s`。
4. **证据落盘**：`createComplianceEvidence` 写 `content-compliance-gate/1` JSON（含 video_sha256/video_bytes/cues_sha256/verdict/checked_at/checked_by/violations），失败也写 `verdict=fail`；路径 `${safe(contentId)}__${safe(platform)}.json`。
5. **上传前置阻断**：`assertUploadAllowed` 依次校验证据存在 → schema 合法 → `verdict=pass` → 视频指纹 → 字幕指纹，任一不满足返回 `{allowed:false, code}` 且**零上传调用**；全过才调用一次 `upload(...)` 并返回 `{allowed:true, code:"COMPLIANCE_PASS", fingerprint}`。
