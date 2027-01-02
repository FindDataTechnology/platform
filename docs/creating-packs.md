# 创作与发布智能体（Creating Agents）

从零做一个智能体（agent）并发布到智能体市场。本文是创作者深度指南；壳内 `#/docs` 的
「创作」块是一句话级入口，遇到细节回到这里。

## 0. 前置

- **身份**：发布需要 `creators` 组（Logto 组织）。开通方式：市场侧运营在 Logto 管理台
  （`auth-admin.finddatatech.cloud` → Organizations → `creators`）把用户加入。浏览、订阅、
  安装不需要该组。
- **工作台**：组装与发布都在壹座（或 FACET 域直连登录，同一身份）完成；草稿存在你自己的
  cell 里，发布前不对任何人可见。

## 1. 智能体是什么

智能体 = **技能（内联内容）+ MCP 引用（只引注册处条目）+ 角色（persona）** 的版本化清单。
装一个包，它的部件一起到位；每装一次取一个确定的版本快照。

内容边界（发布门强制，设计上有意收窄）：

- **技能**内联全文，不引外部文件；
- **MCP 只能引用注册处已注册的 server**（`registryName` 引用，不能写端点/命令——
  一个包永远无法引入运营者没注册过的服务）；
- **角色仅限 persona**（人设文本 + 可选服务契约），不能携带 baseUrl/模型/凭据。

**统一模型锚（agent-document）**：上面三件就是平台唯一组合模型「智能体文档（Agent Document）」的三个桶——角色（persona）+ 技能（skills）+ MCP 工具（mcp），作为一个不可分的创作与展示单元；行为契约见 `openspec/specs/agent-document/spec.md`。同一份文档有四个发射口：①自建预设（cell 本地，不过发布门）②智能体草稿（→ 市场发布门）③团队模板（→ 部署）④蓝图（→ 批准/铸造/迭代）——四个发射口过同一套既有校验器；编辑面可以合一，四条生命周期各自独立。

## 1.5 命名与类型规约（2026-10-27 起）

- **种属词**：分发单元一律「智能体」（en: Agent），市场=「智能体市场」。旧称「功能集」「能力包」停用——`pack` / `packId` / `packRef` 只作代码与接口的内部标识，不再是对外说法。
- **包名自由**：发布门**不审核显示名的后缀或词形**——「套件 / 工坊 / 分身」等历史后缀不再承担任何类型语义，起名只管表达。
- **类型唯一通道 = 市场徽章**，由 manifest 结构自动推导，作者无法自报或覆盖：
  带 `fleet`/`cluster` 组织块 → **蓝图**；含 `facade` 块或带服务契约（serving）角色 → **分身**；
  有角色无组织块 → **助手**；纯技能/MCP 捆绑无角色 → **工具**。
- 官方五枚舰队种子已换显示名：公司式舰队→AI 公司、内容工厂舰队→内容流水线、
  情报站舰队→晨报情报站、投研晨会舰队→投研晨会、客服护航舰队→客服班组。

## 2. 三条组装路径

### 2.1 壹座内手工组装（从零开始）

设置 → 智能体 → 我的 → 新建智能体：

1. 填名称（≤80 字）、描述（≤2000 字）、标签（≤10 个，每个 ≤24 字）；
2. **技能**：贴 SKILL.md 正文（技能名匹配 `[A-Za-z0-9._-]`、1-64 字符，描述 ≤300 字，
   正文 ≤64KB，每个包 ≤10 个技能）；
3. **MCP 引用**：从选取器勾选注册处 server（≤5 个）；可选收窄工具面（`allowTools`
   工具清单，≤64 个名字——空收窄会被拒；不填 = 该 server 全量工具面）；
4. **角色**：persona 文本（≤16KB，每个包 ≤3 个）；带服务契约的角色可以部署成
   Agent 服务（协议标识 + 可选卡片声明/工作节奏/回合预算——都是声明，不是运行时配置）；
5. **可选**：三步使用指南（`guide`，恰好三步，标题 ≤60 字、正文 ≤500 字，详情页原样渲染）；
6. 保存草稿 → 发布。发新版本 = 编辑同一草稿再发布（见 §4）。

### 2.2 自建预设一键流（有对应 preset 时推荐）

设置 → 自建预设 → 行内「发布并部署」：服务端把预设转成草稿——技能中「你自己的技能 +
部署基线」内联带走，其他包的技能不带；MCP 引用能对上市场目录的按 registryName 存下，
对不上的不带。**转换结果附一份报告**：带走了什么、还需替换什么——照报告补齐后发布。

