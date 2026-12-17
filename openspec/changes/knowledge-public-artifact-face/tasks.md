# tasks

- [x] 1.1 gateway /public/artifacts 转发 + KNOWLEDGE_PUBLIC_DIR 清单值 + 注测。（代码面已落：gateway/facet-proxy.js `registerPublicArtifactFace` + `publicArtifactRoots`（cell 数据根扫描抽为纯函数，可测）+ gateway/index.js 注测早于 SPA 兜底；12/12 单测，两变异各命中正确判据。**清单值 KNOWLEDGE_PUBLIC_DIR 属部署仓 all-services/prod/platform.yaml，不在本簇白名单 → 已报回调度岗**）
- [ ] 2.1 verify：发布→匿名 GET 字节一致、未发布 404、enabled:true。
