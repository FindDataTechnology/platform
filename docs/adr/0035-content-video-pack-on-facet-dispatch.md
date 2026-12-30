# ADR-0035: 内容/视频 pack 接入 FACET 派发内核，并支持按任务卡选择 pack

日期: 2026-12-30
状态: 已接受（迭代 2，承接 ADR-0034）

## 背景

ADR-0034 把通用派发生命周期收进 FACET，并让 Tide 作为第一个 coding pack 注册；
但当时只有 Tide 一个真实适配器，内核验证依赖测试用的 `content-demo`，FACET 可见面
也只有只读观测，无法证明「视频/内容任务真的能不走 Tide 编程门禁而共用同一内核」。

本轮把第二个真实领域 pack 落下来，并补上按任务卡选择执行 pack 的能力。

## 裁决

1. **新增真实 content/video pack**：`server/content-pack.js` 导出并自注册
   `contentPack`（id `content`，别名 `video` / `content-production` /
   `video-creation`，默认 agent `content-producer`）。它只拥有内容领域语义：
   prompt/续跑（带入 artifactPath 或 videoJobId）、产物探测（产物文件存在且非空；
   可选校验 `lib/video-creation-job-queue.js` 的 job 状态）、收敛判定与内容门禁。
2. **内容门禁是 pack 自己的检查项**：`CONTENT_GATE_CHECKS =
   ["artifact-exists", "video-job-completed"]`。无 video job 的直出任务在
   `video-job-completed` 上诚实记为 `not_applicable`，不伪造 pass；产物缺失时
   `artifact-exists` 为 fail，门禁 block，台账落 blocked；job 仍 running 时
   收敛不通过并保持 ready。
3. **按任务卡选择 pack**：任务卡可用 `card.source.facet.dispatchPack` 声明
   派发适配器 id/别名；`dispatchTask` 在调用方未显式传 `pack` 时读取该声明，
   显式 `pack` 参数优先。`dispatchOffered` 因而可以在同一 wave 内把不同卡
   路由给不同 pack，无需每张卡单独调用。
4. **可见面**：FACET 组合根（`facet/index.js`）加载 content pack；
   `GET /api/facet/dispatch/packs` 同时列出 `tide` 与 `content`，并补充返回
   每个 pack 的 `gateChecks`。

## 直接后果

- 新文件：`server/content-pack.js`、`server/content-pack.test.js`。
- `packages/facet-runtime/src/dispatch.js` 新增 `dispatchPackIdOf(task)` 并在
  `dispatchTask` 中按卡解析 pack（不引入任何 Tide 依赖）。
- `facet/dispatch-kernel-routes.js` 的 pack 摘要新增 `gateChecks`。
- 验收：`server/content-pack.test.js`（直出产物 / 已完成视频 job / running job /
  产物缺失 block）、`packages/facet-runtime/src/dispatch.test.mjs`（混合卡路由、
  显式参数覆盖）、`facet/dispatch-kernel-routes.test.mjs`（两真实 pack 同在可见面）。
- 蓝图：`facet-core.yaml` v42 新增 `us-facet-content-video-pack`（ac-fdk-3/4）；
  `video-creation.yaml` v10 新增 `us-jc-facet-video-pack`（acc-jc-fp-1/2）。

## 非目标

- 不把渲染引擎搬进 FACET；本 pack 只定义派发语义与门禁，具体渲染由 runner /
  现有视频生成管线执行并落盘产物。
- 不改变 Tide 编程门禁与 `server/tide-dispatch.js` 兼容面。
