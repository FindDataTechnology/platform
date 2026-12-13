# 取消：与 fix-ci-image-build-check-20261213 同根，且根因已修

两个 workflow 同时红于同一根因：multi-pack-hub 前端引入的 5 个 i18n key 缺失
（`npm run web:build` 第一步 check-locales 拒绝）。修复 e7d730ec0（五语补全）
在红快照 5c5266bcc 之后。保留 image-build-check 那张卡验证下一刀绿，本卡取消。
