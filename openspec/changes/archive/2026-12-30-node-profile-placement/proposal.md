---
stories: [us-wxr-node-placement]
domain: facet
---

# Proposal：节点画像与按画像放置（node-profile-placement）

## 背景

万星运行时（wanxing-runtime）的 fleet work 调度此前只按 `capabilities` / `projects` /
`node` 过滤，节点没有上报硬件与操作系统画像，卡片也无法声明资源诉求。结果是声明
`gpu=1` 的 work 仍可能落到没有 GPU 的节点上，直到执行失败才被发现。蓝图故事
`us-wxr-node-placement` 在该 change 上登记却长期没有对应 change 目录与场景判据。

## 范围

- `packages/facet-kernel/src/work.js`：节点心跳上报 `profile`（cpu 核数 / mem GiB /
  disk GiB / gpu 数量 / os）并由画像派生 `labels` 字符串映射（随既有 `work_nodes.json`
  落库，无需 DDL）；卡片用 `requires.resources` 声明资源诉求（数值字段 >= 匹配、os
  精确匹配，未知字段/负值/空请求 fail-closed）；fleet 节点放置判定在既有 `dispatch()`
  之后增加画像匹配，不匹配时保持 `pending`（queued）并在 tick skipped 返回
  `no_matching_node` + `{node, labels, unmatched}`；领取执行的 `run` 事件记录 `node`
  与 `labels`。未传画像的节点自动探测本机 cpu/mem/disk/os，gpu 保守默认 0。
- `facet/cli/work-commands.mjs`：`facet work --node-profile '<json>'`（env
  `FACET_WORK_NODE_PROFILE`）上报节点画像，`nodes` 输出包含 `profile` / `labels`；
  `up` 启动事件带画像。
- `test/facet-work-node-placement.test.mjs`：真跑 work 内核（内存账本 + 多节点引擎）
  覆盖 A1/A2 与阈值/os/未上报字段/非法声明/本地引擎兼容/主机自动画像。
- `scripts/test-wanxing-runtime-stories.mjs`：登记 `us-wxr-node-placement.A1/A2`
  可复跑判据（执行上述测试文件的同名用例）。
- `docs/facet-work-nodes.md`：补充节点画像与按画像放置的字段、CLI 用法与语义说明。
- `openspec/changes/node-profile-placement/`：本 change 的 proposal / acceptance /
  spec delta / tasks。

## 不在本 change 范围

- 不改 `product-blueprints/wanxing-runtime.yaml`（故事状态由 Tide 结算）；不归档本 change。
- 不做 GPU 型号/型号偏好、配额抢占、跨节点重调度策略；`labels` 只由画像派生，不接受
  自定义标签选择器。
- 不做旧节点（未升级 bundle）的兼容拦截：共享账本内旧节点仍需同步升级，否则其旧代码
  不认识 `requires.resources`（与 requires.project 同样的升级前提）。

## Stories

- `us-wxr-node-placement`

## 验收目标

两条 Given/When/Then 由 `acceptance.yaml` 以 `command-succeeds` 绑定到
`node scripts/test-wanxing-runtime-stories.mjs --story us-wxr-node-placement --scenario A1|A2`；
判据真跑 work 内核：A1 保持 queued 并给出无匹配原因，A2 匹配节点领取执行且 run 事件
记录 node/labels。
