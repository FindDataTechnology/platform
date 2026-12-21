# 任务：facet-steward-team-story-evidence

- [x] 1.1 facet-steward-team 的 8 条故事 25 个场景写成真实断言探针
  - `scripts/test-facet-steward-team-stories.mjs`：每场景对真实现求值（真模块 / 真种子实化 / 真 CLI a2a 回调），未知场景与失败均 exit≠0
- [x] 1.2 场景证据声明
  - `openspec/changes/facet-steward-team-story-evidence/acceptance.yaml`：25 条 `command-succeeds`

验证：25 条探针逐一实跑全绿；/tmp 副本 sabotage 真实现后同场景判红（`fail …` + exit=1）；`openspec validate facet-steward-team-story-evidence --strict` 通过。
