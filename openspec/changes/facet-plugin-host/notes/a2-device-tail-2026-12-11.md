# A2 device tail：facet 新片真机验收 — 2026-12-11

部署事实：facet deployment `sha-7cbc7b6`（十七快照，CI 18/18），pod `facet-66c96df6bf-9kv7v` Running on cheap-8。

## 逐项（真机、公网面 https://facet.finddatatech.cloud）

| 面 | 结果 | 判读 |
|---|---|---|
| `/api/plugins` | `{"plugins":[],"root":"/data/facet/plugins","core":null}` 200 | 插件宿主上线、零插件初始态 ✅ |
| `/api/pack-dashboard/nonexistent/` | HTTP 404（导航失败 ERR_HTTP_RESPONSE_CODE_FAILURE） | 未装 pack 的正确语义 ✅ |
| `/`（首页） | 真浏览器渲染：标题「介绍 · 谦面 Facet」、完整导航（介绍/智能体市场/素材目录/领域方案/使用指南 + 五语 + 登录）✓ | 真实身份（ego 干净 profile，匿名面）✅ |
| `/api/mcp-catalog` | `{"servers":[…]}` 34 条，首条 `artx-lane-z70l4xna/` | 目录面非空 ✅（远程 registry 源——mcp-local 插件未装，符合「未装 → 远程兜底」的现行语义） |
| `/api/tide/overview` | `{"error":"Authentication required"}` | 鉴权面在（匿名不泄露数据）✅ |

截图：`/tmp/a2-facet-home.png`。

## 边界（未做到的，如实记）

- ego 干净 profile 不带本机 Chrome 登录态（已记录过的既有事实），`/api/tide/*` 与看板真实读数未以登录身份验——需 test-accounts 里的凭证手工登录一次，或等 device 轮用 aloadtree 身份跑。
- 看板「装 pack → 出现读数」的完整链未在线上跑（需要装一个带 dashboard 段的 pack；当前部署的 packs/ 里无带 dashboard 段者）。ac-lzd 的这条尾巴仍开。
