# Tasks — erp-tenant-from-session

## 1. 绑定表与解析

- [x] 1.1 `loadIdentityBindings` 的字段白名单加 `tenant`（可选，字符串）；非法值（非字符串/空串）按「无绑定」处理而不是抛错。验证：`scripts/test-erp-identity-bindings.mjs` 覆盖「合法 tenant / 缺字段 / 空串 / 非字符串 / 大小写与空格归一」五臂。
  - **前置修正（实测发现，不修则本任务做完也不工作）**：`erp-proxy.js:79` 有 `if (Object.keys(clean).length) out[email] = clean;` —— 只写 `tenant` 而不写任何角色的一条绑定会因 `clean` 为空被**整条丢弃**。改成按「tenant 或任一角色存在」判定保留。验证：单测「`{tenant:"a"}` 无角色」这一条必须被保留（负向对照：改回旧判定则该测试红）。
- [x] 1.2 新增纯函数 `resolveTenant(email, bindings, deploymentTenantId)`：绑定表 → 缺省 → `null` 三级。验证：单测六臂（有绑定 / 无绑定有缺省 / 无绑定无缺省返回 null / 绑定表空对象 / email 为 null / 归一化生效）。
- [x] 1.3 `resolveIdentityHeaders` 改签名：`tenantId` → `deploymentTenantId`，内部先算租户再注入。验证：既有 `test-erp-proxy*.mjs` 全绿；新增断言「绑定表无 tenant 字段时，注入值 == deploymentTenantId」（零行为变化的硬证据）。

## 2. 拒绝语义

- [x] 2.1 有会话但解析不出租户（无绑定、无缺省）时返回 `403 { code: "tenant-unbound" }`，消息写清「缺少租户绑定，请联系管理员或设置 ERP_TENANT_ID」。验证：单测断言状态码、code 与消息含关键字；断言**不注入** `x-erp-tenant`（不是空值注入）。
- [x] 2.2 无会话路径保持 401 不变。验证：单测断言无会话 → 401，且**不**走到租户解析（用 spy 断言 `resolveTenant` 未被调用）。
- [x] 2.3 绑定表损坏（缺失/非法 JSON）时按空表运行：有缺省则回落缺省，无缺省则 403。验证：两个用例分别断言。

## 3. 安全边界

- [x] 3.1 客户端自带的 `X-ERP-Tenant` 必被覆盖。验证：单测「客户端带 other-tenant + 会话绑定 tenant_a → 上游收到 tenant_a」；再断言客户端值不出现在上游请求头的任何位置。
- [x] 3.2 两个会话得到不同租户且互不可见。验证：单测构造 A/B 两个 `req.user`，断言注入的租户头不同；这一条不改上游，只证明平台侧算对了。
- [x] 3.3 一人多租户不支持且表现明确：同一邮箱在不同请求中恒得同一租户（绑定表只存一个值）。验证：断言两次请求注入值相同；文档里明写「一个会话一个租户」。

## 4. 零行为变化验证（现有单租户部署）

- [x] 4.1 现有生产绑定表（无 `tenant` 字段）跑一遍，断言注入的租户头逐字节等于 `ERP_TENANT_ID`。验证：从集群取真实 `erp-identities.json` 作 fixture 跑单测；断言结果与变更前的实现输出相同（可用旧实现做对照）。
- [x] 4.2 端到端：`/erp/supply-chain/v1/*` 任一读接口在变更前后返回相同的响应体。验证：生产 pod 内变更前后各调一次，比对响应（记录在案）。**改用了比「线上调一次」更强的判据**：`scripts/test-erp-proxy-zero-change.mjs` 在同进程里并排构造「变更前实现」与「变更后实现」两个代理，同一请求跑四条臂（GET / GET+查询串 / POST+JSON 体 / 伪造身份头），断言上游收到的字段与响应体相同。理由：线上只能调变更后的那一次，拿不到「变更前」的对照臂，比对无从谈起；并排双实现才有对照。真机侧证的是另一件事——代码确实在现网镜像里（`sha-92a2ae1` 的源 `e9cdd4aa6` 含 `5dd16d7d0`）。

## 5. 出片与上线

- [x] 5.1 出片并按标准线上产（`fd-build-channel` 判路 → 快照 → 构建 → relay 落地 ccr 实证 → tag bump → ArgoCD）。验证：pod Ready 后调 ERP 接口返回预期。**已上产**：现网 `sha-92a2ae1`（src `e9cdd4aa6`，含本 change 的 `5dd16d7d0`）。
- [x] 5.2 **上线说明**：本 change 完成后平台侧能算出每会话的租户，但**只有一份上游** `fd-erp-vertical-api`，它是一进程一租户——因此除缺省租户外，其它租户会被上游 403。该限制 MUST 写进 release note 与运维手册，MUST NOT 让运维以为改完即支持多租户。验证：release note 含该段；运维手册同段。**已写**：`fd-erp/docs/erp-multitenancy-release-note.md`，release note 与运维手册共用同一份（避免两份口径漂移），第 2 节「还没成立的多租户」正是这段。

## 6. 与内核侧的接合

- [x] 6.1 断言租户标识字符串在两侧一致：本侧注入的 `x-erp-tenant` 与内核侧 `schema_for()` 接受的 slug 白名单（`[a-z0-9_]`、≤32）对齐。验证：单测用一组边界值（合法/中文/超长/含连字符）过本侧解析，再断言内核的 `schema_for` 对同一组值给出「接受/拒绝」的一致判定；两侧不一致即红。**已做，且发现并修了一处真缺口**：平台侧此前**完全不校验**租户形状，绑定表写 `百度` 会原样注入、直到上游才以 `TENANT_DENIED`/`INVALID_ARGUMENT` 冒出来——那是把配置错误伪装成业务错误，运维照着查数据永远查不出。新增 `isValidTenantSlug()`（`erp-proxy.js`，与内核 `SLUG_PATTERN`/`MAX_SLUG_LEN`/`default` 逐字对齐），形状不合即在平台侧返回 `400 invalid-tenant` 且**不调用上游**。
  判据形式：两侧各存一份 12 值清单（本侧 `scripts/erp-tenant-slug-cases.json`、内核 `tests/erp-tenant-slug-cases.json`），各自 CI 断言自己实现与清单逐值一致（`test-erp-proxy.mjs` 3 条 + `test_tenancy_schema.py` 1 条）；两份清单是否相同由工作区 `scripts/check_erp_tenant_slug_contract.py` 判，已实证双向能红（翻转一条判定 → rc=2 点名「'acme' 两侧判定相反」；删一条 → 点名「只在平台侧存在」；复原 → rc=0）。
  为什么不是「一个文件两侧读」：两个仓 CI 各自只 checkout 自己，读不到对方路径。
- [x] 6.2 契约写进两个 change 的 design 交叉引用（本文件 D5 ↔ `erp-tenant-schema-isolation` 的 D2）。验证：两份 design 互相引用对方的 change 名。**已做**：本 change D5 与 `erp-tenant-upstream-routing` D5 各自补了接合点段；`erp-tenant-schema-isolation`（已归档）D2 也补了反向引用三方的段落。
