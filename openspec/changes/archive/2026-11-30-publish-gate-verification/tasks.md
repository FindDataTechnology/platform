# Tasks

- [x] 1.1 发布成功路径记录 `publish-gate` 验证（passed、来源、evidenceRef 指向版本），fire-and-forget。
- [~] 1.2 上产后发布一个版本，确认市场 deeds 出现「确定性验证通过」。

## 归档备注

- 1.2 未做真实发布实测：代码已在 facet 线上镜像 `sha-d7d6143` 中（pod 内 grep 命中 publish-gate / recordVerificationRun）；为避免向市场注入一条测试发布，本轮未真发版验证。下次任一真实发布会自然产生该验证记录。
