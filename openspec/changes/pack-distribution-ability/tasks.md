# pack-distribution-ability — 任务

- [x] 1.1 `lib/pack-distribute.js`：manifest 规范化、目标登记表、plan 构建、静态分发页、分享文案、目标文档、二维码、看板复制与路径安全
- [x] 1.2 `lib/pack-distribute.test.mjs`：目标解析、plan 语义（ready≠published）、bundle 文件、无公开链接降级、路径逃逸拒绝
- [x] 2.1 `facet/cli/distribute-commands.mjs`：`facet distribute` 参数解析、输出、JSON、dry-run、错误码
- [x] 2.2 `facet/cli/facet.js`：早期拦截与 COMMANDS 登记
- [x] 2.3 `facet/cli/distribute-commands.test.mjs`：写盘、release.json、dry-run、错误路径
- [x] 3.1 `abilities/pack-distribute/pack.distribute.json` + `README.md`，`facet ability validate` 通过
- [x] 4.1 `product-blueprints/pack-distribution.yaml`（3 ready + 1 draft）
- [x] 4.2 `docs/pack-distribution.md` 设计说明
- [x] 4.3 `verification/bindings/pack-distribution.yaml` 场景绑定
- [x] 5.1 真实样板：`facet distribute fleet-packs/facet/model-training-workbench` 生成产物
- [x] 5.2 真实浏览器 390px / 1440px 验证无 console error 与横向溢出
- [x] 5.3 `lib/fd-pages-publisher.js` + `--publish fd-pages`：preflight → publish/复用站点 share → 回填真实 publicUrl 重建 bundle/二维码 → version upload；凭据只读环境变量
- [x] 5.4 真实发布验证：fd-pages 发布 model-training-workbench（site `sit_fba99c0567bdcc6c`，share `sh_02934e2b16ff1c23`，version 2），公网页面与 qr.svg / qr.png 均 HTTP 200
- [x] 5.5 测试覆盖：发布/复用站点/预检失败/参数互斥与不泄露凭据（共 17 条）
- [ ] 6.1 后续：WorkBuddy / 豆包工作 / Codex Sites / Claude Artifacts 有稳定公开 API 时接自动适配器（draft 故事）
- [ ] 6.2 后续：短链/二维码访问与安装调用遥测，按 releaseId 回流 FACET PostgreSQL
- [ ] 6.3 后续：把 release 记录持久化到 FACET PG、补齐删除/撤回审计与管理面
