---
stories:
  - us-vg-self-hosted-render
---

# Change: video-generation-self-hosted-render-evidence

## Why

`product-blueprints/video-generation.yaml` 的 ready 故事 `us-vg-self-hosted-render`（自有算力渲染，成片可取回）此前只有声明式渲染主线（`us-vg-declarative-cut`），没有涵盖它的场景证据载体：渲染没有时长/算力预算参数，超时或算力不足时没有「渲染未完成」的明确报错与可续跑状态，也没有探针证明渲染过程不触达外部生成服务。

本 change 补齐渲染过程的自托管约束与场景可执行判据，不改故事正文与 ready 状态（不把故事标成 verified）。

## Stories

- `us-vg-self-hosted-render` — 自动化 agent 在自有算力上发起渲染并取回成片；预算耗尽或超时时明确报「渲染未完成」并保留可续跑状态，不交付截断成片。

## What Changes

- `lib/video-generation/render.js` / `avi.js` / `project.js`：
  - `renderProject({ budgetSeconds, maxFrames })` 接受渲染时长预算与算力帧预算；超限时抛 `RenderIncompleteError`（含「渲染未完成」、原因、进度与 stateDir），不发布输出目录；
  - 帧渲染写入 `<outDir>.render-state/output.part.avi`，逐帧追加 `frames.ndjson` 日志，状态文件记录声明/资源摘要；续跑时校验摘要、截断残帧并从日志帧数继续，完成后才原子换入输出目录并清理状态；
  - `AviWriter` 支持从已有帧数追加；`prepareProject` 产出 `inputDigest`；
  - manifest 增加 `render: { mode: "self-hosted", externalServices: [] }`。
- `scripts/video-render.mjs`：新增 `--budget-seconds` / `--max-frames`；未完成 exit 4、stdout 结构化 `status: "incomplete"`、stderr 报「渲染未完成」；成功输出 `status: "completed"` 与 `resumedFrames`。
- `scripts/test-video-generation-stories.mjs`：新增 `us-vg-self-hosted-render.A1`（预算内完成→成片可取回、时长/尺寸符合声明、网络/子进程 guard + 静态 import 图证明零外部调用）与 `.A2`（算力耗尽 + 超时中途停止→报「渲染未完成」、保留状态、无截断成片；同 `--out` 续跑产出与连续渲染字节一致）。
- `scripts/test-video-generation.mjs`：预算/超时/续跑/状态失效/残帧截断/参数校验/CLI exit code 的单测与真实文件断言。
- `product-blueprints/video-generation.yaml`：仅在 `us-vg-self-hosted-render` 登记 `links.changes` 并追加 history v2（status 保持 ready）。
- `docs/video-generation.md`：补自有算力渲染、预算、未完成与续跑说明。

## Non-goals

- 不改 `us-vg-declarative-cut` 的既有场景与判据；
- 不把故事 status 改成 verified（由 Tide gate/verdict 按证据判定）；
- 不引入外部渲染服务或 ffmpeg 依赖。

## Impact

- 代码：`lib/video-generation/render.js`、`avi.js`、`project.js`、`index.js`、`scripts/video-render.mjs`。
- 测试/证据：`scripts/test-video-generation.mjs`、`scripts/test-video-generation-stories.mjs`、`openspec/changes/video-generation-self-hosted-render-evidence/*`。
- 文档/蓝图：`docs/video-generation.md`、`product-blueprints/video-generation.yaml`（links + history v2）。