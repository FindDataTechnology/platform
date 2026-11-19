# Tasks — single-tenant-model-lane

> 判据的核心不是「让机房版能覆盖」，而是**让判定维度正确**：从「是不是 cell」
> 换成「属于几个客户」。改任何一行前先确认缺省行为没动（未声明 = 共享）。

## 1. 归属判据

- [x] 1.1 新增纯函数 `deploymentForm(env)` → `"cell" | "single-tenant" | "shared"`。 **已做**：`lib/deployment-form.js` 的 `deploymentForm(env)` + `scripts/test-deployment-form.mjs` 10 臂（含 cell 优先、1/true/yes/on 四种真值写法、未设/空/0/false/random 一律 shared）。提交 `326a1edaf`。
  解析顺序：有 `CELL_USER_EMAIL` ⇒ `"cell"`；`SINGLE_TENANT` 为真值 ⇒ `"single-tenant"`；
  其余 ⇒ `"shared"`。**验证**：单测六臂（cell 优先于 SINGLE_TENANT / SINGLE_TENANT=1 /
  `"true"` / `"0"` / 未设 / 空串），断言未设与不可识别的值一律落 `"shared"`（错的一侧必须是
  「不生效」）。
- [x] 1.2 用 `deploymentForm` 替换 `modelLaneForm`，保持 `/api/connections` 返回的 **已做**：`modelLaneForm` 改为 `deploymentForm(envOf(ctx))`，`/api/connections` 的 `modelLaneForm` 字段名不变、值域扩三值；前端类型 `packages/core/src/api/extensions-api.ts` 同步。提交 `a60c66601` + `5017d7343`。
  `modelLaneForm` 字段名不变（前端与外部契约依赖它），值域扩为三值。
  **验证**：`scripts/test-ciyuan-deployment-form.mjs` 断言三种形态各自的返回值；既有
  ciyuan 相关单测全绿。

## 2. 覆盖层

- [x] 2.1 覆盖判据从 `ctx.cellUserEmail` 改为 `deploymentForm(ctx.env) !== "shared"`。 **已做**：`rewriteModelLane` 里 `form === FORM_SHARED` 直接 return（D6 守卫不放松）。测试两臂互为对照：单租户会写覆盖、未声明不写。
  **验证**：单测断言 `single-tenant` 形态会调 `ensureCredentialsStore`，`shared` 不调。
- [x] 2.2 单租户的归属身份按 design D2 解析（`CELL_USER_EMAIL` → 绑定时身份 → **已做**：`modelLaneOwner` 三级解析 + 一条专门的「行业线变量不得当身份」断言。
  `owner@local`）。**验证**：三个来源各一臂，断言选中的键；另断言**不**用 `ERP_TENANT_ID`
  之类行业变量当身份（那会让不同线互相污染）。
- [x] 2.3 `ensureCredentialsStore({ cellOwnerEmail })` 在单租户下传入解析出的归属身份。 **已做**：单租户传解析出的归属身份，shared 提前 return（不调用 ensureCredentialsStore）。
  **验证**：断言传入值；`shared` 下断言不调用（与今天逐字节相同）。

## 3. 断线语义分叉

- [x] 3.1 单租户形态下 key 失效/词元不可达时**不回落**部署 key，如实报不可用。 **已做**：`ensureCredentialsStore` 新增 `denySeedFallback`；单租户下无可用 key 时**移除**词元 refs 而非留种子。两条对照测试：单租户+401 ⇒ ref 被移除；cell+401 ⇒ 回落种子（D8 语义不变）。提交 `2ad27b9df`。
  **验证**：单测两臂——`cell` 形态仍回落（D8 原行为不变）；`single-tenant` 形态不回落且
  错误信息含「词元不可达」或「凭证失效」。
- [x] 3.2 断开（主动 disconnect）在两种形态下都移除覆盖。**验证**：断言凭据文件回到种子。 **已做**：主动断开传 `explicitDisconnect: true`，恢复种子。**wrap 时发现这条区分原本没做**——第一条单租户测试直接红了才补上。断开是用户意图不是故障，两者必须分开。
  （主动断开与「被动失效」是两件事，别混：前者是用户意图，后者是故障。）

## 4. 产品面文案