### 2.3 manifest 直发（我的发布）

FACET 账号菜单里的「我的发布」（`#/mine`，深链照旧可用）提供 manifest 直发入口：把完整 manifest
JSON 提交给发布端点，校验错误原样返回。适合脚本化/批量发布；与上面两条路径过同一道发布门。

## 3. manifest 形状（速查）

```json
{
  "name": "包名（必填，≤80 字）",
  "description": "描述（≤2000 字）",
  "notes": "版本说明（可选，≤500 字，随版本不可变）",
  "tags": ["标签"],
  "category": "垂类 slug（可选，[a-z0-9-]{1,32}）",
  "visibility": "public | private（默认 public）",
  "skills": [{ "name": "skill-name", "description": "≤300 字", "content": "SKILL.md 正文" }],
  "mcpServers": [{ "registryName": "fd-open-data-mcp", "allowTools": ["read"], "requiredGroup": "legal" }],
  "connector_bindings": [{ "key": "wms", "provider": "wms", "providerRole": true, "allowOperations": ["read"], "connectionHint": "在连接器里连上你的仓储系统" }],
  "agents": [{ "id": "agent-id", "name": "角色名", "persona": "人设文本", "serving": { "protocol": "a2a" } }],
  "guide": { "steps": [{ "title": "准备", "body": "..." }, { "title": "提问", "body": "..." }, { "title": "获得", "body": "..." }] }
}
```

约束速查：技能 ≤10（名 `[A-Za-z0-9._-]`，描述 ≤300 字，正文 ≤64KB）；MCP ≤5；
角色 ≤3（id 不得落在 `user.` 保留命名空间）；标签 ≤10；`notes` ≤500 字；连接器绑定 ≤32。

### 3.1 多语言显示（可选，add-pack-locale-tracks）

**中文是主轨**：上面所有显示字段的字符串就是中文，永远必填；旧包零改动。

要出英文副轨，加一个**顶层 `i18n` 叠加块**——基字段形状不变，只覆盖想翻的显示字段；
缺某语言或某字段一律回落中文，不需要写回落表：

```json
{
  "name": "政心盯梢集群",
  "description": "……",
  "guide": { "steps": [{ "title": "准备", "body": "…" }, { "title": "提问", "body": "…" }, { "title": "获得", "body": "…" }] },
  "i18n": {
    "en": {
      "name": "Policy Sentinel Cluster",
      "description": "…",
      "guide": { "steps": [{ "title": "Prepare", "body": "…" }, { "title": "Ask", "body": "…" }, { "title": "Get", "body": "…" }] },
      "skills": { "intel": { "description": "Collects intelligence" } },
      "agents": { "watch": { "name": "Watch Post" } }
    }
  }
}
```

规则（发布门逐字段点名报错）：

- locale 键为小写 BCP-47（`en`、`en-US`、`ja`…），**不得写 `zh`**（中文在基字段）；
- 只能覆盖已声明的字段/实体：`guide.steps` 按索引且**三步整组翻或整组不翻**；
  `skills` 按技能名、`agents`/`bots` 按 id、`card.skills` 按能力 id；
- 覆盖值遵守与基字段相同的长度帽；`description` 与 `guide` 正文另受 **3:1 长度比率**约束
  （任一侧不足 20 字符不施比率）——防「贴错语种/贴错内容」，正常翻译不受限；
- **en 副轨禁辞同扫**：绝对化替代宣告（如 "replace all human work"）会被发布门拒绝
  （与营销物料审计同一规则）；中文基轨本版本不扫。
- 集群模板的显示字段走 `fleet.i18n`（`{ "en": { "name": …, "members": { "<ref>": { "title": …,
  "kpiSlots": { "<slotKey>": { "label": … } } } } } }`）；岗位 `promptTemplate`/persona 属内容层，不可本地化。

**消费方接法**：市场与安装读面接受 `?locale=<tag>`（无参时看 `Accept-Language`，再缺省中文）。
未覆盖的语言永远得到中文——旧客户端不传 locale 的响应与今天逐字节一致；FACET 市场页等外部
消费方零改动可用，需要副轨时自己带上 `?locale=`。搜索本版本仍是中文检索（英文文本不建索引）。

### 3.2 记忆声明（可选，add-pack-memory-declaration）

团队制品至今只能说「我会什么」，说不了「我怎么记事」——怎么记事只能靠部署运维口头约定。
加一个可选的顶层 `memory` 块，四个轴各答一个问题：

