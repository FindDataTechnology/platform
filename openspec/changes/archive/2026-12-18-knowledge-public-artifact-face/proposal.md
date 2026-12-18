---
story: none
story_exempt_reason: "配置面+路由转发：把已交付的 publish-public 能力在 prod 打通（能力本身已在 0.1.5）"
---

# Proposal: knowledge-public-artifact-face

## Why（2026-12-17 上产终态实测）

产物附件能力的认证面已在产（0.1.5，上传/挂引用/发布路由 401 门正确）。但**匿名分享面 inert**：

- `KNOWLEDGE_PUBLIC_DIR` 在 gateway/spawner/platform.yaml 三处均未设 →
  `publicationEnabled()=false`，`public/health` 回 `{enabled:false}`；
- gateway 拓扑不转发 `/public/artifacts/*` 到 knowledge 服务（0 处注册）。

用户 goal 要求知识库「分享可回查」达顶级水平，匿名只读分享是该能力的产品面。

## What Changes

1. `all-services/prod/platform.yaml` 设 `KNOWLEDGE_PUBLIC_DIR=/data/artifacts/public`
   （与 knowledge 数据卷同盘，POD 侧持久化）；
2. gateway 路由补 `/public/artifacts/*` 转发（带缓存头，匿名可达、只读）；
3. 验收：publish-public 后匿名 GET 返回字节一致 + 未发布 id 404 + `public/health` enabled:true。

## 判据

- 真数据负例：未发布 artifact 的匿名 GET 必须 404（不是 200 空体）。
- 正例：发布后匿名 GET sha256 与上传一致、`enabled:true` 且 published≥1。
