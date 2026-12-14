# 任务：tide-node-memory-budget

> 依据：蓝图 `product-blueprints/ops.yaml` us-node-memory-budget（A1-A3）。根因样本：2026-12-13 两轮 OOM 风暴。

## 1. 实施

- [ ] 1.1 预算判据脚本（Σ limits vs capacity；OOM 24h 计数）+ 压 cheap-7 limits 到 ≤100% + 负例（超 110% 拒收）

## 2. 审核

- [ ] 2.1 审核

## 3. 验证

- [ ] 3.1 验证：脚本先在真实 OOM 样本报红、压后报绿；前后对照表