```json
{
  "memory": {
    "store":   { "home": "member" },
    "read":    { "scope": "own+shared", "budget": 1200 },
    "write":   { "authority": "shared" },
    "process": { "distill": "on", "promote_after": 3, "cold_after_days": 90 }
  }
}
```

| 轴 | 回答 | 取值 |
|---|---|---|
| `store` | 存在哪个粒度 | `home`: `fleet`（团队共享）/ `member`（每人一份）/ `person`（归到人根） |
| `read` | 召回什么、多大预算 | `scope`: `own+shared` / `shared` / `off`；`budget`: 64–2000 |
| `write` | 我这个角色的结论算不算数 | `authority`: `private` / `shared` |
| `process` | 怎么处理 | `distill`: `on` / `off` / `inherit`；`promote_after` ≥1；`cold_after_days` ≥0 |

**三条最容易踩的**：

1. **`store.home` 只写枚举，不写地址。** `"d/mypack/agentA"`、`"/var/lib/..."`、`"sqlite:///..."`
   一律拒收（`store_home_addressed`）。落在哪个命名空间由成员物化时的身份决定——一个能跨客户
   分发的制品若能指定地址，就能写进别人的库。这与 MCP 引用不能带 url 是同一条边界。
2. **不写就是继承，不是「关掉」。** 任何一个轴、任何一个子键都可以省略；省略的由上一层
   （部署默认）补齐。全部省略 = 与今天逐字节一致。
3. **`read.scope` 没有 `own`。** 想要「只读我自己的」会发现它被拒，理由不是拼错：读面只区分
   `own+shared` 与其余，声明 `own` 会连团队 shared 一起读——读得比声明的多。这个取值等到有人
   能按字面执行它才会进词表。

**每个 agent 也可以单独声明**（`agents[].memory`），按 agent → pack → 部署默认继承；老写法
`agents[].memory_scope: private|shared` 继续有效，它是 `write.authority` 的简写，两者同时写且
不一致会被拒收（`memory_authority_conflict`）。

**四轴里当前只有 `process.distill` 真有消费方。** 其余子键能声明、能解析、读面会显示它们，但这一版
没有任何代码执行它们——所以读面把它们标成 `executed: false`。看到这个标记就是「写下了，但还没人
执行它」，不要当成已经生效。这是 2026-11-13 逐条查代码后的实测表，不是推测：

| 子键 | 有没有消费方 | 证据 |
|---|---|---|
| `process.distill` | **有** | fd-memory 调度器读 `d-<pack>` 根策略行：`distill: off` 之后不调 `/distill` |
| `process.promote_after` | 无 | 晋升车道按 tier 与游标选页，没有「被看过几次」的逐页计数可作阈值 |
| `process.cold_after_days` | 无 | 没有冷存/淘汰面 |
| `store.home` | 无 | 成员物化时命名空间恒为 `d/<pack>/<agent>`，**不读** `home` |
| `read.scope` / `read.budget` | 无 | 注入梯子读的是成员知识画像（cell 默认 + `fleets.knowledge_profile`），不读 pack 声明 |
| `write.authority` | 无（设计如此） | 没有运行期闸；按规格它只由「正文纪律（`agents[].memory.guidance`）+ 清单校验」承载 |

**`write.authority` 是特例，别读成「写了就会拦住」**：它表达的是「你的结论对别人算不算数」，
落点是提示词里的纪律文本与发布校验，不是一个运行期开关。把它当成访问控制会失望。

**`knowledge.memory` 与 `memory.read` 是同一个轴的两个写法**（老蓝图沿用前者）。两者都写时
必须一致，不一致会被拒收而不是二选一。

**去哪儿看生效值（两个面，别混）**：

- `GET /api/memory/declaration?packId=<pack 的 id>` —— **pack 要求什么**。数据来自已安装的清单，
  记忆服务挂了也照常出表；四个轴各一行四列（`declared` / `inherited_from` / `effective` /
  `executed`）+ `not_executed` 清单。上面那张表里标「无」的行，在这里会看到 `executed: false`。
- `GET /api/memory/policy?packId=<pack 的 id>` —— **记忆服务里实际存着什么**。只有 process 轴
  （服务只实现这一轴），另外带 `stored_invalid`（带外坏行）。

只看第二条会以为 pack 什么都没声明——因为服务从不存作者侧那三个轴，这正是要分成两个面的原因。

