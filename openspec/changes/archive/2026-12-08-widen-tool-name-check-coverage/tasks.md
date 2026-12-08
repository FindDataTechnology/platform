# Tasks

## 0. Delta 提交（本 change 仅交付 delta，实现已由 O193 完成）

- [x] 0.1 在 paas openspec 根提交 `pack-tool-name-coverage` delta（覆盖面要求）。
      验证：`openspec validate widen-tool-name-check-coverage --strict` 通过。

## 1. 负例自证（O193 已完成，留档）

- [x] 1.1 人为删掉某服务源码 → 该 registry 从"已核"变"未核"，若未豁免则判红。
