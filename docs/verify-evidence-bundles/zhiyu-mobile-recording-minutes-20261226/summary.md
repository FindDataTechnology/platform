# Verify Evidence Bundle — 知语手机端录音转写与 AI 纪要进话题 · 验收证据包

- bundle: `zhiyu-mobile-recording-minutes-20261226`
- change: `zhiyu-mobile-recording-minutes`
- verdict: **pass**
- commit: `b54cdb4d4d0241897ddd105b5eeb52227400a8c9` on `main`
- environment: 本地 macOS + 隔离 PostgreSQL schema + 本地 OpenAI 兼容 mock lane + Expo Web 导出包 (local)
- executedAt: 2026-12-26T03:25:00+08:00
- verifier: doubao-mainagent

## Summary

手机端录音面板、AI 纪要后端与纪要进话题已实现并提交 b54cdb4d4d：界面流程经真实导出包 + Chrome 390×844 实测（接口 mock），后端 HTTP 端到端 3/3，通过纪要/入站/App/证据工具单测与 typecheck。

## Checks

| check | status | command | detail |
| --- | --- | --- | --- |
| voice-capture-minutes unit | pass | `node --test scripts/test-voice-capture-minutes.mjs` | 11/11 pass |
| capture-ingest-minutes unit | pass | `node --test scripts/test-capture-ingest-minutes.mjs` | 3/3 pass |
| app typecheck | pass | `npm --prefix app run typecheck` | exit 0 |
| app unit | pass | `npm --prefix app run test:unit` | 163/163 pass |
| http e2e | pass | `node --test scripts/test-voice-capture-minutes-e2e.mjs` | 3/3 pass |
| evidence bundle + evidence route tests | pass | `node --test lib/verify-evidence-bundle.test.mjs facet/verify-evidence-bundle-route.test.mjs facet/evidence-route.test.mjs` | 14/14 pass |

## Scenarios

### ui-flow — 手机界面：长录音、暂停实时转写、AI 纪要、选/建话题送入

