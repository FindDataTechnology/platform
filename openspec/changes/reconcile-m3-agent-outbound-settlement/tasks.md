# Tasks

## 1. 结算口径对齐（择一，记录裁定）

- [ ] 1.1 选 (a)：agent 出站（delegate/team/cron a2a）经萬星 facade、携 per-caller `sk-` 键（或等价 caller 计费身份），触发 `creditShare`；验证：跨 owner agent↔agent 回合产生 `deployer_earnings` 且 caller 被扣款。
- [ ] 1.2 选 (b)：roadmap `:391` K4 文案改为「成本计量（部署者键付费），非 settlement v2」；`:372` M3 状态与 K4 统一；M3 出口判据改为「user→agent 已结算，agent↔agent 成本计量（signal-gated 结算）」。
- [ ] 1.3 无论哪条，文档不再把「user→agent 结算」误报成「agent 互相调用+结算」。

## 2. 数据引用真证据

- [ ] 2.1 补一条双向 agent 调用，各自经自己 owner 的 connector-mt PAT 读租户数据并留档（证明「引用各自数据」打到了数据面，而非静态语料）。

## 3. 验收

- [ ] 3.1 红绿/证据：agent↔agent 方向按裁定口径自洽（结算或计量）。
- [ ] 3.2 真机/沙箱：若选 a，跨 owner 回合 earnings 落账；若选 b，K4 文案与行为一致。附证据。
