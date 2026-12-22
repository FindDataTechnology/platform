---
story: none
story_exempt_reason: "纯工具/测试基建：部署形态变更：知识库从 platform 进程内嵌改为独立服务，产品行为与读面不变（zhiku-knowledge.yaml 现有 7 条故事均描述产品行为，无「部署形态」故事；新增此类故事须主人先批蓝图修订）"
---

# knowledge-standalone-deploy — 知识库独立部署，不再随 platform 重打包

（用户 2026-12-17 00:3x 点问：「platform 连一个 npm 包的升级都要重新打包吗？是不是设计本身就有问题，以后会有很多升级的情况」——是。本 change 把知识库从 platform 进程内嵌改为独立服务。）

## Why（现状与成本）

`fd-knowledge` 本身已是完整可独立服务：自有 Dockerfile、image 工作流（2026-12-16 构建成功）、
`knowledge serve --port`、`createKnowledgeApp({humanActor, callerGroups})` 身份注入、
forward_auth 认证支持。**但它没有被独立部署**——platform 的 `server.js` 在进程内
`import` 它的路由（`server/routes/knowledge.js` 是 3 行 re-export shim），于是：

1. **升级成本错配**：知识库一行改动 → platform 全量重打包（~1.5G 镜像，20+ 分钟 CI，
   四清单同片滚 tag：platform/platform-demo/agent-runner-c/agent-runner-serving）。
2. **爆炸半径错配**：知识发版重启 platform 主 pod（web/agent-runner/facet 全入口）。
3. **频率在上升**：知识库刚进入活跃迭代（freshness-review/promotion 两天内两项），
   之后每次内容面演进都全量重打包。
4. **同类服务已有正确形态**：fd-memory 是独立 pod 独立滚（部署清单 `prod/fd-memory.yaml`），
   知识库与它同性质（内容/数据面）却绑死在业务面 platform 里。

## What Changes

1. **独立部署**：`fd-infra-deploy/all-services/prod/fd-knowledge.yaml`（Deployment+Service+
   PVC，形态照 `fd-memory.yaml`）；镜像 `ccr/yizuo/fd-knowledge:sha-<7>`（image 工作流已有）。
   数据目录走 PVC（`KNOWLEDGE_DATA_DIR`），认证 `AUTH_MODE=forward_auth`。
2. **edge 路由**：Caddy 把 `/api/knowledge/*` 指到新 Service（照 `/api/memory` 的现成模式，
   `edge-add.sh` 加片段，不做裸改）。
3. **platform 侧退场**：`server/routes/knowledge.js` 的进程内挂载改为**默认关闭**
   （env `PLATFORM_KNOWLEDGE_INPROC=1` 才启用，迁移窗口回滚用）；删除 `knowledge-package.js`
   shim 的运行时依赖（保留文件一个版本周期后删）。
4. **双写风险处置**：独立服务与内嵌各持一个 SQLite——**不同时写**。切换顺序：
   独立 pod 起来（只读验证）→ edge 切流 → platform 内嵌关闭 → 观察一个版本周期后删 shim。
5. **验收**：知识检索/审核/发布三条 REST 在独立 pod 上真实可达（edge 域名实测），
   platform pod 重启不再影响知识面（滚 platform tag 前后 `/api/knowledge/search` 连续可用）。

## Out of Scope

- 不改 fd-knowledge 的存储引擎与 API 形状（这是部署拓扑 change）。
- 不动 fd-memory（已是正确形态）。
