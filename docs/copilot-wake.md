# 副驾/对话唤醒延迟（copilot-wake-latency）

## 症状与实测（2026-12-01，prod）

- 冷态发送 → 第一个可见反馈 **21s**：其中 profile 重写 ~6s、dsh 子进程 spawn+initialize **11.7s**（pod 刚滚后曾 50.9s），其余是模型首 token。
- 期间界面**没有任何变化**（用户气泡只在服务器 `user` 回声时渲染）。
- 暖态：开副驾 0.36s、首 token 2.7s、完成 5.2s —— 问题在唤醒，不在 UI 本身。

## 已实现

| 面 | 行为 |
|---|---|
| web 乐观车道 | 发送即渲染用户气泡；服务器回声到达后合并（不重复）；失败保留气泡并标 `failed` |
| 唤醒反馈 | 提交后 300ms 仍未开始 → 「正在唤醒工作区…（Ns）」；首个运行时信号即收敛 |
| 断连排队 | 未连接时发送进入本地队列，连接恢复自动发出；10 分钟 TTL，过期标 `failed` |
| 意图预热 | `POST /api/warm`（202，按 email 30s 去重）；宿主在页面 idle、打开副驾、输入框聚焦三处触发 |
| 滚动后预热 | 网关启动 5s 后对「suspended + on_demand + 有 owner + 6h 内有过流量」的 cell 预热，并发 4、冷却 10 分钟 |
| 唤醒成本 | profile 产物按字节比较跳过未变写入（日志 `reused (unchanged)`）；MCP 预检并发上限 4 |
| 观测 | 日志 `[wake] total=… profile=… spawn+handshake=…`；`[prewarm] warmed x/y`；`[dsh-profile] wrote|reused …` |

## 开关与回滚

- **`/api/warm` 不存在时**（旧网关）：宿主侧 fire-and-forget，404 被吞掉，页面无变化。
- **profile 复用**：`atomicWriteTextIfChanged` 只在字节相同时跳过；要强制重写，删对应产物文件即可（内容变化时永远会写）。
- **滚动后预热**：只在 `cellRegistryDb` 存在时启用；要临时关闭可把 `gateway/index.js` 里 prewarm 的 `setTimeout` 段注释掉（无 env 开关，避免再多一个配置面）。
- **乐观气泡/排队**：纯前端状态，随镜像回滚即消失；服务器协议未改。

## 观测口径

超预算阈值暂定 **15s**（`[wake] total`）。一段时间的 p50/p95 应按 pod 冷/热分组看：pod 刚滚后的第一次唤醒天然更慢（镜像/页缓存冷）。
