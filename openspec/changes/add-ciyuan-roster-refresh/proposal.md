## Why

壹座给用户看到的模型名册，比词元实际服务的少一个数量级，而且**没有任何机制会让它自己追上**。

2026-11-14 实测（三处证据）：

- **线上名册只有 13 个**：`kubectl exec -n fd-prod platform-… -- node -e` 读 `/data/llm-providers.json`
  → `providers=1`（`finddata-token`），`models=13`，`discovery` 有 **17** 个 id；
  某个 cell 的副本是 `models=14`。另一 cell `providers=0`。
- **词元此刻对同一把 key 服务 85–88 个**：`GET /v1/ciyuan/capabilities`
  （`LLM_API_KEY`，HTTP 200）`models.serving` 计数 85（13:05Z）→ 88（13:32Z）。
- **没有自动路径**：`syncProvider` 只有两个入口——`POST /api/llm/providers/:id/sync`
  （`server/routes/llm.js:195`）与前端按钮 `SyncModelsButton`。集群 `fd-prod` 的 CronJob
  里没有任何一条调它（`platform-capability-alerts` 是别的用途）。`dsh-profile.js`
  也**不读**快照（`effectiveVolcesRoute()` 是 `override > env > baked VOLCES_MODELS`）。

三件事加起来的意思是：**名册是「上次有人点同步那一刻」的快照**。`discovery=17` 说明同步
确实跑过，但只有 17 个 id 被探过；此后再没人点，于是名册停在 13，而词元的可服务集合
已经涨到 85+。用户在模型选择器里看不到的 70 多个模型，词元其实都能服务。

这条缺口有个特别坏的性质：**它不会报错**。名册小不会失败，只是「少看到一些选项」——
没有告警、没有红色、没有任何账本记「本该有 85 个」。

## What Changes

- **（本单只到提案，不含代码）** 把「名册刷新」从人工动作变成有节奏的自动动作，并写清
  代价与边界。
- 复用既有管线，**不新写一条捷径**：`planSyncProbeSet`（快照定探测集合）→ `classifyModels`
  （逐个 1-token 探）→ `reconcileRoster`（只追加 `serving`、只升级元数据）。理由：直接拿
  `serving` 往名册里塞会绕过「探到才算 serving」这条既有纪律（快照只承诺「大概率能路由」）。
- 三个候选实现，取舍待裁：
  1. **服务端定时**（进程内 interval，默认每日一次）：无新基础设施对象，随服务重启复位；
     需与多副本/写锁共存（当前 `replicas=1` + `tryWithWriteLock`）。
  2. **集群 CronJob 打端点**：可观测（Job condition）、与发布解耦；但要在 `fd-infra-deploy`
     加对象，属 GitOps 面。
  3. **启动时一次**：最省，但只在重启时收敛，长跑进程会重新变旧。
- 无论选哪个，**失败必须静默保留现有名册**（沿用 `effectiveVolcesRoute` 的回退语义），
  且**不得缩减**名册（沿用 append-only）。

## Capabilities

### New Capabilities

- `ciyuan-roster-refresh`：名册刷新的节奏、代价上限与失败语义（不缩减、不绕过探测、
  刷新失败不得让模型选择器变空）。

### Modified Capabilities

（无——`ciyuan-capability-endpoint` 已授权用 `serving` 决定探测集合，本单不改其语义）

## Impact

- 代码（待裁后）：`llm-providers.js`（触发点）、可能 `server/index.js`（timer 装配）、
  测试；不碰计费与准入路径。
- 待裁（本单不替用户决定）：**节奏**（每日 / 小时 / 仅启动）、**落点**（进程内 timer 还是
  集群 CronJob）。两者都影响运维面，不能靠猜。

### 已量（2026-11-14，真机，用 `LLM_API_KEY`）

**一次全量探测的代价**（`services` 里 8 个 id、并发 4、`max_tokens:1`）：

- 8 个用 **20.8s**，单次 **2597ms**；按并发 4 外推 88 个 ≈ **229s / 88 个请求**。
  比原假设（约 33s）贵 7 倍，因为单次探测就慢——多数是被上游 503 拖到秒级。
- 控制组证明探测本身没问题：`deepseek-v4.1-flash`、`glm-5.3-flash` 都判 `serving`。

**名册该不该变大：要比的不是 85，而是「85 里真能应答的那些」**。
对**不在名册的 75 个**均匀抽 14 个：`upstream_down` 7 / `not_chat` 2 / `serving` 4 / `error` 1。
即约 **29% 能新增**（抽到的可新增项：`nvidia/nemotron-3.5-super-vl:free`、`hy4free`、
`spark-x2.6-4b`、`qiniu/conatus-free`）⇒ 全量刷一遍预期新增 **≈ 20 个**，不是 72 个。

三个由此得出的判断：

1. **`serving` 显著高估了可用性**（7/14 真调是 503 `service temporarily unavailable`）。
   这反过来证明既有「探到才算 serving」是对的——直接拿 `serving` 塞名册会塞进一半死 id。
2. **价值仍然成立但变小**：能多给用户约 20 个真能用的模型，且不依赖有人记得去点按钮。
3. **节奏可以更宽**：88 个探测 ≈ 229s、金额可忽略，但有一半时间在等 503；
   每日一次足够，**没有理由上小时级**（原提案把「每小时」列为候选，现按实测建议收窄）。

- 风险：探测期间对词元上游是一次小突发（并发上限 `PROBE_CONCURRENCY`）；词元不可达时
  整轮失败并保留旧名册——这三条都已有既有实现，本单不改。
