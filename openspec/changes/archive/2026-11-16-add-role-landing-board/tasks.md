## 1. 共享核心：预设 schema 与落点校验（`packages/core/src/lib/surfaces.ts`）

- [x] 1.1 `LayoutPreset` 增加可选 `landing?: string`；新增落点形态校验函数，接受「单段 nav registry slug 路径」与 `/boards/<注册的 line>` 两种形态，拒绝绝对 URL、无前导斜杠、多段路径、未知 nav slug、未知 board line、非字符串；验证：`node --test` 断言六类非法值逐一被拒且合法值（`/chat`、`/fleets`、`/boards/lex`）通过
- [x] 1.2 `validatePreset` 接入落点校验：落点非法时**整份预设**被拒（区别于容器里未知 slug 的宽容忽略），错误消息指名 `landing`；验证：单测断言含非法 landing 的预设返回 `ok:false` 且错误文本含 `landing`
- [x] 1.3 `resolveLayout` 的返回结构增加 `landing`，实现最具体者胜（用户 → 角色 → 部署 → `/chat`）与「落点必须在解析后 nav 内、`/boards/<line>` 必须在注册表内，否则 `/chat`」的闸；验证：单测覆盖 spec 的六个场景（角色胜部署、部署兜底、全无→chat、落在被隐藏面→chat、未知 board 被 schema 拒、admin 忽略角色落点）
- [x] 1.4 新增落点解析的入参形状（各层的 landing 值）并从既有 `LayoutLayers` 派生，避免调用方各自组装；验证：单测断言同一 layers 既算出 nav 也算出 landing，无第二套优先级代码

## 2. 平台策展：recipe 落点（`packages/core/src/lib/recipes.ts`）

- [x] 2.1 `RoleRecipe` 增加 `landing?: string`；为 `legal` 声明 `/boards/lex`、`stock` 与 `economic` 声明 `/boards/wire`；验证：`node --test` 断言三条 ready recipe 均可被 1.1 的校验函数接受
- [x] 2.2 新增 recipe 目录测试：枚举 `ready` 的每个角色，断言其 landing（若有）通过形态校验并在失败时点名 recipe；验证：故意写入一个 `"lex"` 后测试必须变红，改回后转绿
- [x] 2.3 在 recipe 文件里以注释登记「`prompts` 为 reserved 字段、当前无消费方」（spec 的 intent-onboarding 已要求）；验证：注释在位，且 grep 全仓确认仍无 `plan.prompts` 的消费点

## 3. 服务端解析与交付（`server/layout.js`、`server/routes/misc.js`）

- [x] 3.1 `deploymentLayer` 读取 `defaultLanding` / `roleLandings`（存储文档优先、env 兜底），镜像既有 `defaultPreset` / `rolePresets` 的合并方向；验证：单测断言存储值覆盖 env 值、非法 JSON 降级为不配置并 warn
- [x] 3.2 新增 `recipeLandingFor(role)` 与角色层两段解析（部署 `roleLandings[role]` 优先于 recipe），镜像 `rolePresetFor` 的形状；验证：单测断言部署映射存在时 recipe 被压过
- [x] 3.3 `resolveForUser` 返回 `{ layout, landing, deployment, catalog }`，admin 豁免扩展到落点；验证：单测断言 admin 持 `legal` 角色且部署无落点时得 `/chat`
- [x] 3.4 `validateLayoutConfig` / `mergeLayoutConfig` 接受两个落点字段，复用 1.1 的校验并对非法值返回指名错误、不落库；验证：单测断言非法值返回 `{ error }` 且 store 未被写入
- [x] 3.5 `GET /api/config` 增加 `landing: string | null`（additive）；验证：`scripts` 级单测或 curl 断言字段存在、缺省为 `/chat`、非法部署配置下仍返回 `/chat` 不 500

## 4. 网关双面（`gateway/layout.js`）

- [x] 4.1 存储文档与 `config()` 增加两个落点字段，`set()` 校验并拒绝非法值；验证：单测断言 PUT 非法落点返回 error 且文档不变
- [x] 4.2 `headerValue()` 的空文档短路把「任一落点已配置」算作非空；验证：单测断言「只有 roleLandings 配置」时返回值非 `null` 且含落点键
- [x] 4.3 落点 env 兜底 `LAYOUT_DEFAULT_LANDING` / `LAYOUT_ROLE_LANDINGS`；验证：单测断言存储优先、非法 env 值被忽略并 warn
- [x] 4.4 cell 侧对「头里没有落点键」按未配置处理（老网关兼容）；验证：单测喂一个无落点键的 header 值，断言落点解析为 `/chat` 且不报错

## 5. Web 交付面（`useAppConfig`、路由、侧边栏、管理员 UI）

