# Tasks — fix-model-window-family-reconcile

## 1. 家族表成为「未调优默认值」的判据（写入侧）

- [x] 1.1 `llm-providers.js` 新增 `effectiveModelMeta(entry)`：仅当值等于保守默认值且家族表更具体、且未 `metaPinned` 时返回家族值
- [x] 1.2 `normalizeModelsInput` 在「提交值 ≠ 家族值」时打 `metaPinned: true`（相等不打标，面板往返不冻结）
- [x] 1.3 `syncProvider` 用户分支：合并 `serving` 后对已有条目对账并持久化，响应带 `upgraded`
- [x] 1.4 `syncProvider` 保留 env 路由分支：同一套对账写进 override roster
- [x] 1.5 幂等：已是家族值的名册 → `upgraded` 为空

## 2. 读取侧自愈

- [x] 2.1 `buildUserProviderEntries()` 用 `effectiveModelMeta` 解析 route 声明（dsh 拿到的就是纠正后的窗口）
- [x] 2.2 `buildLlmProfile` 的 env 路由分支也过同一个解析器（`resolveMeta`），面板与运行时同口径
- [x] 2.3 扁平 `models` 补 `contextWindow`（volces 分支早就有，用户分支一直缺 → 对话面水位没有分母）
- [x] 2.4 `listUserProviders()` 改为委托 `clientRecord()`——它原来是手抄的第二份形状，新加的 `modelMeta` 到不了面板（测试当场抓到）

## 3. 面板

- [x] 3.1 `packages/core/src/api/llm-api.ts` 的 `CLIENT_MODEL_FAMILIES` 带上 `contextWindow: 1_000_000`（`deepseek-v4`）
- [x] 3.2 `clientModelFamilyMeta` 改为 `family?.contextWindow ?? 默认`（原来恒返回 128000——保存一次就把 128k 写回去）
- [x] 3.3 `ModelListEditor` 从 `provider.modelMeta` 预填（拿不到才回落到镜像），保存不再覆盖钉住的值
- [x] 3.4 顺手修：保存成功的 toast 原先是 `severity: "error"`（红边、不自动消失）

## 4. 测试

- [x] 4.1 家族表对账：128000 → 1M（route 声明 + 扁平名册两处都变）
- [x] 4.2 反向对照：家族表去掉 `deepseek-v4` 的 `contextWindow` ⇒ 6 条 server 用例 + 1 条 parity 用例变红；cp 还原后 24/24 + 3/3 全绿
- [x] 4.3 `metaPinned` 不被 sync 改写（连 `name` 都不动）；值等于家族值时不打标
- [x] 4.4 未知家族保持 128000/8192（不凭空放大）
- [x] 4.5 幂等：第二次 sync `upgraded` 为空
- [x] 4.6 客户端家族表：新增 `scripts/test-llm-client-family-table.mjs`——用 Node 原生类型剥离加载真实 TS，断言客户端镜像与服务器表逐家族一致（漂移守卫）
- [ ] 4.7 全量单测按批跑（561 文件，40 一批）

## 5. 规格

- [x] 5.1 `openspec validate fix-model-window-family-reconcile --strict` 零 error
- [ ] 5.2 归档后对账 `Totals`：`+1 ~2`（新增 1 条 requirement、修改 2 条）

## 6. 数据（两个节点）

- [ ] 6.1 serving：`PUT /api/llm/providers/finddata` 走面板自己的写路径修正，不手改 JSON
- [ ] 6.2 c：同上
- [ ] 6.3 判据：pod 内读 `/data/llm-providers.json` 该行 `contextWindow === 1000000`，且 `cordis.patch.yml` 同步跟着变

## 7. 出片与验收

- [ ] 7.1 若有其他会话在同一时间窗口出片则让行（同一时刻只允许一个会话做）
- [ ] 7.2 GitOps 抬 tag → Argo Synced → 两台 1/1
- [ ] 7.3 验收判据只认「dsh 消费的那份 `cordis.patch.yml` 里是 1000000」，不认接口自述
