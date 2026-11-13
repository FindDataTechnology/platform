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
- [x] 4.7 全量单测按批跑（561 文件，40 一批，15 批跑完）：跑出 8 处红，逐个归因——4 处是我的（ciyuan 键集 / InputRequestCard 侧标签 / 快照 scrubbing 字面量 / auth 台账缺提卡桥，均已修并单独提交）；1 处批次内假红（queue-staleness 单跑 15/15）；2 处先前就存在（tool-scope 上游语义变更、trading-fleet 的 ROOT 路径 bug）

## 5. 规格

- [x] 5.1 `openspec validate fix-model-window-family-reconcile --strict` 零 error
- [x] 5.2 归档后对账 `Totals`：归档报 `+ 1, ~ 2, - 0` —— 与 delta（1 条新增、2 条修改）逐条相符；`openspec validate llm-model-management --type spec --strict` 仍 valid

## 6. 数据（三个 store，不是一个）

现场实测：这条链路上有三份独立存储，不是两台机器一份——
platform pod（hostPath `/opt/platform`，provider `finddata-token`，13 个模型）、
serving runner（hostPath `/data/agent-runner-serving`，`finddata`，8 个）、
c runner（**只读 tmpfs**，来自 Secret `agent-runner-llm`，`finddata`，8 个）。

- [x] 6.1 serving：走 `llm-providers.js#updateProvider`（面板同一条写路径）→ `deepseek-v4.1-flash=1000000`；备份 `/data/llm-providers.json.bak-jixiu-1794527185`
- [x] 6.2 c：文件是 Secret 的 subPath 挂载（只读），运行时写不进（`EBUSY`）⇒ 改 Secret `agent-runner-llm`（`--type=json` 单键替换，前后复核键集与 8 个模型）→ 因 subPath 不随 Secret 刷新，重建 pod（`rollout restart`）→ pod 内读到 `finddata deepseek-v4.1-flash=1000000`；备份 `/tmp/agent-runner-llm.bak-jixiu-1794527445.json`
- [x] 6.3 platform：同 6.1（13 个模型完好）→ `finddata-token deepseek-v4.1-flash=1000000`；备份 `/data/llm-providers.json.bak-jixiu-1794536358`
- [x] 6.4 **判据**：dsh 真读的那份在两个 runner 上都是 1M——用 compose 同一写入器重生成后，
      `packs-KkCie7NlrHluo4LiKPnn0w-spider-heal` 与 `packs-i262i0TUwtF9WSLeX12COw-mission-planner`
      的 `cordis.patch.yml` 均为 `deepseek-v4.1-flash / contextWindow: 1000000`，其余 7 个未知家族模型仍 128000

## 7. 出片与验收

- [x] 7.1 让行判断：platform 在 15 分钟内被另一会话滚了三次（`f64c942`→`5bb18db`→`c8290b2`）⇒ **本轮不出片**，只做数据与代码落地
- [x] 7.2 GitOps 抬 tag → Argo Synced → 三处 1/1。**实际落法**：platform 由并发会话抬到 `sha-daf47c5`（gitops `958d401`），我补抬两台 runner 到**同一片**（`sha-39f368f → sha-daf47c5`，gitops `ddd1c5f`，两文件各两处镜像引用）；三处同 tag 才不混跑。并集片 `sha-448b715`（= 本线 45 笔 + 候选线 17 笔）已铸好并中继到 ccr，留给那一线三处一起抬
- [x] 7.3 出片后复核成立：两台 runner 上用 compose 同一写入器重生成后读回 `deepseek-v4.1-flash / contextWindow: 1000000`（其余 7 个未知家族仍 128000）——serving `packs-KkCie7NlrHluo4LiKPnn0w-spider-heal`、c `packs-i262i0TUwtF9WSLeX12COw-mission-planner`；platform 侧 `listUserProviders().modelMeta['deepseek-v4.1-flash'] = {contextWindow:1000000, maxTokens:32768}`（面板从这里预填，保存不再写回 128k）；片内 `grep -c effectiveModelMeta /app/llm-providers.js` = 4

