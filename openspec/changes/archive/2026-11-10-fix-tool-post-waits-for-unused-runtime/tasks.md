# Tasks — fix-tool-post-waits-for-unused-runtime

## 1. 定位

- [x] 1.1 复现最小组合
  - 实证：`test-tool-posts` + `test-fleet-runs` 并发 2 → 121s / 122s，每次都挂在
    `cron-runner branch: tool turns route to the tool executor, event model=null`
- [x] 1.2 排除"负载敏感"这一错误归类
  - 实证：**单跑也要 122 秒**（我先前的分诊用 `--test-timeout=90000` 判了绿，但那次是
    用例最终通过、只是耗时吃满——分类错了，这条本身就是白等，不是抖动）
- [x] 1.3 定位到就绪等待
  - 实证：插桩 `process._getActiveResourcesInfo()` 整个挂起期都是 `RES=[]`（只有 stdio socket），
    说明在等一个不会落地的事件；`ctx` 无 `dshBridge` → `undefined !== true` → 进入
    `awaitRuntimeReadyForJob` → `while (!undefined)` 空转到 `RUNTIME_READY_WAIT_MS(120_000)`
- [x] 1.4 同仓既有记载
  - 实证：`scripts/test-fleet-runs.mjs:97` 注释已写明同一坑，靠挂 `dshBridge:{isReady:()=>true}` 绕过

## 2. 修

- [x] 2.1 post-renewal 就绪等待按 target 分流：`tool` / `a2a` 跳过，其余照旧；注释写明
      这两类不碰 dsh 以及实测代价

## 3. 验

- [x] 3.1 `test-tool-posts` 单跑 8/8 绿、1s（原 122s）
- [x] 3.2 原必挂并发组合连跑 2 次：34/34 绿、1–2s
- [x] 3.3 persona/fleet 相邻套件 131/131 绿
- [x] 3.4 `biome check server/cron-runner.js` 无告警
