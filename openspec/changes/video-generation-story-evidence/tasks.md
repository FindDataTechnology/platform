# Tasks

## 1. 故事证据载体

- [x] 1.1 在 `product-blueprints/video-generation.yaml` 为 `us-vg-declarative-cut` 登记 `links.changes: [video-generation-story-evidence]` 并追加蓝图 history v2（不改故事正文、status 保持 ready）
- [x] 1.2 新增 `acceptance.yaml` 与 `specs/video-generation-evidence/spec.md`，以真实可跑命令声明覆盖 `A1` / `A2`
- [x] 1.3 复用已落地的声明式渲染实现（`lib/video-generation/` + `scripts/video-render.mjs`）与场景探针 `scripts/test-video-generation-stories.mjs`（真实 CLI 产 AVI 字节并逐帧核对）

## 2. 验证

- [x] 2.1 复跑 `node scripts/test-video-generation-stories.mjs --story us-vg-declarative-cut --scenario A1` 与 `--scenario A2`，两条均 `pass`
- [x] 2.2 `node --test scripts/test-video-generation.mjs` 全绿（渲染器单测 + A1/A2 单元层判据）
- [x] 2.3 通过 `node scripts/check-story-acceptance-decl.mjs video-generation-story-evidence`

## Workflow follow-up

- 归档时合并 `specs/video-generation-evidence/spec.md` 到 `openspec/specs/video-generation-evidence/spec.md`，并确认 Goal Loop 扫描不再出现 `us-vg-declarative-cut` 缺口；verified 由 Tide 证据链按 gate 结果判定。