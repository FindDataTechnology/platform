---
lane: fix
stories:
  - us-vg-declarative-cut
---

# Change: video-generation-story-evidence

## Why

`video-generation` 蓝图的 `us-vg-declarative-cut`（声明式分镜与字幕，改一处重渲染）已是
ready，实现与场景探针已经在本仓落地（`lib/video-generation/`、`scripts/video-render.mjs`、
`scripts/test-video-generation-stories.mjs`），但故事没有 `links.changes`，openspec 下也没有
承载它的 change 与 `acceptance.yaml`——Goal Loop 因而持续把它列为 story gap，场景证据链
无法闭合，蓝图无法把它判成 verified。

本 change 只补故事证据载体（双侧登记 + 场景声明 + 规格增量），不改已经生效的渲染行为，
不改故事正文与 ready 状态（不把故事标成 verified）。

## Stories

- `us-vg-declarative-cut` — 声明式分镜与字幕，改一处重渲染（A1 改一条字幕文案重渲染仅该处变化；A2 缺失资源明确报错并定位声明行且不产出半渲染成片）。

## What Changes

- 在 `product-blueprints/video-generation.yaml` 的 `us-vg-declarative-cut` 故事上登记
  `links.changes: [video-generation-story-evidence]`，版本 1→2 并追加 history（status 保持 ready）。
- 新增 change 级 `acceptance.yaml`，以 `command-succeeds` 把 A1 / A2 两条验收场景绑定到
  可复跑的 CLI 探针 `scripts/test-video-generation-stories.mjs`。
- 新增 `tasks.yaml`（tide 计划面）与 `tasks.md`（人可读勾选清单），实现卡与验证卡均复跑
  两条场景探针、声明校验与渲染器单测。
- 新增 `specs/video-generation-evidence/spec.md` 规格增量，锁住 A1/A2 的可观察判据。

## 判据口径

- `A1`：`scripts/test-video-generation-stories.mjs --story us-vg-declarative-cut --scenario A1`
  用真实 CLI 分别渲染基线工程与「只改一条字幕文案」的工程，读取两份 `output.avi` 逐帧还原
  RGB 字节并与 `manifest.json` 摘要互证：仅该字幕覆盖的帧（第 4 帧）变化，其余 8 帧字节完全
  一致，三段场景的 `motionDigest` / `layerDigest` 与未改场景的 `captionDigest` 均不变。
- `A2`：`--scenario A2` 用引用不存在字体/素材的声明调用真实 CLI：stderr 明确报
  `missing resource(s)` 并把字体（第 9 行）与素材（第 12 行）定位到 `project.json` 声明行；
  退出码非 0，新输出目录不被创建、无 staging 残留；已存在的合法成片在失败重渲染后
  `manifest.json` / `output.avi` 字节不变。

## Non-goals

- 不改 `product-blueprints/video-generation.yaml` 中故事正文与 ready 状态（verified 由 Tide 证据链判定）。
- 不新增外部渲染服务依赖；渲染仍在本机算力完成（`output.avi` 为未压缩 rawvideo BGR24）。
- 不为另一条故事 `us-vg-self-hosted-render` 声明证据（不在本包范围）。

## Impact

- 文档：`product-blueprints/video-generation.yaml`、`openspec/changes/video-generation-story-evidence/*`。
- 测试：复用 `scripts/test-video-generation-stories.mjs` 与 `scripts/test-video-generation.mjs`（无新增运行时依赖）。