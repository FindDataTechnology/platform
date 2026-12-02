# Tasks

## 1. 每 server 启动预算 + 观测（先拿数据）

- [x] 1.1 `dsh-profile.js` 给每条 mcp-client entry 写 `startupTimeoutMs`（默认 1500ms，`MCP_STARTUP_TIMEOUT_MS` 覆盖，单 server 可覆盖）；单测断言每个生成的 entry 都带预算、默认值可配
- [x] 1.2 `server.js` 在唤醒路径累计 `mcp_declared`、`mcp_unreachable`（HTTP 预检）与 `mcp_budget_ms`，进 `[wake]` 行；单测断言两字段存在且为数字
- [x] 1.3 冷启动实测一次：记录握手前后对比（server 数、handshake、mcp_unreachable），把数字写进 change 报告

## 2. 单写

- [x] 2.1 `writeMcpPatch` 提供不落盘的计算模式（entries + 共享集合）；单测断言 dryRun 不写文件
- [x] 2.2 `startCellSatelliteHost` 接受 entries（而非 patch 文件）启动；既有 satellite 测试全绿
- [x] 2.3 `server.js` 启动顺序改为「compute → host → set env → 单次 write」；单测/日志断言一次唤醒只有一次 `wrote`（或一次 `reused`）
- [x] 2.4 冷启动实测：profile 段耗时对比，写进报告

## 3. 静态预热

- [x] 3.1 服务启动后异步读 `web/dist/index.html` 与其引用的入口 JS/CSS；失败仅告警、不阻塞监听；单测覆盖缺失文件与正常文件
- [x] 3.2 冷 pod 首访实测：记录首屏资产 TTFB 与总耗时（预热前后各一次）

## 4. 分级 spike → 决定

- [x] 4.1 spike：同一 cell 上量「核心集 only」与「全量+预算」的握手时间，产出对比数字
- [x] 4.2 若差距 ≥ 8s：实现 `MCP_STARTUP_TIERING=1` 分级（核心集先写、就绪后补挂剩余），并补「补挂完成」观测；否则在 change 里记录「不做」的理由 —— **代码已落（默认需 hot-swap），但上线阻塞**：dsh 0.2.2 的 MCP server-set 不热生效（部署里 `PLATFORM_MCP_HOTSWAP=0` 为此而设），补挂只能靠重启子进程，会打断在途回合。本迭代**不启用**，等 dsh 侧热插拔可用或做「空闲时后台重启」再评估
- [~] 4.3 分级开启时的验收：用户首条消息在核心集就绪后即得到回答；补挂完成后工具面齐全 —— **有理由不做**：4.2 的分级落在本迭代明确不启用（dsh 0.2.2 MCP server-set 不热生效，补挂只能靠重启子进程、打断在途回合），分级路径既不开跑，其验收无从谈起；代码已就绪，等 dsh 热插拔可用或做「空闲时后台重启」再回来启用并验 4.3。

## 5. 回归与文档

- [x] 5.1 既有 MCP/satellite/就绪相关单测全绿；e2e `copilot-wake` 不回归
- [x] 5.2 更新 `docs/copilot-wake.md`：预算、分级开关、单写时序、预热与观测口径（含 `[wake-sub]` 分段与 deferred 卫星）

## 6. 实测跟进（2026-12-01 新发现）

- [x] 6.1 `[wake-sub]` 归因：profile 窗口的 76–79s 是「卫星子进程群冷启动争抢」+「同窗口第二次组合」，不是写文件（热 4ms）。见 `measurements.md`
- [x] 6.2 卫星连接移出关键路径：`start({ awaitSatellites:false })` 先 bind 再连；cell 启动路径据此把卫星启动与 dsh 握手重叠；单测钉住「start 先返回、健康面如实报 up:false」
- [x] 6.3 复测：同一 cell 冷唤醒的 `[wake] total/profile` 与卫星 `up in` 时间，确认重叠生效

## 7. 部署面与并发（2026-12-01 实测追加）

- [x] 7.1 pod `limits.cpu` 1 -> 4：1 核下 4 个 cell 同时唤醒把 profile 拉到 93–98s（热态同路径 4ms），4 核后 42-server cell 141.2s -> 60.1s
- [x] 7.2 `gateway/prewarm.js` 并发默认 4 -> 2（`PREWARM_CONCURRENCY` 可覆盖）：滚动后同时预热所有 cell 是最坏的冷缓存时刻
- [x] 7.3 `llm-guard` 前移：模型路由解析与 10s 车道探测在 LLM profile 写完后立即开跑，与 mcp-compose/mcp-write/skills/presets 并行；实测 guard 20–26s 被完全重叠，profile 37.1s，真机 42-server 冷唤醒 21s 出倒计时结束、30s 出答案
- [~] 7.4 组合复用（未做）：`mcp-compose`+`mcp-write` 同一份组合算两次（~18s）。需把 `dsh-profile.js` 写入尾段抽成可复用函数；两次试做均切坏文件（已恢复），收益 ~8s、回归面全员 MCP patch，单独一程 —— 可选性能优化（~8s，组合复用），两次试做切坏文件已恢复，单列一程未做——不阻塞本 change 收尾
- [x] 7.5 顺手修复：`writeMcpPatch` 的 `composedEntries` 取在 bench 行丢弃之后导致成员补丁丢 bench 工具（CI unit shard 3 红）；`test-lint-changed-source` 的干净范围依赖 `--skip=20` 历史（公开仓 CI 红）
