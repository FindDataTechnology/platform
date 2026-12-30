# Tasks: node-profile-placement

- [x] `packages/facet-kernel/src/work.js`：新增节点画像规范化/派生 labels/主机自动探测，`requires.resources` 规范化 fail-closed，`matchNodeResources()` 纯函数
- [x] `packages/facet-kernel/src/work.js`：heartbeat 节点记录写 `profile` + `labels`；`nodes()` 暴露两者；`nodePlacementVerdict()` 在 `dispatch()` 后校验资源诉求，tick/executeDue 不匹配时返回 `no_matching_node` + `{node, labels, unmatched}` 且任务保持 pending
- [x] `packages/facet-kernel/src/work.js`：settled 与 deferred 两条 `run` 事件追加 `node`/`labels`（仅 fleet 节点引擎；本地引擎形状不变）
- [x] `packages/facet-kernel/src/index.js`：导出 `NODE_PROFILE_FIELDS`、`nodeProfileLabels`、`matchNodeResources`
- [x] `facet/cli/work-commands.mjs`：`--node-profile '<json>'` / env `FACET_WORK_NODE_PROFILE` 传给引擎并校验 JSON 对象；`up` 启动事件带画像；usage 文档更新
- [x] `test/facet-work-node-placement.test.mjs`：真跑 A1/A2 + 阈值/os/unmatched/非法声明与画像 fail-closed/自动画像/本地兼容共 6 条
- [x] `facet/cli/work-commands.test.mjs`：CLI 真跑 `--node-profile` / env 上报、两无 GPU 节点跳过、匹配节点执行、`nodes` 输出画像/labels、真实 sqlite store run 事件 node/labels、坏 JSON USAGE
- [x] `scripts/test-wanxing-runtime-stories.mjs`：登记 `us-wxr-node-placement.A1/A2` 判据
- [x] `docs/facet-work-nodes.md`：补充节点画像与按画像放置的运行手册章节
- [x] `openspec/changes/node-profile-placement/`：proposal.md / acceptance.yaml / specs/node-profile-placement/spec.md / tasks.md

## 收口

- [x] `node --test test/facet-work-node-placement.test.mjs` 6/6 通过
- [x] `node scripts/test-wanxing-runtime-stories.mjs --story us-wxr-node-placement --scenario A1` 与 `A2` 均输出 pass
- [x] `node scripts/check-story-acceptance-decl.mjs node-profile-placement` 通过
