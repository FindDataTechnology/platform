# 运行态 Tide 看板发布校验采样：ci-52673391903（2026-12-30）

## 一句话

在本机 Mac 真实的 `http://127.0.0.1:3155` Facet 看板上，用 `scripts/tide-verification-live-board.mjs publish/verify` 把已通过 verify 的真实迭代 `ci-52673391903` 发布到真实证据根 `/Users/chengsishi/.facet/evidence`；看板列表、详情、截图与录屏全部通过真实 HTTP 校验，客户视图展示全部 6 个绑定场景（5 个非视觉场景零附件 + 1 个视觉场景 2 个附件）。

## 采样环境与时间

- 机器：本机 Mac（macOS，环境 `client:582478:3717872142826505`）。
- 时间：2026-12-30T06:16:42.585Z（本地 14:16:42）发布；`verify` 采样 `2026-12-30T06:16:43.344Z`（本地 14:16:43）。
- 仓库工作树：`/Users/chengsishi/.facet/sprint/sprint-1798608600259/workbenches/pkt-003`（分支 `sprint/sprint-1798608600259/pkt-003`，基线 `4dd3fc60546cf2a326196f48e1015d45b309b970` + pkt-003 改动）。
- 真实看板端口：`127.0.0.1:3155`；证据根：`FACET_EVIDENCE_DIR=/Users/chengsishi/.facet/evidence`。
- 服务进程说明：采样时先用 `launchctl bootout gui/$(id -u)/cloud.finddata.facet-broker` 停掉旧 launchd broker（当时 `~/.facet/runtime/current` 为旧 release `f74d8485...`，缺少本包新增的列表字段），确认 3155 释放后，以同一 plist 环境变量运行 pkt-003 工作树的 `node facet/index.js`（日志 `/tmp/facet-pkt003-3155.log`）监听真实 3155；采样结束后已停止临时进程并 `launchctl bootstrap ... cloud.finddata.facet-broker.plist` 恢复原 launchd broker。恢复后的旧 release 已能看到该 bundle（`count=1 skipped=0`，媒体 200），但列表 `customerVisible` 字段要等最终 release 落 main 并由 runtime sync/activate 后自动生效。

## 执行命令

```bash
cd /Users/chengsishi/.facet/sprint/sprint-1798608600259/workbenches/pkt-003
node scripts/tide-verification-live-board.mjs publish \
  --iteration ci-52673391903 \
  --workspace "$PWD" \
  --evidence-root /Users/chengsishi/.facet/evidence \
  --base-url http://127.0.0.1:3155 \
  --json
```

退出码 `0`，输出摘要（完整 JSON 保存在 `/tmp/live-board-publish.json`）：

- `ok=true`, `action=publish`, `iterationId=ci-52673391903`
- `bundleId=tide-iteration-ci-52673391903`
- `sourceDir=.../verification/iterations/ci-52673391903`
- `destDir=/Users/chengsishi/.facet/evidence/tide-verification-ci-52673391903`
- `relativePath=tide-verification-ci-52673391903/bundle.json`
- `files=15`, `bytes=354928`
- `digest=b4dc305d39e16519f3c177d9ebbc893a9601c2b4b46e803c2b24f24564de8e2a`
- `sourceUnchanged=true`, `replaced=false`, `idempotent=false`
- `publishedAt=2026-12-30T06:16:42.585Z`
- `expected={scenarioCount:6, artifactCount:2}`

## 真实 HTTP 校验结果

`verify` 通过真实运行服务读取，退出码 `0`（完整结果见 `/tmp/live-board-publish.json` 的 `verification` 字段与 `/tmp/live-board-list.json`、`/tmp/live-board-detail.json`）：

| 检查 | 请求 | 实际结果 |
| --- | --- | --- |
| 证据列表 | `GET http://127.0.0.1:3155/api/tide/evidence-bundles` | HTTP 200，`ok=true`，`count=1`，`skipped=0`，`sampledAt=1798611403332` |
| 列表项 | 同上 `bundles[0]` | `path=tide-verification-ci-52673391903/bundle.json`，`bundleId=tide-iteration-ci-52673391903`，`verdict=pass`，`customerVisible=true`，`scenarioCount=6`，`artifactCount=2` |
| 详情 | `GET /api/tide/evidence-bundle?path=tide-verification-ci-52673391903%2Fbundle.json` | HTTP 200，`ok=true`，`bundle.scenarios=6`、`bundle.artifacts=2`，`customerView.scenarios` 共 6 个且全部 `pass` |
| 截图 | `GET /api/tide/evidence?path=tide-verification-ci-52673391903%2Fartifacts%2Fverification-loop-browser%2F01-screenshot.png` | HTTP 200，`content-type=image/png`，`121441` 字节（与清单一致） |
| 录屏 | `GET /api/tide/evidence?path=tide-verification-ci-52673391903%2Fartifacts%2Fverification-loop-browser%2F02-video.webm` | HTTP 200，`content-type=video/webm`，`141585` 字节（与清单一致） |

详情中 `customerView.scenarios` 的 6 个场景与测试选择器：

| 场景 id | 结果 | evidenceMode | 客户附件 | testSelectors |
| --- | --- | --- | --- | --- |
| `evidence-bundle-validation` | pass | mock | 0 | `node:lib/verify-evidence-bundle.test.mjs` |
| `evidence-bundle-customer-board-api` | pass | mock | 0 | `node:facet/verify-evidence-bundle-route.test.mjs` |
| `sprint-central-verify-ci-lease` | pass | mock | 0 | `node:test/sprint-central-verify.test.mjs` |
| `verification-loop-core` | pass | mock | 0 | `node:lib/tide-verification.test.mjs` |
| `verification-loop-route` | pass | mock | 0 | `node:facet/tide-verification-route.test.mjs` |
| `verification-loop-browser` | pass | mock | 2（截图 + 录屏） | `playwright:e2e/tide-verification-evidence.spec.js#~Tide 看板客户证据页展示迭代验证证据` |

5 个非视觉场景在客户视图中保留通过状态、`expected/actual/evidenceMode/note/testSelectors`，`artifacts: []`，不把内部 TAP/log 泄露为客户附件；视觉场景仅展示 2 个客户可见媒体附件，`bundle.json` 与看板计数均为 6 场景 / 2 附件。

## 迭代来源与重投影说明

- 源迭代 `verification/iterations/ci-52673391903` 来自真实公开 CI run `52673391903`（GitHub Actions，commit `9ea3b04e8b06ff5a84baa2f334271e3a7f3c1b39`，结论 `success`；`https://github.com/FindDataTechnology/platform/actions/runs/52673391903`）。
- 该迭代原始测试结果与 2 个客户附件（截图 121441 字节、录屏 141585 字节）未改动，附件 sha256 与字节数保持原值。
- 按本包新的客户投影规则（A1），仅重建了派生客户视图相关文件：`bundle-spec.json` 为 6 个场景补充 `testSelectors`，`customerView.visible=true` 且 `scenarioIds/scenarios` 覆盖全部 6 个通过绑定场景；随后重建 `bundle.json / customer-view.json / customer-view.html / summary.md`，并把 `import-receipt.json` 的 `bundle.sha256` 更新为新 bundle 实际哈希 `d361432ab21239d634483833874d9d22b13a4ae2bf7945c449f44057e85dc661`（保留原 commit/run/importedAt 元数据）。
- 重建后仓内校验：`node scripts/tide-verification.mjs verify --iteration-dir verification/iterations/ci-52673391903` 返回 `ok=true, errors=[], verdict=pass`，6/6 场景通过。以上结果均为实际命令输出，未伪造。