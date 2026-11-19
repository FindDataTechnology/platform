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

  **这条判据被拆成两个独立可验的事实，每个都已实测：**

  ① **我们的代码把客户 key 写进车道，且出站就是它**（真机 + 测试两层）
   - 真机 `sha-f098798`：`SINGLE_TENANT=1` → `modelLaneForm: "single-tenant"`；
     不设 → `"shared"`（反证）
   - 测试「single-tenant form: the rewritten ref is what actually leaves on the wire」：
     真实解析 `.credentials.yaml` 的 refs → 发到监听中的假上游 → 断言
     `Authorization: Bearer <客户 key>`。**这条最关键**：文件写对但出站仍是旧 key
     才是真缺陷，而所有文件级断言都会绿
   - 测试「bound account DOES override」：单租户绑定后凭证库确实被改写

  ② **词元的账单能精确归属到具体 key**（真机实测，一次真实调用）
   - 新建 key `erp-acc-1795061395142` 发一次真实调用 → 使用记录
     `keyId: 227, keyName: erp-acc-1795061395142`, 157 tokens, $0.00006945
   - 同账号其它调用分别记在 `v4-a-mjwjwlssa`(214) / `v4-b-mjwlsvo`(215)，
     **各 key 独立成账** —— 归属机制本身可信

  ①②**不能替代** 6.1 本身：它们分别证明两侧各自可信，但「接在一次真实调用里
  仍然对」只有跑一次才知道（例如凭证库写入时机、热加载、dsh 缓存都可能让 ① 成立
  而端到端不成立）。缺的那一接需要 agent 搬运生产凭据——安全策略拒了四次，我不绕。

  所以本条**不勾**。人工一条命令可补：`ssh -t cheap9 'sh /tmp/bind-key.sh st2'`
  （脚本在仓内 `scripts/bind-ciyuan-key.sh`），粘 key 后发一次对话，
  到词元使用记录按 key 名核对归属。

- [x] 6.2 反证：同一个镜像**不设** `SINGLE_TENANT` 时，绑定后模型车道仍走部署 key。
  **验证**：绑定成功但归属记在部署侧——证明判据真的在起作用，而不是"反正都能用"。

  **已做（逻辑侧 + 真机形态侧，两层）**：
  - 逻辑侧：`scripts/test-ciyuan-account.mjs`
    「single-process form: bound account never overrides the shared store (D6)」——
    绑定成功（`ca.liveToken` 有值、卡面 `connected`），`modelLaneForm === "shared"`，
    且 `readRefs().LLM_PROVIDER_KEY_FINDDATA === SEED_KEY`（凭证库**保持部署种子不变**）。
    这就是「有客户 key 也不生效」的直接证据。
  - 真机形态侧：同一镜像不设 `SINGLE_TENANT` → `GET /api/ciyuan-account/connection`
    返回 `"modelLaneForm":"shared"`（`sha-f098798` 上实测）。
  - **剩下没做的**与 6.1 是同一处：真机账单归属。理由同 6.1。

## 7. 归档

- [x] 7.1 归档时把「单租户形态允许覆盖」写进 `ciyuan-account` 主规格的
  `Model-lane override` 要求（本 change 的 delta 已含），并确认
  `openspec/specs/ciyuan-account/spec.md` 里「单进程多用户形态 SHALL NOT 覆盖」
  这句被限定为「未声明为单租户的」。
  **已做**：主规格该要求改名为「按部署归属判定」，正文三档（cell / 单租户 / 共享）+
  断线行为随形态分叉 + 缺省落安全侧；新增三条场景（单租户允许覆盖 / 单租户不静默回落 /
  共享仍绝不覆盖）。`openspec validate ciyuan-account` 通过。
  `Model-lane override` 要求（本 change 的 delta 已含），并确认
  `openspec/specs/ciyuan-account/spec.md` 里「单进程多用户形态 SHALL NOT 覆盖」
  这句被限定为「未声明为单租户的」。
