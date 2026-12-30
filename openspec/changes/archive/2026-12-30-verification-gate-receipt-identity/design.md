# Design：verification-gate-receipt-identity

## 问题形状

回执是「执行面判词」，看板与 `lib/story-verdict.js` 都只认它。原来的回执模型只有两个态（pass / fail）和一个隐藏维度（谁跑的），因此：

1. **环境受限被折成确定**：`--allow-env-gated` 让探针在无引擎机器上以 0 退出（这是对的，否则验收命令在 CI 上永远红），但退出码 0 又被当成 pass（这是错的）。
2. **跨机不可回填**：回执按 `changeId` 覆盖，一台无引擎机器的 gated 会覆盖掉有能力机器的 pass，反之亦然；`repo: null` 也不带机器。

## 判定链

```
acceptance 命令 → stdout 标记 → 场景态 → 回执判词 → 台账判词 → 故事判词
```

- **场景态**（`classifyOutcome`）：`env_gated` 标记出现即 `env_gated`（不升级）；否则有 `pass <story>.<scenario>` 断言即 `pass`；否则看退出码（0 → pass，非 0 → fail）。`env_gated` 优先于退出码，所以带不带 `--allow-env-gated` 都是 `env_gated`。
- **回执判词**：任一场景 `fail` → `fail`；否则任一 `env_gated` → `env_gated`；否则 `pass`。即「有 fail 就红，有 gate 就黄，全绿才绿」。
- **台账判词**（`gateVerdictFromReceipt`）：`pass → pass`，`env_gated / env_gated_pending → env_gated_pending`，`fail / block → block`，其他 → 丢弃（不猜）。
- **故事判词**：`env_gated_pending` 已在 `lib/story-verdict.js` 里走 `device_tail_unverified`，故事保持 `ready`。

## 机器身份与并存

回执库键从 `changeId` 改为 `(changeId, machine.id)`：

- 同一台机器重跑同一 change：覆盖自己那条（**newest wins**，回归也如实记下来）；
- 不同机器跑同一 change：两条并存，台账按 `pass > env_gated_pending > block` 取；因此「能力机上真跑过」才能把故事升到 pass，而本机的 gated 不会把它抹掉；
- 库里旧回执（无 `machine`）保留不动，键视为 `(change, unknown-machine)`，不会被新回执误删。

修订：旧回执（无 `machine` 的 schema/1 行）**对同一 change 会被新回执取代并删除**。理由是这些行本身就是缺陷产物（`env_gated` 被写成 `pass`），留着会让看板按 rank 继续判 verified，等于修了生产者却没修看板。

`--import` 是跨机回填的正规入口：只接受带 `machine.id` 的回执，拒绝无法归属的判词（否则等于接受手写证据）。

## 为什么不用「回执带 repo」

`repo` 是台账里的仓身份（`paas-tide` 等），用来把不同仓的同名 change 分开；机器身份与仓身份是两个维度，混用会让 `gateKey` 语义变形。故新增 `machine`，`repo` 保持原语义。

## 验证策略

`scripts/probe-gate-receipt-identity.mjs` 用临时仓根造 fixture change，跑真 CLI（真写回执库），断言：

1. gated 运行 → 回执 `env_gated`、CLI 非 0 退出、场景项不是 pass、带机器标识、stdout 留存；故事仍 `ready` + `device_tail_unverified`。
2. 有断言 → pass 且 `markedCount=1`；无标记成功 → pass 但 `markedCount=0`（审计能看出没断言）；失败 → fail；pass + fail 混合 → fail。
3. 跨机：gated 与 pass 两条并存；映射分别为 `env_gated_pending` / `pass`；只有 gated 时故事报设备尾巴未验，有 pass 后不再报；无 `machine` 的回执导入被拒且回执库不变。

反例覆盖（D8）：第 1 条就是原缺陷本身（旧实现下该断言必红），第 2 条含失败与混合，第 3 条含被拒导入。

## 风险

- 标记判据依赖探针约定（D8 的 `pass <story>.<scenario>` / `env_gated`）。没有标记的验收命令仍按退出码判，`markedCount` 让「这条 pass 没有断言」在回执里可见，不静默冒充。
- 并存后同一 change 可能出现多条回执，看板必须继续按 rank 取最高而不是取最新——本 change 保持原 rank discipline，只是 rank 表里 `env_gated_pending` 已是 3。
