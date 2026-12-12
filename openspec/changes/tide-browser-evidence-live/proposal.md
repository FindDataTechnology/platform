---
story: none
story_exempt_reason: "浏览器验证证据机制的活验收（用户核心要求：截图/视频组织化存储+看板可见）——机制面"
---
# Proposal: tide-browser-evidence-live

## Why（2026-12-12 用户 goal 的核心要求）

> 最好是用云端和本地的 steel 浏览器都试下，验证要有证据呢，比如截图和视频，组织化的存储起来，
> 这应该是 tide 的一个机制，应该能在 tide 的 dashboard 上看到这些内容

机制各层今晚已逐一实证：
- Steel（cheap 集群 fd-prod/steel，经 SSH 隧道）真跑：2 截图 + mp4（`evidence/owner@local/tide-steel-live-*`）
- broker HTTP `/api/browser/run` pass + 证据持久化（`tide-gate-browser-1`）
- `/api/browser/evidence` 列出全部 run 与 manifest
- board 路由（tide-overview-routes）从 task.gate 的 `evidence.browser.artifacts` 投影到看板行
- 前端 bundle 有 `evidence-shot` 渲染（screenshot 路径出 `<a>` 链）

缺的只是**在一张真卡上走完整个 gate 链**，让证据进 task.gate 事件、被看板读到。

## What Changes

一张 verify 卡（本 change 1.1）：acceptance 为 `browser-steps`——访问 platform 首页断言
「壹座」可见 + 两步截图。dispatch 时带 `FACET_BROWSER_BASE_URL=http://127.0.0.1:3155`
（facet broker，Steel 后端）。gate 的 acceptance probe 经 broker 真跑 Steel，证据持久化，
gate detail 里带 artifacts，board 行显示截图链接。

## 判据

- `tide-regate bl-tide-browser-evidence-live--1.1` 的 acceptance check 带
  `evidence.items[].evidence.browser.artifacts[]`（真实路径与字节数）。
- `~/.facet/evidence/...`（或 FACET_EVIDENCE_DIR）落 step-*.png + manifest。
- `buildTideTasks` 对该卡输出 `evidence[]` 非空（看板可见）。
