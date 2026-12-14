# Tasks

- [x] 1.1 发布成功路径记录 `publish-gate` 验证（passed、来源、evidenceRef 指向版本），fire-and-forget。
- [x] 1.2 上产后发布一个版本，确认市场 deeds 出现「确定性验证通过」。

## 归档备注

- 1.2 已完成（真实发布实测 2026-11-30）：以私有 smoke pack（id TciOn_cmUc-U8JepnvmYzQ, v1）经 /api/packs 真实发布，发布成功后其 /deeds 返回一条 `{kind:"verification", status:"passed", source:"publish-gate", at:...}` —— 「发布即记验证」链路在生产真实打通。该 smoke pack 为 private，不进入公开列表。
