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

- 已用 `openspec archive video-generation-story-evidence --yes` 归档到 `openspec/changes/archive/2026-12-28-video-generation-story-evidence/`，并把 `specs/video-generation-evidence/spec.md` 合并进 `openspec/specs/video-generation-evidence/spec.md`；故事保持 ready，由 Tide gate/verdict 按证据判定是否 verified。