**看到 `stored_invalid` 或某行带 `invalid` 就说明有坏行**：写入面会拒坏文档，所以坏行只可能
来自带外（旧版本写的、手改的、从校验存在之前的备份恢复的）。未知键没有行可挂，只会出现在顶层
`stored_invalid`；值解析不了的那条会进到行里，行上带 `invalid`——那时**不要把这个 `effective`
当成生效值**，先把那一行修掉或清掉。

**注意作用域**：`process` 轴落在 pack 的记忆根（`d-<pack>`），不是某一个团队。同一个 pack 被
不同所有者各落地一个团队时，它们共用同一个根、同一份策略——这是记忆中台既有的粒度（成员命名
空间本来就是 `d/<pack>/<agent>`）。所以响应里带 `policy_root` 与 `scope: "pack"`；看到它别
理解成「只影响我这一个团队」。想改这一份，就是改所有落自该 pack 的团队。

校验器：`lib/pack-memory.js`（发布门与安装门共用同一份，纯函数、零依赖）。

### 3.3 连接器绑定（可选，add-connector-bindings / add-served-agent-connector-access）

**它解决的是另一件事**：`mcpServers` 引用的是**我们的** server（供给），`connector_bindings`
声明的是**客户自己的**外部系统（授权）。一个被服务出去的分身要在自己的回合里读客户自己的
仓储 / CRM / 工单系统，就走这条：平台在部署期铸一枚**按绑定收窄的令牌**，调用时经万星连接器
（`open-connector-mt`）中介，模型只看到 binding 的名字，看不到令牌——它对外的两个工具是
`connector_bindings`（有哪些）与 `connector_call`（调哪一个）。

```json
"connector_bindings": [
  {
    "key": "wms",
    "provider": "wms",
    "providerRole": true,
    "allowOperations": ["read"],
    "connectionHint": "在连接器里连上你的仓储系统",
    "external_system": "仓储管理系统",
    "note": "只读：库存与在途"
  }
]
```

**键是闭集**（写错直接是发布错误，不是被忽略）：

| 键 | 必填 | 语义 |
|---|---|---|
| `key` | ✔ | 包内唯一，1–64 字 `[A-Za-z0-9._:-]`；运行时按它定位绑定 |
| `provider` | ✔ | 连接器目录里的服务 id；`providerRole: true` 时改成 kebab-case **角色名**（如 `wms`），实际系统由用户按身份自己选 |
| `allowOperations` | 二选一 | 非空数组：`"read"` / `"write"`（可写成 `{provider, operationType}`）。**`destructive` 不可授** |
| `allowActions` | 二选一 | 非空数组，**更精确的**动作级规则串（不含空格）；与 `allowOperations` 一样是授权范围 |
| `providerRole` | | 布尔。为 `true` 时 `provider` 是角色名，且**不许**带 `alternativeProviders`（映射的角色只有一个答案） |
| `alternativeProviders` | | 备选服务 id 数组；`allowOperations` 里的 `provider` 必须在本绑定声明过的 provider 里 |
| `optional` | | 布尔。`true` = 这件事由用户自己决定，**部署期不代铸**——注意后果：**分身从此也用不了它**（中介只认部署期密钥 `deployment_secrets`，没有回落到人手授的令牌这条路），所以**想让分身代调就别标 optional**；optional 只对用户自己在壹座里操作有意义 |
| `connectionHint` | | **期望连接的名字**：客户有多个同 provider 的连接时，优先挑名字等于它的那条（对不上就用第一条）。不参与校验 |
| `external_system` / `surface` / `direction` / `credential` / `note` | | 写给客户看的人读字段，**从不解析、从不参与判定**。会显示在 设置 → 连接 →「已装应用的连接器需求」的授权行上：`external_system` 当行标题，其余按「用途 · 方向 · 凭据 · 备注」拼成一行副文 |

**`allowOperations` 与 `allowActions` 至少写一项**——没有隐式全权，不写就是发布错误
（`connector_binding_scope_missing`）。**`status` / `provider_status` 不可写**：绑定到底成没成
由绑定台账判定，散文声称「已支持」不算数。

**令牌从哪来**：部署完成时，平台用**部署者本人**的连接器账号当父身份，铸一枚
`deploy:<pack>:<agent>:<binding>` 的 PAT，值存在平台侧 `deployment_secrets`
（键名 `connector_binding_<key>`），描述符上只挂引用（`secret_refs`）。所以要让一条绑定
真的能用，三件事得同时成立：① 部署者在连接器里有账号；② 那条绑定状态是 `satisfied`
（真的连上了，且授权范围覆盖声明）；③ 这行不是 `optional`。`missing` / `unwired` /
`undetermined` 一律**不铸**——「问不出来」不等于「已授予」。

