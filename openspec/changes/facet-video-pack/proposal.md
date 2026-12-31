---
stories: [us-jc-facet-video-pack]
---

# facet-video-pack — 视频任务经 FACET content/video pack 统一派发与验收

## Stories

- `us-jc-facet-video-pack` — 把视频生成/内容制作任务登记为 FACET 任务卡（`card.source.facet.dispatchPack=content`），由 FACET 派发内核用 content-producer 执行，收敛只认落盘产物与 video job 完成态（`product-blueprints/video-creation.yaml`）

## 为什么

Tide 是编程 pack，用四项编程门禁；视频/内容制作任务若混用编程门禁会被误判，另起一套队列又会丢掉 FACET 的槽位、租约、心跳、结算与台账。`server/content-pack.js` 已把 content/video pack 注册到通用派发内核 `packages/facet-runtime/src/dispatch.js`，并由 `server/content-pack.test.js` 5/5 覆盖验收；但 `us-jc-facet-video-pack` 一直没有 change 载体与验证绑定，也没挂进 blueprint。

## 做什么

1. **pack 注册**：`server/content-pack.js` 导出 `contentPack`/`createContentPack`，默认 agent `content-producer`，别名 `video`/`content-production`/`video-creation`；gate 检查 `CONTENT_GATE_CHECKS = ["artifact-exists","video-job-completed"]`。
2. **A1 收敛与结算**：`contentDeliverableObservation` 真读盘 stat artifact（或已完成 job 的 asset.file_path）且要求 bytes>0；gate `artifact-exists=pass`，带已完成 `videoJobId` 时 `video-job-completed=pass`、未挂 job 为 `not_applicable` → `dispatchTask` 落 done。
3. **A2 负例**：`videoJobId` 对应 job 仍 running → 收敛 `not_converged/video_job_running`，任务保持 ready 不落 done；GATE 时 artifact 缺失/为空 → `artifact-exists=fail`、verdict=block、任务落 blocked。
4. **本 change 的收口**：把已有实现与验证测试正式挂到 `us-jc-facet-video-pack`（blueprint video-creation v17 + 2 条 real 绑定）。

## 验收

- `node --test server/content-pack.test.js` 5/5 绿（含真盘 artifact、真 SQLite 台账、VideoGenerationJobQueue 真队列）。