- result: **pass**
- evidenceMode: **mixed** — 界面来自真实 Expo Web 导出包，用 Chrome 390×844 + 假麦克风真实点击；本轮 /api/** 由 page.route 本地 mock（不调用真实后端与模型），后端链路由 http-e2e 场景单独实测。
- expected: 四个阶段在手机尺寸界面可见，最终送入话题请求体包含编辑后的纪要、confirm=true 和所选 roomId
- actual: Chrome 真实渲染 4 张截图；zhiyu-room 请求体 roomId=zy_aaaaaaaaaaaaaaa1，confirm=true，minutesMarkdown 为编辑后的 Markdown；HTTP 200 由本地 mock 返回
- steps:
  1. 打开 /work，进入「长录音」录音面板（390×844 视口，Chrome headless + 假麦克风）
  1. 点击开始录音，1.6s 后点击暂停，实时转写区出现「我们今天确认付款周期改为三十天」
  1. 继续录音 1.5s 后点击停止并整理，界面渲染 AI 纪要（概要/要点/决议/待办/待跟进）
  1. 点击编辑纪要，把 Markdown 改为人工确认版
  1. 打开送入话题面板，列出「合同评审话题」并选中
  1. 点击发送，界面显示「已送入话题」；请求体携带 roomId、confirm=true 与编辑后的 minutesMarkdown
- artifacts:
  - `shots/01-暂停并实时转写.png` (screenshot, 22396 bytes, sha256 `8d6835c5526f…`, customer) — 暂停态：计时 00:01，实时转写显示「我们今天确认付款周期改为三十天」
  - `shots/02-AI纪要结果.png` (screenshot, 48128 bytes, sha256 `eacef399e081…`, customer) — AI 纪要结果：概要、要点、决议、待办与待跟进，可编辑或重新生成，底部可送入话题
  - `shots/03-选择话题.png` (screenshot, 44540 bytes, sha256 `60916c93edfc…`, customer) — 编辑后的纪要与话题选择面板：可选「合同评审话题」、搜索或新建话题
  - `shots/04-已送入话题.png` (screenshot, 32365 bytes, sha256 `80452fb31de2…`, customer) — 送入成功：「纪要和转写已写入『合同评审话题』」，提供打开话题与再录一段
  - `traces/ui-browser-run.txt` (trace, 1413 bytes, sha256 `cd477573af35…`, internal) — 内部：Chrome 界面复现完整 stdout（6 个阶段 + API 调用序列 + 送入请求体）
  - `traces/zhiyu-room-request.json` (trace, 171 bytes, sha256 `1c873565d517…`, internal) — 内部：送入话题请求体（roomId / confirm / 编辑后的 minutesMarkdown）
  - `repro/recording-minutes-ui-e2e.mjs` (other, 10923 bytes, sha256 `8e67bda361d9…`, internal) — 内部：界面复现脚本（Playwright + mock route + 假麦克风）

### http-e2e — 后端 HTTP 端到端：纪要生成/缓存/重生成 + 纪要进话题幂等

- result: **pass**
- evidenceMode: **mock** — 真实平台 voice 路由与真实 zhiyu gateway capture-ingest；LLM 调用走测试进程内 OpenAI 兼容 mock lane，音频转写文本为测试夹具，不覆盖真实模型质量。
- expected: 三条 HTTP E2E 用例全部通过，纪要落库、入话题顺序、幂等与重试语义成立
- actual: 3/3 pass（约 7.7s），trace 见 traces/http-e2e.txt
- steps:
  1. 在测试进程内启动真实平台 voice 路由与 zhiyu gateway（临时数据目录）
  1. POST /api/voice/captures/:id/minutes 调用 OpenAI 兼容 mock lane，生成并持久化结构化纪要；重复请求命中缓存，regenerate 重新生成
  1. POST /api/voice/captures/:id/zhiyu-room：纪要消息先于转写全文落话题，占固定记录者席位
  1. 重复送入幂等；编辑后的 minutesMarkdown 覆盖优先；转写先落时纪要重试只补纪要
  1. 校验 owner 隔离与 capture 必须 finished 的权限/状态门
- artifacts:
  - `traces/http-e2e.txt` (trace, 3457 bytes, sha256 `5a318cdea6d5…`, internal) — 内部：后端 HTTP E2E 输出（3 条用例通过 + 迁移日志）

### checks — 单测、typecheck 与证据工具回归

- result: **pass**
- evidenceMode: **real**
- expected: 全部命令退出码为 0，无失败用例
- actual: 11/11、3/3、typecheck exit 0、163/163、14/14 全部通过
- steps:
  1. 运行 voice-capture-minutes 单测（11 项）与 capture-ingest-minutes 单测（3 项）
  1. 运行 App typecheck 与 App 单测（163 项）
  1. 运行 verify-evidence-bundle 单测、客户视图路由测试与既有 /api/tide/evidence 回归（14 项）
- artifacts:
  - `traces/checks.txt` (trace, 25813 bytes, sha256 `d6ae6590975f…`, internal) — 内部：五组命令的真实输出与退出码

## Customer view

- title: 手机录音：实时转写、AI 纪要，一键送入话题
- scenarios: ui-flow
- projection: `customer-view.json` / `customer-view.html`

## Redactions

- 截图来自本地测试导出包；界面不显示邮箱、令牌、内部路径或真实会议内容，会议文案为验收夹具。
- traces/ 与 repro/ 仅内部可见：包含浏览器调用日志、送入请求体、命令输出与复现脚本，不进入客户投影。
- commit、changeId 与内部步骤只保留在清单中，不进入客户投影。

## Reproduce

```sh
node scripts/verify-evidence-bundle.mjs validate docs/verify-evidence-bundles/zhiyu-mobile-recording-minutes-20261226/bundle.json
node scripts/verify-evidence-bundle.mjs build --spec docs/verify-evidence-bundles/zhiyu-mobile-recording-minutes-20261226/spec.json --out docs/verify-evidence-bundles/zhiyu-mobile-recording-minutes-20261226
node scripts/verify-evidence-bundle-smoke.mjs --root docs/verify-evidence-bundles --path zhiyu-mobile-recording-minutes-20261226/bundle.json
node --test scripts/test-voice-capture-minutes-e2e.mjs
APP_DIST=/tmp/zhiyu-app-web-export SHOT_DIR=/tmp/zhiyu-repro-shots node docs/verify-evidence-bundles/zhiyu-mobile-recording-minutes-20261226/repro/recording-minutes-ui-e2e.mjs
```

界面复现需要 Expo Web 导出包（(cd app && npx expo export --platform web --output-dir /tmp/zhiyu-app-web-export)）、Playwright 与 Chrome；界面脚本内 /api/** 为 mock，不能替代 http-e2e 后端验证；静态服务下 WebSocket 握手日志错误不影响结果。