**铸不出来不阻断部署**，只记一条报告：分身在清单里看得到这个 binding，调用时拿到明确的拒绝。
`deploy:` 前缀是刻意的：人手授的令牌在 `pack:` 命名空间，卸载/改配时的回收永远够不到它们。

**调用时用的是谁的身份**——这条对客户最要紧，因为令牌是部署者的、回合却属于访客：

| 这一回合的访客 | 连接器收到的东西 |
|---|---|
| 有身份、且已在本部署登记过 | 部署者的**绑定令牌** + 一个指明访客的 `x-oo-connector-actor-sub` 头——连接器按这个主体做归属 |
| 无身份（A2A 调用 / 后台回合） | 只有绑定令牌，**没有** actor 头；回报里写明是部署者代执行 |
| 有身份但登记通道坏了 | **失败关闭**：不调用、不回落——否则「链接断了」会变成「部署者干的」 |

所以别把这条绑定当成「给访客开了部署者的账号」：令牌只证明「这条绑定被授权」，要按人归属，
访客得各自登记自己的连接器身份。

校验器：`lib/pack-manifest.js` 的 `validateConnectorBindings`（发布门与安装门共用同一份）。

**绑定不算「有引用」**：只有 `connector_bindings` 的包仍然是 `pack_needs_one_reference`
——绑定是给某个技能/角色用的，包本身还得有 skill / MCP / agent 之一。

**收窄不在角色上**：`agents[].resources` 只收窄 `skills` / `mcpServers`（`mcpTools` 再细到工具），
`connector_bindings` 没有对应通道——**部署里每个被服务的角色都会拿到整包声明的每一条绑定**
（铸造单位是 `(pack, agent, key)`，每个角色一枚）。所以要让某个外部系统只被某一个角色使用，
现在只能拆包；别在 `persona` 里写「你不许用这条」当约束，那不是判据。

## 4. 发布纪律

- **版本不可变**：每次发布追加 vN+1，内容冻结；要改内容就发新版本。
- **版本说明**：每版可带一段 `notes`（≤500 字）——用户看版本历史时靠它理解变化，
  建议写「这版改了什么、为什么」。
- **订阅 vs 安装**：订阅是账目面（记录在市场，与壹座共享）；安装是物化面（取一个确定的
  版本快照落进运行时）。已装快照不因新版本自动变——用户手动升级。
- **下架与可见性**：下架 = unlisted（浏览隐藏，已装快照不受影响）；`visibility: private`
  的包只有你自己可见（连版本列表都按详情可见性放行）。

## 5. 发布后

- 在 `#/mcp` 能看到你的包引用的 server 的工具面与来源标注；在 `#/packs` 详情页能看到
  版本历史与每版说明。
- 部署成 7×24 agent（带服务契约的角色）→ 万星；订阅者经 CLI 或壹座装进自己的编辑器。

### 官方转正（operator only）

**这是运营侧动作，不是创作者路径。** 目的：把外部市场里真正好的热门技能，经审校后变成
**平台的官方 Agent** 上架。它不改变 `#/packs` 的任何准入规则——转正是「先审后上」，不是绕过审校。

#### 三条硬约束

| 约束 | 说明 |
|---|---|
| **许可** | 只接受 MIT / Apache-2.0 / BSD / ISC。AGPL / GPL / 非商用 / 无声明**硬拒**。判定**读上游 LICENSE 原文**，不读外部货架的 `licenseState`（那字段两源都恒为 `unknown`）。 |
| **快照** | 转正那一刻把技能正文 + 辅助文件整棵内联进包版本，并钉定上游 commit。运行期不回源——上游删了，官方资产仍然完整。 |
| **可归因** | 每次转正记 `adoptedBy` / `reviewedBy` / `reviewedAt`，随版本冻结。发布账号必须在部署的官方 roster（`OFFICIAL_AUTHOR_EMAILS`）内，否则「官方」标记不亮。 |

#### 许可分层（凭证 > 自述）

```
LICENSE / COPYING 文件        → primary（授权凭证）
frontmatter / package.json    → declared（作者自述）

有 primary  → 只认 primary；自述仅入审计记录（记 declared-license ignored）
无 primary  → 才退到 declared，并记 declared-only 提醒复核
```

为什么分层：一个 AGPL 仓库的技能若在 `SKILL.md` 里写 `license: MIT`，同级合并会把它洗白放行。
**凭证优先于自述**，这是代码里的裁决顺序。

