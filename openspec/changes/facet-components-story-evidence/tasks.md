# 任务：facet-components-story-evidence

- [x] 1.1 facet-components 的 8 条故事 14 个场景写成真实断言探针
  - `scripts/test-facet-components-stories.mjs`：每场景对真文件 / 真命令输出求值（真跑 8 个机检脚本、ajv 真校验 schema 示例、`design-lint --fixture` 真判负例）；未知场景 exit 2、失败 exit 1；未落地能力判红并点名缺口
- [x] 1.2 场景证据声明
  - `openspec/changes/facet-components-story-evidence/acceptance.yaml`：14 条 `command-succeeds`
- [x] 1.3 蓝图双侧登记
  - `product-blueprints/facet-components.yaml`：8 条故事 `links.changes` 追加 `facet-components-story-evidence`

验证：14 条探针逐一实跑有确定结论（6 绿 8 红，红均为真缺口）；红证：临时改坏 `agent-contract-sync.A1` 的版本断言 → 该场景 fail + exit 1，还原即绿；`node scripts/check-story-acceptance-decl.mjs facet-components-story-evidence` exit 0；`openspec validate facet-components-story-evidence --strict` 通过；`npx biome check scripts/test-facet-components-stories.mjs` 0 error。
