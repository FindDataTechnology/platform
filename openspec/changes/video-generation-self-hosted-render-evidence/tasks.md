# Tasks

## 1. 自有算力渲染能力

- [x] 1.1 `renderProject` 接受 `budgetSeconds` / `maxFrames`；超限抛 `RenderIncompleteError`（「渲染未完成」），不发布截断成片
- [x] 1.2 `<outDir>.render-state` 保存 partial AVI + 逐帧 journal + 状态文件；同 `--out` 续跑从日志帧数继续，完成后原子换入输出目录并清理状态
- [x] 1.3 `AviWriter` 支持从已有帧数追加；`prepareProject` 计算 `inputDigest`；manifest 增加 `render.mode = self-hosted`
- [x] 1.4 CLI 新增 `--budget-seconds` / `--max-frames`，未完成 exit 4 并输出结构化 incomplete 状态

## 2. 故事证据载体

- [x] 2.1 新增 `acceptance.yaml` 声明 `us-vg-self-hosted-render.A1` / `.A2`
- [x] 2.2 `scripts/test-video-generation-stories.mjs` 新增两场景真实 CLI 探针（含运行期网络/子进程 guard 与静态 import 图扫描）
- [x] 2.3 `product-blueprints/video-generation.yaml` 为 `us-vg-self-hosted-render` 登记 `links.changes: [video-generation-self-hosted-render-evidence]` 并追加 history v2（不改 status）
- [x] 2.4 `docs/video-generation.md` 补自有算力渲染/预算/未完成/续跑说明

## 3. 验证

- [x] 3.1 `node scripts/test-video-generation.mjs`（14/14 pass）
- [x] 3.2 `node scripts/test-video-generation-stories.mjs --story us-vg-self-hosted-render --scenario A1` / `A2`（均 pass）
- [x] 3.3 `node scripts/test-video-generation-stories.mjs --story us-vg-declarative-cut --scenario A1` / `A2`（回归 pass）
- [x] 3.4 `node scripts/check-story-acceptance-decl.mjs video-generation-self-hosted-render-evidence` 与 `node scripts/check-product-blueprint.mjs --strict product-blueprints/video-generation.yaml` 通过

## Workflow follow-up

- 归档时合并本 change 的 spec 到 `openspec/specs/`，由 Tide gate/verdict 按场景证据判定故事状态。