#### 工具面：CLI 技能必须显式放宽

转正产物默认 `serving.toolFace: "chat"`（无 shell / 文件 / 浏览器 / 子代理）。
但**大量热门技能靠 CLI 干活**——正文写 `nano-pdf edit deck.pdf 1 "..."`、
frontmatter 声明 `requires.bins: ["nano-pdf"]`。此时 chat 面会让产物「叫用户跑命令、自己没 shell」。

管线会探测 `requires.bins`：
- 探测到 + 未显式放宽 → **拒绝**（`toolface-insufficient`），绝不静默产出残废包；
- 审校者显式放宽（`widenFullToolFace`）→ 产物不声明 `toolFace`（= 全工具面），并记入审校提示。

#### 三轴互不相交（展示面）

```
类型徽章 badge      ← 结构推导（蓝图/分身/助手/工具）
官方性  official    ← 部署 roster，作者不可自报
来源    provenance  ← manifest 的 adopted 记录
```

「官方精选 · 已审校」在界面上出现**当且仅当** `official === true ∧ adopted === true`。
只带 adopted 记录的包仍读作社区条目——manifest 里写再多也不能给自己发官方身份。

#### manifest 形状

```json
"provenance": {
  "kind": "official-adopted",
  "upstreamUrl": "https://github.com/acme/repo/tree/main/skills/x",
  "upstreamName": "x",
  "license": "MIT",
  "revision": "4a93985763241755401a10678395303de4e720ba",
  "adoptedBy": "ops@finddata.cloud",
  "reviewedBy": "reviewer@finddata.cloud",
  "reviewedAt": "2026-10-31T02:00:00.000Z"
}
```

#### 已知边界（运维）

- **只有 Smithery 源可转正**：其 `originUrl` 是 `github.com/.../tree/<ref>/<path>`，可钉定。
  SkillHub 的 originUrl 是市场页，钉不住 → 直接拒绝（宁可不上架，也不钉不住就上）。
- **GitHub 匿名 API 60 次/小时**：一次转正约 5–8 个请求，批量转正必须配 token，
  否则第 8 枚左右开始 403。

### 回流官方市场（自部署者）

包发布在**你自己的实例**上时，用 CLI 把它一键搬到官方市场——跨实例传输体就是 CLI：

```bash
npx @finddatatechnology/facet publish <packRef> --from https://<你的实例地址>
```

- **登录**：首次运行会打开官方市场的绑定码页（登录**创作者账号**），把 6 位码输回终端
  完成设备配对；之后每次静默续登，token 不落盘。
- **门全在官方侧**：creators 组、清单校验、工具声明门、限流——与网页发布完全同一套。
- **版本续推**：首发记下 源id→官方id 映射，同源再发自动出新版本（`--new` 强制新包，
  `--pack-id` 手工指定）；本地 manifest 文件也可以直接 `facet publish <file>`。

## 6. 排错

| 症状 | 原因与处置 |
|---|---|
| 发布 403 | 不在 `creators` 组——找运营加入 Logto 组织 |
| 校验报 MCP forbidden key | 写了 `url`/`command` 等字段——MCP 只能 `registryName` 引用 |
| 校验报 allowTools | 空数组或名字格式不对（`[A-Za-z0-9._-]`，1-128 字符） |
| 一键流报告「pending」 | 预设里的技能属于别的包 / server 对不上目录——按报告替换后重发 |
| 详情页看不到新版本 | 发布的是草稿未点发布，或包是 private 且你在用别的身份看 |


## Agent Document：三桶模型与四个发射口

壹座把「一个 agent」看作一份 **Agent Document**：角色预设（persona）+ 技能（skills）+ MCP 工具面（mcpServers）三桶，一份文档四处发射——① 会话预设（在 /studio 画布编辑后直接发射）② pack 草稿（走 pack-authoring 的校验/发布链）③ 舰队模板（装台器按模板装舰队）④ 蓝图（蓝图构造间，试跑签字封签后可售）。能力 spec 见 `openspec/specs/agent-document/spec.md`。

## 监控规则与用量事实

Pack manifest 的 `monitoring.anomaly_criteria` / `monitoring.rules` 支持结构化规则 `{metric, op, threshold, severity?}` 并由 FACET 规则引擎执行/写告警；Pack/Agent 回合 token、成本与子 Agent 使用事实的写入/读取口径见 `docs/pack-monitoring-rules-and-usage-2026-12-28.md`。
