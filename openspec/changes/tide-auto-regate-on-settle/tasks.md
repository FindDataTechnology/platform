# 任务：tide-auto-regate-on-settle

- [ ] 1.1 runner settle 钩子按 claimRole 自动 regate — **verify**: 三岗链 admit 直通

## 联动验收链（b7 观察点，2026-12-12 03:44）

F11 降级放行后，env-gated 卡在 regate 时 ci 项是否又被要求 pass（第二轮互堵）——
用 dls 卡走全链验证：settle → auto regate（F10）→ admit 降级（F11）→ steward 合并。
全链通才算「无人工收口」成立。
