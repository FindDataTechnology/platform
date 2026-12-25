# knowledge-standalone-deploy 取消分析（2026-12-26 本会话接管复核）

## 结论
取消本 change（disposition=cancelled）：部署面从未落地，且「独立服务鉴权」在当前设计里不成立；
现行蓝图仍描述平台进程内 fd-knowledge store。保留 2.1 默认关闭反而让线上 /api/knowledge 不可用。

## 实证
1. paas 侧 2.1/2.2/3.1 已交付：`node --test server/routes/knowledge.test.mjs` 3/3 pass（2026-12-26 复跑）。
2. fd-infra-deploy 侧同名 change 的 1.1/1.2 从未实现：
   - `gitee/main` 树上没有 `all-services/prod/fd-knowledge.yaml`、没有 `edge/routes/knowledge.caddy`（tasks.md 1.1/1.2 未勾）。
   - 集群实测：`kubectl --context cheap get deploy -A | grep -i knowledge` 为空；全集群无任何 fd-knowledge 镜像的 Pod/Service。
3. 线上后果：platform 最新镜像（ccr.../law-bench/platform:sha-a85f9d6）部署环境未设 `PLATFORM_KNOWLEDGE_INPROC`，pod 启动日志明确
   `[knowledge] in-process mount OFF (standalone fd-knowledge owns /api/knowledge)`，而 standalone 服务不存在——
   platform 的 `/api/knowledge/*` 路由表未注册（前端 KnowledgeWorkspace 同源调用会 404）。
4. 独立服务鉴权不成立：fd-knowledge `src/http/server.js` 的 `createKnowledgeApp()` 不挂任何身份中间件，
   `src/http/index.js` 只读 `req.user`（宿主平台中间件注入）；`AUTH_MODE=forward_auth` 在独立 serve 形态下不会解析任何代理头，
   且 edge Caddyfile 没有任何 Logto/forward_auth 注入。把 `/api/knowledge/*` 指到独立 pod 会变未鉴权开放面。
5. 现行蓝图：`product-blueprints/zhiku-knowledge.yaml`（v3，2026-12-19/21 更新）与 `facet-core.yaml`
   仍以「平台进程内 fd-knowledge store」为 Given，没有独立部署形态的用户故事（proposal 自己也标 story: none）。

## 后续（若仍要做独立部署，另立 change 并补设计）
- 需要先定独立服务鉴权方案（edge forward_auth 或服务内会话校验 + 群组透传）与知识数据/索引归属
  （platform 的 /data/cells/<cell>/data/{knowledge,knowledge.db} 与独立实例如何共处）。
- 在那之前，应恢复平台内嵌：部署侧设 `PLATFORM_KNOWLEDGE_INPROC=1`（或回滚 2.1 默认关闭）。
