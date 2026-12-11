# Tasks

## 1. 证据来源标记
- [ ] 1.1 task.gate event + notes 加 byRole 字段；tide-regate/verifier lane 写 verifier，主会话手跑写 coordinator。verify: 事件含 byRole
- [ ] 1.2 单测：byRole 落库 + 读回

## 2. 合规探针
- [ ] 2.1 scripts/probe-role-dispatch-compliance.mjs：扫「done 但验收 byRole=coordinator 且需真验证（涉及 CI/探针）」的 change，exit 1 点名。verify: 造协调者代劳样本 → 红；verifier 样本 → 绿
- [ ] 2.2 override 记录（coordinator-override + 理由）可放行，但仍记录

## 3. 派发默认与提示
- [ ] 3.1 批次收编流程：无 verifier 证据时提示/要求一次 --role verifier 派发（build 进 tide-run-backlog 或 conductor 的批次收尾）
- [ ] 3.2 文档：tide dispatch 的 role 默认（实施岗）+ 验证岗独立派发，写进 tide-guide 技能

## 4. 验证
- [ ] 4.1 三负例红绿（协调者代劳红 / verifier 绿 / override 记录放行）；openspec validate --strict 绿
