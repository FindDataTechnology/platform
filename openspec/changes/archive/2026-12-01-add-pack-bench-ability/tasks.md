# Tasks

## 1. 声明与校验

- [x] 1.1 新增纯模块 `lib/pack-bench.js`：mode/assets/source/store/fork/share 闭集与一致性规则
- [x] 1.2 地址先于枚举拒绝（`store.home`），给出「地址由部署侧解析」的可读解释
- [x] 1.3 `source` 三元 pin（name+version+digest）与 digest 形态校验
- [x] 1.4 `pack-manifest.js` 接入：发布端与安装端共用同一份校验
- [x] 1.5 断言未声明 `bench` 时既有 manifest 校验结果逐字节不变

## 2. 存储绑定

- [x] 2.1 新增 `bench_stores` 按行配置（adapter_system / base_url / token_env_ref / conformance_status），凭据只存 env 名
- [x] 2.2 读面只回尾 4 位指纹，绝不回显凭据（`benchStoreView` + `/api/admin/bench-stores`）
- [x] 2.3 四态解析：`bound` / `awaiting-store-binding` / `unreachable` / `conformance-failed`，缺绑定无回落

## 3. 安装与建队

- [x] 3.1 `installPack` 在既有物化后处理 bench，报告闭集状态；失败不拖垮其它能力
- [x] 3.2 `use`：校验来源可达，报告 `bound` / `missing`
- [x] 3.3 `fork`：绑定存在时调用知验台导入端点并报告 `forked`；缺失时 `awaiting-store-binding`
- [x] 3.4 建队路径：pack 声明 `bench.domain` 时，用部署级受限凭据自动登记舰队，并把一次性 token 写入 `fleet_credentials`（无 CLI；域由凭据绑定一次批准）
- [x] 3.5 安装报告在无 `bench` 声明时完全缺席

## 4. 能力面

- [x] 4.1 `lib/capability-layer.js` 增加 `bench` kind（origin/visibility/scope + lineage）
- [x] 4.2 `lib/pack-pillars.js` 增加 bench 支柱，非法声明返回 `invalid` 并指名字段
- [x] 4.3 三列读面 declared / effective / executed；executed 由消费者测量得出
- [x] 4.4 市场详情、团队控制台、机器面共用同一份推导

## 5. 分享

- [x] 5.1 `share` 接入发布路径：pack 版本内联 `share.envelopes` + visibility，安装时导入声明存储
- [x] 5.2 `share.asset_classes` 逐类选择，未选中的资产类连信封都不允许内联（validator 拒绝）
- [x] 5.3 离线信封路径复用既有 bundle 导入校验（不新造校验链）：`lib/bench-store.js:215 importEnvelope` 走 POST `/api/v1/assets/import`，与管理员导入 `/api/admin/assets/import` 同落 `bench_transfer.import_asset`（law-bench-internal `src/web/routes/asset_api.py:86` → `src/bench/asset_transfer.py:339`），未新造校验链

## 6. 验证

- [x] 6.1 单文件测试：合法/非法 `bench` 各一组，含 `use+dsn`、`use+fork`、越界 asset_classes
- [x] 6.2 负例：缺客户绑定安装 `fork`，断言报告 `awaiting-store-binding` 且路径为无回落
- [x] 6.3 负例：客户适配器符合性失败，断言报告 `conformance-failed` 而非 `bound`
- [x] 6.4 负例：能力面把未执行子项显示为 `executed=false`
- [x] 6.5 断言无 `bench` 的 pack 安装报告逐字段不变

## 7. Workflow follow-up

- 依赖 root 契约 `bench-asset-portability` 与 law-bench `add-bench-asset-portability` 的导入端点。
- 实施前与并行会话对齐 `gateway/packs.js` / `lib/pack-taxonomy.js` 改动。
- 上线顺序：纯模块 → 绑定 → use → fork → share。
