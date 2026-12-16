# tide-ci-pending-skip-blind — Tasks

## 1. 实现

- [ ] 1.1 skip_ci_pending 前置：未收编交付不许 skip。
  > 判据：构造「gate 缺 ci + lane 树有未提交交付」的卡→重派不再 skip 且事件具名；「已收编纯等 CI」卡 skip 行为不变（负例）。

- [ ] 1.2 timeout 收尾仍收编白名单文件。
  > 判据：timeout + changedFiles>0 的回合产生 collector 提交；changedFiles=0 时不产生（负例）。

## 2. 验收

- [ ] 2.1 review + strict validate。
