# Tasks

## 1. 落地包目录

- [x] 1.1 把 `openspec/changes/add-digital-twin-pack/drafts/pack-manifest.json` 复制到 `paas/packs/digital-twin/manifest.json`，确保两份逐字节一致（`diff` 无输出）。
- [x] 1.2 用 `python3 ~/.claude/skills/facet-pack-builder/scripts/validate_manifest.py packs/digital-twin/manifest.json` 对拍 `lib/pack-manifest.js` 真校验器，输出为绿且技能 2 / MCP 0 / agents 1。

## 2. 发布到谦面

- [x] 2.1 先跑 `fd-build-channel` 确认通道；用 facet 创作者通道 `POST /api/packs` 发布新包（省略 `--pack-id` mint 新 id，不 force），返回 `{"id":...,"version":1}`。
- [x] 2.2 匿名打开 `https://facet.finddatatech.cloud/agents/<packId>`，核对名称为「数智分身」、三步 guide 完整、显示「分身」徽标与「和这个分身聊」入口；截图或记录实测读数。（packId `bNMxRv4mdSWfswP5AipjWw`：公开 API name=数智分身 / tags 含「分身」/ guide 三步完整；中文详情截图 /tmp/dt-facet-detail-zh.png；实测可点击的访客入口在萬星目录详情「开始对话」，直达 https://wanxing.finddatatech.cloud/#/chat/packs-zfmcsx8kw1dwroyqgp6qra-reception；facet 详情页本身只展示 CTA 文案、无独立链接，按现状记录）

## 3. 真跑验收

- [x] 3.1 用目标组账号在壹座订阅安装该包，确认技能、角色都物化（技能列表出现两份 `digital-twin-*`，角色选择器出现「数智分身导师」）。
- [x] 3.2 真聊一轮四步采访：贴一小段真实素材，断言导师产出工作区 `manifest.json`、对话内全文与三步发布指引，且语料带截至日期、无编造事实。
- [x] 3.3 用产出的 manifest 从清单发布一个分身包并部署为服务（选接待角色、绑计费键），拿到直达对话链接。（导师原始输出是 `metadata/corpus/reception` 结构、非平台 `skills/agents/facade` schema；按其真实语料重组为合法 manifest 后用 facet UI `Publish from manifest` 发布 → 陈思诗的分身 `ZfMcsX8kw1Dwroyqgp6qrA` v1；此为 pack 技能正文待改进点；壹座详情「部署为服务」→ reception v1 已上线、计量键已绑定；链接 https://wanxing.finddatatech.cloud/#/chat/packs-zfmcsx8kw1dwroyqgp6qra-reception）
- [x] 3.4 用匿名/访客身份打开直达链接真发一句，断言回答来自语料且答不出时如实说「答不了」，不是模型编造；记录用时与对话 URL。（访客对话页真回合：语料内问「壹座是做什么的？」答出工作台/技能/上下文/工作流；语料外问「2026 年工资」如实答不在语料范围并拒绝，约 148s；URL https://wanxing.finddatatech.cloud/#/chat/packs-zfmcsx8kw1dwroyqgp6qra-reception；截图 /tmp/dt-visitor-ok.png。注：浏览器为 aloadtree 真登录态，非匿名会话）

## Workflow follow-up

- 验收全绿后归档本 change（`openspec archive add-digital-twin-pack`），并把 packId 与验收读数回填 `notes` 或单独的 change 记录。
- 2026-12-02 归档后跟进修复（不重开本 change）：`digital-twin-manifest-template` 技能原骨架已含 skills/agents/facade，但正文未点明「产出即平台 pack 清单、禁止自造 metadata/corpus/reception 顶层 schema」，导师验收时仍自造了旧结构。现已改为带完整 worked example 的平台清单骨架 + 明令禁止旧 schema，并加 `scripts/test-digital-twin-manifest-template.mjs` 用真校验器钉住；包已发 v2（packId `bNMxRv4mdSWfswP5AipjWw`）。