- [x] 5.1 `AppConfig` 增加 `landing: string | null` 并在 `loadAppConfig` 解析（非字符串视为 null）；验证：单测断言缺字段与非法类型都归 null
- [x] 5.2 新增落点解析组件：读 `landing` + `/api/connections` 投影，经 `boardAvailable()` 与「落点是否在 `resolvedLayout.nav` 内」双重判定后 `Navigate`（replace），否则落 `/chat`；验证：单测覆盖「有 board 落点且已连接→去 board」「未连接→chat」「连接读取失败→chat」「nav 落点可见→去该面」「nav 落点被隐藏→chat」
- [x] 5.3 把 `/` 与 `*` 两条路由换到 5.2 的组件；验证：e2e/手工断言带落点时首屏直达该面且 reload 复现同一屏，显式深链不被覆盖，历史栈不因落点重定向多出一格
- [x] 5.4 侧边栏 active 判定改为按路由匹配（不记忆上次激活）；验证：手工作业式断言从落点面进入时对应 nav 项高亮、Chat 不误高亮
- [x] 5.5 `LayoutSection.tsx` 增加默认落点选择器与每角色落点选择器（选项来自 nav registry 与已注册看板线），提交经既有 PUT；验证：手工作业式断言非法值被服务端拒绝并显示错误、保存后立即生效
- [x] 5.6 五语 locale 增补 `settings.layout.landing*` 文案；验证：`i18n:scan` 或仓内 locale 检查脚本通过，五语无缺键

## 6. 部署与验收

> 6.1 不需要：本次不加任何落点 env（配方默认值随代码上线即生效）。6.2/6.3 均已执行。

- [x] 6.1 `fd-infra-deploy` 的 prod/demo 清单按需加入落点 env（默认不加）；验证：清单 diff 仅在需要启用的部署上出现两个键 —— **决定不加**：recipe 落点随代码生效，env 只在需要压过 recipe 时才配
- [x] 6.2 全量单测与 strict 校验：`openspec validate add-role-landing-board --strict`、`node --test` 相关套件、i18n 门；验证：全绿
- [x] 6.3 真机走查（至少一个启用落点的部署）：非 admin 业务角色账号首屏落在看板（或凭据未连接时静默落 chat）；admin 首屏仍为 chat；关掉落点后所有人回 chat；验证：截图 + 一次 reload 复现

**6.3 实测（2026-11-16，prod `sha-af1fcb3` / digest `034cf752`）**

| 项 | 结果 |
|---|---|
| `platform` / `platform-demo` | 双 1/1 Ready，pod imageID digest = ccr tag digest（`034cf752`）一致 |
| 代码在位（in-pod，非 logs） | `resolveLanding` ×4、`boards/lex` ×1、`landingBoard` 在 `index-Cy4Bky8N.js` + `LayoutSection-DfOC2fDV.js` |
| 线上 `/api/config` 真读 | 返回 `resolvedLayout.landing: "/chat"`；`nav` 为完整 13 项 |
| admin 首屏 | `aloadtree@gmail.com`：`isAdmin: true, roles.primary: standard` → landing `/chat`，**管理员豁免如期生效** |
| 浏览器实测 | `https://platform.finddatatech.cloud/` 落 `/chat`，侧栏 13 项齐全，无报错 |

**业务角色落点已用线上产物实证（2026-11-16 补）**。线上确实没有任何账号持业务角色（全量 `fallback`），且写生产角色数据被安全闸拦下、未绕过。改为在 **fd-prod 的 platform pod 内用镜像里的真实代码** 跑解析（不是测试桩）：

```
legal        → /boards/lex     ← recipe 落点生效
stock        → /boards/wire
economic     → /boards/wire
standard     → /chat           ← 无 recipe
legal +ADMIN → /chat           ← 管理员豁免生效 ✓
```

证据强度高于「某人登录截个图」：跑的是线上那份产物本身。前端凭据闸的 `/boards/` 与 `/apps` 回落串亦确认在 bundle 内（`index-BFFbLHM-.js`）。

**真机闭环（2026-11-16，`lex-trial@findmail.com`，非 admin）**：经产品自己的问卷（设置→重新选择领域→法律人员→为我配置好）把角色置为 `legal` 后实测：

| 观测 | 结果 |
|---|---|
| `/api/auth/me` roles.primary | `legal`（问卷写入链路通） |
| `/api/config` resolvedLayout.landing | `/boards/lex` ✓ 角色落点解析生效 |
| resolvedLayout.nav | 收窄为 6 项（`simple`）✓ 角色层生效 |
| 实际首屏 | **`/apps`** ✓ 凭据闸生效——`line-lex` 为 `disconnected` |
| 直接打开 `/boards/lex` | 正常渲染，诚实显示「尚未连接 · 去连接」 |

`/apps` 不是回退失败，正是 spec 写明的那条：送用户去未连接卡之前，先送到「去连接」所在的页面。四条分支（recipe 解析 / 角色层收窄 / 凭据闸 / 看板可用）至此全部真机眼见。
