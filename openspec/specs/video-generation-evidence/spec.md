# video-generation-evidence Specification

## Purpose

锁定 `us-vg-declarative-cut`（声明式分镜与字幕，改一处重渲染）故事的场景判据与双侧登记：只改一条字幕文案重渲染仅该字幕覆盖帧变化、其余帧 AVI 字节一致（A1）；声明引用缺失字体/素材时具名定位到声明行且不产出半渲染成片（A2）。

## Requirements

### Requirement: 声明式分镜/字幕/动效工程改一处字幕重渲染，仅该处成片变化
`video-generation/v1` 声明工程 SHALL 由 `scripts/video-render.mjs` 渲染为本机 `output.avi`
与 `manifest.json`（场景级 `motionDigest`/`layerDigest`/`captionDigest`，帧级
`baseDigest`/`captionDigest`/`digest`）；只修改一条字幕文案后重渲染 MUST 只改变该字幕覆盖的
帧，其余帧的 AVI 字节与摘要保持一致，所有场景的动效与图层摘要 MUST 保持不变。

#### Scenario: 修改一条字幕文案后重渲染
- **GIVEN** 一份含 3 个场景（各带动效、图片图层与字幕）的 `video-generation/v1` 声明工程
- **WHEN** 运行 `node scripts/test-video-generation-stories.mjs --story us-vg-declarative-cut --scenario A1`（把 scene-b 的一条字幕文案从 `HELLO` 改为 `WORLD` 后用真实 CLI 重渲染）
- **THEN** 退出 0 并输出 `pass us-vg-declarative-cut.A1`；两份成片的 `output.avi` 均可解析为 160×90×9 帧，仅第 4 帧 RGB 字节变化，其余 8 帧字节完全一致，三段场景的 `motionDigest`/`layerDigest` 与未改场景的 `captionDigest` 不变，改动帧的 `baseDigest` 不变而 `captionDigest` 变化

### Requirement: 声明引用缺失资源时明确报缺失资源并定位到声明行，不产出半渲染成片
渲染前的资源预检 SHALL 校验声明中的全部字体与素材引用；引用不存在或未声明的资源时 MUST
以非零退出码明确报 `missing resource(s)` 并把每个缺失资源定位到声明文件的声明行，且 MUST NOT
创建新输出目录、留下 staging 残留或修改已存在的成片与清单。

#### Scenario: 声明引用不存在的字体与素材
- **GIVEN** 一份 `fonts.body` 指向不存在字体文件、`assets.logo` 指向不存在素材文件（且被字幕与图层引用）的声明工程
- **WHEN** 运行 `node scripts/test-video-generation-stories.mjs --story us-vg-declarative-cut --scenario A2`（真实 CLI 渲染，含全新输出目录与已有合法成片两种路径）
- **THEN** 退出 0 并输出 `pass us-vg-declarative-cut.A2`；stderr 含 `missing resource(s)` 且分别定位 `font "body" at project.json:<声明行>` 与 `asset "logo" at project.json:<声明行>`；新输出目录未被创建、目录下无 `.tmp-` 残留；已有成片的 `manifest.json` 与 `output.avi` 字节在失败重渲染后保持不变

#### Scenario: 声明与蓝图双侧登记且声明有效
- **WHEN** 运行 `node scripts/check-story-acceptance-decl.mjs video-generation-story-evidence`
- **THEN** 退出 0，2 条 dotted 场景声明（`us-vg-declarative-cut.A1`、`us-vg-declarative-cut.A2`）valid；`product-blueprints/video-generation.yaml` 的 `us-vg-declarative-cut` 的 `links.changes` 含 `video-generation-story-evidence`，且 status 仍为 ready
