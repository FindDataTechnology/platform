# 存量项目 Tide 化审计报告

生成时间：2026-12-31T01:09:01.542Z
接入等级：`L4-tide-native`（100% 门禁通过）

## 门禁状态

| 门禁 | 状态 | 说明 |
| --- | --- | --- |
| 蓝图基线（product-blueprints） | PASS | 65 个蓝图 / 739 条故事 / 1669 个验收场景 |
| 验证绑定清单（verification/verification.yaml） | PASS | 存在，41 条 binding |
| 存量测试已绑定蓝图场景 | PASS | 29/739 故事、41/1669 场景已绑定（38 node / 3 playwright） |
| CI 固定运行绑定测试并产出证据 | PASS | 已在 28 个 workflow 接入 validate + run-node + evidence job |
| 用户可见界面的视觉证据 | PASS | 3 条 visual 绑定 / 3 条 playwright 绑定（检测到 83 个 UI 文件） |
| 可验证性机检门禁（check-verifiability） | PASS | scripts/check-verifiability.mjs 存在且已接入 CI |
| OpenSpec 变更/规格工作流 | PASS | openspec/ 已存在（规格 0，change 7） |
| 证据迭代可被 Tide 看板消费 | PASS | verification/iterations 已存在（2 个迭代） |
| Tide 流程文档与随包指南 | PASS | 已发现 docs/tide/development-philosophy.md, docs/tide/adoption.md, docs/development-flows.md, packs/tide-guide/manifest.json |

## 盘点

- 扫描文件：20000
- 蓝图：65 文件 / 739 故事 / 1669 场景
- 验证清单：41 条 binding（已绑定 29/739 故事、41/1669 场景）
- UI 面：83 个文件；visual bindings=3
- 候选测试：1326（js:358, mjs:968）
- CI workflow：.github/workflows/agent-device.yml, .github/workflows/app-build.yml, .github/workflows/app-e2e.yml, .github/workflows/chat-kit-publish.yml, .github/workflows/ci.yml, .github/workflows/desktop-update-e2e.yml, .github/workflows/e2e-evidence.yml, .github/workflows/e2e-raw-evidence.yml, .github/workflows/facet-cli-publish.yml, .github/workflows/facet-components-publish.yml, .github/workflows/facet-image.yml, .github/workflows/facet-own-repo-mirror.yml, .github/workflows/facet-tokens-publish.yml, .github/workflows/harness-verify.yml, .github/workflows/image-build-check.yml, .github/workflows/image-publish.yml, .github/workflows/image.yml, .github/workflows/ios-macos-lane.yml, .github/workflows/lex-offline-kit-tests.yml, .github/workflows/live-supply-owner-acceptance.yml, .github/workflows/mcp-registry-publish.yml, .github/workflows/miniapp-ci.yml, .github/workflows/mobile-gates.yml, .github/workflows/plaza-refresh.yml, .github/workflows/release.yml, .github/workflows/steward-smoke.yml, .github/workflows/tide-sprint-verify.yml, .github/workflows/win-install-smoke.yml（validate=true, run-node=true, evidence=true, verifiability-gate=true）
- OpenSpec：规格 0 / change 7
- 证据迭代：2 个

## 缺口

无：当前项目已达到 L4-tide-native。
