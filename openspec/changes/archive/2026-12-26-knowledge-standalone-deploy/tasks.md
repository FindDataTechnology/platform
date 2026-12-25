# knowledge-standalone-deploy — Tasks

## 1. 部署面

- [ ] 1.1 fd-infra-deploy 新增 prod/fd-knowledge.yaml（镜像/环境/PVC/探针）。
  > 判据：kubectl apply 后 pod Ready；/api/knowledge/review/queue 经 Service 可达（curl 200/401 有响应）。

- [ ] 1.2 edge Caddy 加 /api/knowledge 路由片段并 apply。
  > 判据：公网域名 /api/knowledge/search 真实回 JSON（非 404/502）；回滚=删片段 reload。

## 2. platform 退场

- [x] 2.1 内嵌挂载默认关闭（PLATFORM_KNOWLEDGE_INPROC 开关）+ 迁移 note。
  > 判据：未设开关时 platform 不再注册 knowledge 路由（grep 注册面/log 断言）；设 1 时行为与今日一致（负例对照）。
  > 验证：`bash -c 'grep -q "PLATFORM_KNOWLEDGE_INPROC" server/routes/knowledge.js && node --test server/routes/knowledge.test.mjs'` → 3/3 pass。

## 3. 验收

- [ ] 3.1 edge 实测三条 REST + platform 滚 tag 期间知识面连续可用（记录 task_id 进 notes）。
