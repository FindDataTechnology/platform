# Design：verification-scaffold-providers

## 契约来源

本 change 的结构、枚举与错误码全部来自 `docs/verification/contracts.md`（D1 判定核 / D2 manifest / D3 provider / D4 标签 / D5 扫描 / D6 样板 / D7 文件归属 / D8 探针约定）。设计与规格冲突时以契约为准，改契约要单独提 change。

## 映射

本 change 覆盖 `us-vs-provider-contract` 一条故事，改动文件集与契约 D7 中该行的清单一致，不触碰其他 change 的文件。

## 验证策略

探针命令由 `acceptance.yaml` 声明，包内只跑定向探针（`governance.verification.perPacket=targeted`），完整批次验证留给集成后的 CI。

## 风险

- 探针与被测代码同包，自证风险由「每条场景必须含反例」压住（D8）：只跑 happy path 的场景不予验收。
- 契约若在实现中被证明不可行，先改 `docs/verification/contracts.md` 并抬版本，不在包内静默偏离。