- [x] 4.1 `CiyuanAccountConnectPanel` 按三值渲染：`single-tenant` 显示「模型车道按你的 **已做**：`CiyuanAccountConnectPanel` 三态渲染 + `laneSingleTenant` 五语补全；`data-lane-form` 属性便于断言。提交 `5017d7343`。
  词元额度计费；断开后对话不可用（本部署不提供平台额度）」；`cell` 与 `shared` 保持原文案。
  **验证**：组件测试或 e2e 断言三种形态的 `data-testid="ciyuan-account-lane-note"` 文案。
- [x] 4.2 单租户下**不**显示「仅用于运维工具」——那句话在机房版是错的（它暗示绑定没意义）。 **已做**：单租户不再走 `laneShared` 那句话。

## 5. 交付包声明

- [x] 5.1 `fd-appliance/tenants/erp/compose.yaml` 的 paas service 加 `SINGLE_TENANT: "1"`， **已做**：`tenants/erp/compose.yaml` 的 paas service 加 `SINGLE_TENANT: "1"`，注释写清「一个客户一个实例才设它」与缺省方向。提交 `b274299`。
  与 `AUTH_MODE`/`CLOUD_MODE` 的「形态声明」并列。
  **验证**：`grep` 该行存在；`docker compose config` 能解析。
- [x] 5.2 `tenants/erp/OFFLINE-DEGRADATION.md` 更新：断网降级里「LLM 不可用」的表述要 **已做**：`OFFLINE-DEGRADATION.md` 新增「两种『LLM 不可用』不是一回事」一节，分表列「没绑」与「绑了但不可达」两种成因及客户该做什么；售前口径加第 3 条（额度走客户自己的词元账号）。提交 `b274299`。
  区分「没绑客户账号（我方无额度 ⇒ 不可用）」与「绑了但词元不可达（报不可达，不回落）」。
  **验证**：文档含这两句且互相不矛盾。

## 6. 真机验收

- [ ] 6.1 单租户形态真机跑一遍：起栈（`SINGLE_TENANT=1`）→ 绑一个真实词元账号 →
  发一次模型请求 → 到词元侧对账确认**计费主体是客户账号**而不是部署 key。
  **验证**：词元 `usage_logs`（或等价账本）里该次调用归属客户账号；这条是整件事的判据，
  前面的单测都只是它的必要条件。

  **已做到哪一步（2026-11-19，出片 + 真机）**：
  - 出片：`ccr.ccs.tencentyun.com/law-bench/platform:sha-f098798`（digest `sha256:b688a358…`），
    快照基线 `af681a4e7`，`8ecba863d` / `4a5f8d82d` 均经 `merge-base --is-ancestor` 确认是祖先。
  - 真机形态：cheap9 起容器 `SINGLE_TENANT=1` → `GET /api/ciyuan-account/connection` 返回
    `"modelLaneForm":"single-tenant"`；同一镜像不设该变量 → `"shared"`（**反证成立**，
    证明判据真在起作用）。`lib/deployment-form.js` 确实在镜像里。
  - 机制层：`scripts/test-ciyuan-account.mjs` 24 条全绿，含一条**出站断言**——
    真实解析 `.credentials.yaml` 的 refs 并发到监听中的假上游，断言
    `Authorization: Bearer <客户 key>`（文件写对但出站仍是旧 key 才是真缺陷，
    而所有文件级断言都会绿）。

  **卡在哪**：最后一步要给 `POST /api/ciyuan-account/connect` 一个真实的词元账号密码
  （代码走 `/api/v1/auth/login` 的邮箱+密码，不是 OIDC）。密码无法在不落明文的前提下
  交给容器；安全策略也正确地拦了。这一步必须由人跑一次，或明确授权传密码。
- [ ] 6.2 反证：同一个镜像**不设** `SINGLE_TENANT` 时，绑定后模型车道仍走部署 key。
  **验证**：绑定成功但 `usage_logs` 记在部署账号上——证明判据真的在起作用，而不是"反正都能用"。
  **已做过形态那一半**：同一镜像不设 `SINGLE_TENANT` ⇒ `modelLaneForm === "shared"`，
  且单测断言该形态下 `rewriteModelLane` 提前 return（不碰共享凭据文件）。剩的是
  「绑定后账单仍记部署 key」这一步，与 6.1 同一个阻塞。

## 7. 归档

- [ ] 7.1 归档时把「单租户形态允许覆盖」写进 `ciyuan-account` 主规格的
  `Model-lane override` 要求（本 change 的 delta 已含），并确认
  `openspec/specs/ciyuan-account/spec.md` 里「单进程多用户形态 SHALL NOT 覆盖」
  这句被限定为「未声明为单租户的」。
