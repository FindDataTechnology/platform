# 移动端派活架构：Happy 研究 + 壹座/FACET 落脚

> 2026-12-09。为 `split-mobile-chat-and-work-modes` + `facet-mobile-dispatch` 两条 change 的设计依据。
> 一手来源：github.com/slopus/happy（25k★，MIT）docs/{backend-architecture,realtime-sync-and-rpc,multi-process,protocol,api,encryption,cli-architecture,session-protocol-claude,user-identity}.md

## Happy 是什么

App Store/Google Play 真实在架（4.9/5.0 分）的"手机控电脑 AI coding agent"多端产品，MIT 开源自托管。它证明「手机派活给电脑」是可产品化的，且架构干净。

## Happy 的关键机制（一手）

- **中继**：独立 happy-server（Fastify + Socket.IO + Postgres + Redis + S3）。手机/CLI/daemon 都连它，**执行体不直接被手机连**。
- **三连接作用域**：`user-scoped`（手机/web）、`session-scoped`（一个在跑的会话）、`machine-scoped`（一台机器的 daemon）。
- **RPC 房间路由**：`rpc:<user>:<method>`，服务端用房间成员真相源 `fetchSockets()` 找 daemon socket，转发 `rpc-request` 并 ack。四个实战坑：TTL 静默过期、重连竞态（5–7% 失败）、in-flight 等满 30s、流增长（实为假警报）。修法：**去掉 TTL、用 socket room 自动清理、presence poll ~1s 快速失败、10s 重连宽限**。
- **配对**：CLI 起会话显示 QR → 手机扫 → 客户端 keypair + 公钥签名验证 → account CUID + JWT `{user}`。
- **会话协议**：扁平 9 类事件流（turn-start/text/tool-call-start/end/...），本地 JSONL 扫描 + 远端 SDK 流两种来源，去重靠 scanner。
- **E2E 加密**：客户端加密（NaCl secretbox 旧版 / AES-256-GCM dataKey 新版），服务端盲。
- **Push**：独立 happy-push-server + `happy notify`。

## 对壹座/FACET 的裁定

| Happy | 壹座/FACET | 抄? |
|---|---|---|
| 独立中继 | FACET 即中继（工作模式控制面） | **抄** |
| 三作用域房间 | 壹座单会话广播全体；无房间 | **不引入**：手机走 FACET SSE、桌面走 cell WS |
| machine daemon | 壹座 cell 即长驻 server，mesh/edge 已通 | **不建** |
| RPC 房间 | FACET run-bridge 已点对点（owner,pack→fleetId） | **取教训**（快速失败/回补），不建房间 |
| session-protocol | 壹座已有 dsh→WS 事件词 | **不新建** |
| E2E | 自托管中继=自有机器 | **v1 不做**（留 opaque） |
| push server | FACET 零 push；但 FCM/Expo/ntfy 在中国断档 | **自建**：复用手机↔FACET 既有长连接推（在线即时）+ 轮询兜底；iOS APNs（账号门槛）；不引 FCM/Expo/ntfy |
| QR 配对+公钥 | `facet/pairing.js` 逐字复用 device-pairing | **已现成** |

## 落脚架构

```
聊天模式  手机 ——HTTPS直连——> 万星 /v1/chat/completions       零 cell / 零配对
工作模式  手机 ——HTTPS/WS——> FACET（控制面，唯一新建服务端）
                              ├ POST /api/facet/mobile/dispatch  (app token 身份)
                              ├ run-bridge → 壹座 cell/fleet      (cast/start/decision 全已存在)
                              ├ GET  /api/facet/mobile/stream    (代理 AG-UI SSE，seq 回补)
                              └ 长连接推送 → 手机                (在线即时；离线轮询兜底)
桌面/web 浏览器 ——WS——> 壹座 cell（现状广播，不动）
```

**真正从零建的只有**：①FACET 面向手机的 dispatch+stream 薄 API（架在 run-bridge 上），②push。其余全复用。

## 为什么这样是"最好"而不是"最重"

Happy 从零造了整个中继 + daemon + E2E + push。我们的中继（FACET）、run-bridge、配对身份、AG-UI 流都已在——只补手机入口与 push 两件。RPC 房间那套复杂度（Redis adapter、presence poll、TTL 治理）在我们这不需要，因为寻址是 fleetId 直连、不是 socket 房间。

## 未覆盖 / 后续

- E2E 加密：hosted 多租户时再加（信任边界：中继非自有机器时）。
- 中国可用性：Expo Push/FCM 在大陆被墙；ntfy 后台推送仍靠 FCM（断档）；自建长连接是大陆正解（在线即时），杀进程后台推送需厂商通道（第三方资质），不在开源自托管范围内。iOS 用 APNs（国内可达，需 Apple 账号）。
- machine daemon：若要"多台电脑各自跑会话、手机统一调度"，再评估是否引入机器级作用域。
- Happy 的 `happy-wire`/Rust server 未读；`session-protocol-claude` 的 sidechain/subagent 映射只作为 dsh 事件上行的参考（我们已有 dsh 事件，不重建）。
