# Tasks

## 0. 现状对账（2026-12-02，以 gitee/main 为准）

gitee/main 已有：`startupTimeoutMs`（E1 主体）、`static-warm`（E3）、`[wake]`/`[wake-sub]` 分段、dry-run→host→最终 write 的单写时序（E2 主体）、乐观气泡/待发队列（C1 主体）、`/api/warm`（C3）、滚动后预热（C4）。本文件的后续任务只补 trunk 没有的部分；不要把已实现项当新工作重做。**prod 实测**（详见 proposal）：profile 35–47s，其中 llm-guard 23–30s、compose/write 7–10s（并发放大），握手 10–13s。

## 1. E1 — 每 server 启动预算（治尾）

- [x] 1.1 `dsh-profile.js` `toMcpClientEntry` 写 `startupTimeoutMs`（默认 3000，env `MCP_STARTUP_TIMEOUT_MS`；显式关闭时不写字段，保持 byte-identical）。负例自证：env 关闭时生成的 entry 与改动前逐字节一致。
- [x] 1.2 单测：`MCP_STARTUP_TIMEOUT_MS` 生效写入 / 关闭不写 两例，断言 entry config 形状。
- [ ] 1.3 超时 server 的诊断可见：状态/日志带「启动超时」原因（依赖 dsh-mcp-client 既有 warn 路径；确认可读到）。

## 2. E3 — 壳资产预热

- [x] 2.1 boot 完成后读取 `web/dist` 入口引用的哈希资产（server.js 内，best-effort，失败只告警）。
- [x] 2.2 单测/自检：预热函数在 dist 存在时读全部 hash 引用、dist 缺失时只告警不抛。

## 3. C5 — 唤醒分段可观测（先于 C 系列上线）

- [ ] 3.1 `[wake]` 分段日志加 `profile/spawn/handshake/mcp_ready_ms/mcp_timeout_count/first_token`。
- [ ] 3.2 **先量 E2 收益**：用 3.1 的 `profile=` 拆分确认 profile 8.8s 的真实构成（双写占多少），据此决定 E2 是否照做及收益表述（见 design D3）。
- [ ] 3.3 健康面暴露唤醒分段最近值与分位（复用既有健康面形状）。

## 4. E2 — boot 双写合一（依 3.2 结论执行）

- [ ] 4.1 拆分时序：先写 `mcp.shared.json` → 起 satellite host → 只写一次最终 patch（含 `MCP_SATELLITE_HOST_URL`）；`server.js:1056/:1074` 合一。
- [ ] 4.2 回归：host 读到的 `mcp.shared.json` 与改动前一致；最终 patch 内容与改动前一致；覆盖「TASK_WORKER_MAX=0 跳过 host」路径。
- [ ] 4.3 对照 3.2：记录改动前后 profile 段耗时差（有则写，无则如实说「无显著」）。

## 5. C1 — 乐观对话 + 唤醒中反馈

- [x] 5.1 **先去重单测（防返工）**：`chat-store.ts` 乐观 turn 与回声对齐——同内容同序号、乱序到达、断连重发 三例，先红后绿。
- [x] 5.2 发送即本地渲染用户气泡 + 「正在唤醒工作区（已等 Ns）」状态条；回声整替本地项。
- [x] 5.3 显式错误（agent busy/初始化中）时乐观项丢弃、文本回填 composer（不伪装成功、不丢文字）。
- [ ] 5.4 e2e：冷态发送即见气泡；回声到达不重复；断连时失败态可见。

## 6. C3 — 意图预热

- [x] 6.1 网关 `ensure` 预热端点（fire-and-forget，幂等）。
- [x] 6.2 客户端壳加载即发一次 `ensure`（模块级 once 去重，随后的副驾打开/聚焦为 no-op）；失败静默。
- [ ] 6.3 e2e：打开副驾即触发 ensure；ensure 失败不影响后续发送。

## 7. C2 — 断连排队发送

- [ ] 7.1 `chat-store.ts` 待发队列：连接未就绪时入队、就绪后按序发出；过期/失败处理。
- [ ] 7.2 e2e：断连发送进队列、可见待发态；连上后自动发出。

## 8. C4 — 滚动后预热

- [ ] 8.1 网关在滚动完成触发一轮对带 `ownerEmail` 活跃 cell 的异步预唤醒；跳过无 ownerEmail。
- [ ] 8.2 不阻塞网关就绪判定；单测：筛选逻辑（有/无 ownerEmail 两例）。

## 9. 收口

- [ ] 9.1 tiering 上游需求：`docs/` 挂账 + 上游 issue 记录（design D1），不写实现。
- [x] 9.2 归档两份被合并的 0% 提案 `copilot-cold-boot`、`copilot-wake-latency`（内容已并入本 change），避免三份漂移。（2026-12-02 已归档）
- [ ] 9.3 出片后 prod ego 验收：冷态首句「立即有反馈」；`[wake]` 分段可读；`mcp_timeout_count` 真实。
- [ ] 9.4 全量校验交 CI；本地只跑受影响单文件做红绿对照。

## 10. B1 — llm-guard 结果缓存（最大单项）

- [ ] 10.1 结果落 cell 数据目录（如 `guard-cache.json`，原子写）：键 `(provider, baseUrl, modelId, sha256(apiKey))`，值 `{status, at}`；TTL `LLM_GUARD_CACHE_SECS`（默认 1800）。
- [ ] 10.2 只缓存 `serving`；`unauthorized`/`network_error`/`timeout` 不缓存。
- [ ] 10.3 单测：命中跳过 fetch、过期重探、apiKey 变化失效、暗结果不缓存 四例。
- [ ] 10.4 prod 验收：同配置冷重启样本里 `[wake-sub] llm-guard` ≈ 0ms；配置变更样本仍真实 probe。

## 11. B2 — guard 总预算

- [ ] 11.1 `guardDefaultLane` 接受整轮预算 `LLM_GUARD_TOTAL_BUDGET_MS`（默认 6000），每个 probe 用剩余预算；耗尽即返回 inconclusive 并保留默认。
- [ ] 11.2 修正 `server.js` 注释「Bounded 10s」为真实契约；日志带 `probe=… budget_left=…`。
- [ ] 11.3 单测：4 个候选全超时场景总耗时 ≤ 总预算 + 容差；暗默认 + 无 fallback 返回 `kept`。

## 12. B3 — compose 结果复用

- [ ] 12.1 把 dry-run compose 的 entries/shared 集合传给最终 `writeMcpPatch`，只补 host URL/环境差异；同 boot 内同快照，不跨请求复用。
- [ ] 12.2 回归：最终 `mcp.patch.yml` 与改动前逐字节一致；`tool-description.json` 只生成一次（日志计数）。
- [ ] 12.3 prod 验收：并发冷启样本 `mcp-compose + mcp-write` 合计下降 ≥40%。

## 13. B4 — 预热节流

- [ ] 13.1 `gateway/prewarm.js` 加启动抖动 `PREWARM_JITTER_MS`（默认 15000），并让同 pod 冷启重活串行。
- [ ] 13.2 单测：抖动落在区间、串行不并发、cooldown/ownerEmail 筛选不回归。
- [ ] 13.3 prod 验收：滚片后多 cell 同时冷启不再出现 profile >30s 的样本（连续 3 次滚动取数）。
