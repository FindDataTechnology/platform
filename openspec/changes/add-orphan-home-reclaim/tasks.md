## 1. 实现

- [x] 1.1 `agent-runner/orphan-homes.js` 纯函数列量孤儿 home（homeRoot 与 ws/）
- [x] 1.2 `#emitStorageSample` 同节拍 emit `orphan_home`
- [x] 1.3 `config.orphanHomeRetainDays`（默认 0 只测量）+ 日节拍二次确认后回收 + `orphan_home_reclaimed` 审计
- [x] 1.4 fd-wanxing `EVENT_KINDS` 收 `orphan_home` / `orphan_home_reclaimed`
- [x] 1.5 单测（orphan-homes.test.mjs 6 例红绿，含 ws/ 命名空间与白名单回归）

## 2. 验收

- [ ] 2.1 真 runner 上制造孤儿 home → 观测面出现字节；设小 retainDays → 回收留审计；warm zone 内不被收（待 CI + 上线 ego）