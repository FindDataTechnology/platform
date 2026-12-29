# RBAC 统一权限内核（规则层规范，v1.3）

> 目标：后续所有领域基础设施（Facet、Platform、业务 API、MCP/ACP 执行面）只接这一套规则与裁决点，不再各自造权限模型。MCP 只做能力投递，不是权限边界。

## 1. 模型

一次裁决固定回答：

```
主体 principal × 动作 action × 资源 resource × 条件 conditions → allow / deny
```

- **主体**：`user / agent / team / role / service`，可带 `teamId / roleId / ownerId`。
- **动作**：`read / create / update / delete / call`（未知动作 fail-closed）。
- **资源**：字符串。规范形状：`api:<service>/<action>`、`tool:<server>.<leaf>`、`fs:<path>`、`api:<system>/<action>`；模式支持 `*`、尾部 `prefix*`、精确值，不支持正则/glob。
- **条件**：可选，见第 2 节。
- **策略**：`{ id, principal, resource, actions, effect: allow|deny, mode: enforce|shadow, conditions? }`。
- **判序**：主体匹配 → 动作匹配 → 资源匹配 → 条件求值 → 岗位声明收窄 → deny 优先（shadow 只记不拦）→ 默认档。
- **默认档**：Agent / 服务 `deny`；人类账号在 Facet HTTP 沿用登录鉴权默认 `allow`（显式 deny 仍可拦）；MCP adapter 默认 `deny`（人类账号由平台显式注入 allow 策略）；`/api/rbac/authorize` 默认 `deny`。
- **热读不缓存**：策略每次从存储读，撤销/修改下一请求即生效。

## 2. 条件表达式

实现：`lib/rbac-conditions.js`（纯函数，无 DB/env）。

### 上下文根（固定五个）

| 根 | 含义 | 示例 |
| --- | --- | --- |
| `args` | 调用参数（HTTP body / MCP arguments / ACP 请求参数） | `args.amount` |
| `resource` | 资源实例对象 | `resource.path`、`resource.server` |
| `principal` | 已识别主体 | `principal.teamId` |
| `env` | 入口按白名单装入的部署/请求环境 | `env.tenant` |
| `meta` | 执行面元信息 | `meta.channel`、`meta.phase` |

### 表达式节点

- 组合：`{ all: [...] }`、`{ any: [...] }`、`{ not: node }`
- 叶子：`{ field: "args.amount", op: "lte", value: 1000 }`
- `conditions` 可直接写单个节点，或节点数组（隐式 `all`）；空数组/空对象非法。
- 限制：嵌套 ≤ 5 层、节点 ≤ 64、分支 ≤ 32；字段路径禁止 `__proto__ / prototype / constructor`；只读自有属性。

### 运算符与类型

| 运算符 | 值类型 | 语义 |
| --- | --- | --- |
| `eq` / `ne` | 原始值（string/number/boolean/null） | 严格相等 / 不等（字段缺失时 `ne` 为 true） |
| `in` / `nin` | 原始值数组（≤ 64 项） | 集合包含 / 不包含 |
| `gt` / `gte` / `lt` / `lte` | 有限数字 | 数值比较；非数字为 false |
| `starts_with` / `ends_with` / `contains` | 字符串（≤ 512 字符） | 字符串操作；`contains` 也支持数组含原始值 |
| `exists` | boolean | 字段是否存在（`true` 存在 / `false` 不存在） |

### 失败语义（fail-closed）

- 条件合法但求值为 `false`：仅该策略未命中，不抛错。
- 条件非法 / 缺少上下文 / 求值异常：
  - `allow` 策略 → 按未命中处理；
  - `deny` 策略 → 按命中处理，reason 标注 `条件求值失败 fail-closed`。
- 保存面（`validatePolicy` / 建队模板校验）直接 400 拒收非法条件，不写库。

### 示例

```json
{
  "id": "erp-post-small-invoice",
  "principal": { "kind": "agent", "id": "invoice-bot" },
  "resource": "tool:fd-erp-ledger-mcp.post_event",
  "actions": ["call"],
  "effect": "allow",
  "mode": "enforce",
  "conditions": {
    "all": [
      { "field": "args.amount", "op": "lte", "value": 1000 },
      { "field": "env.tenant", "op": "eq", "value": "acme" }
    ]
  }
}
```

## 3. 执行面接入

| 执行面 | 入口 | 上下文来源 | 默认档 | 说明 |
| --- | --- | --- | --- | --- |
| Facet 业务 HTTP 写方法 | `facet/rbac-routes.js` `rbacMiddleware` | `req.body` → `args`；`req.path/method` + wire 规范资源 → `resource` | Agent deny / 人类 allow | 优先验签 `x-rbac-identity` / `Authorization: Bearer rbac1.…`；无凭证时可回退 `x-facet-agent-id`（`RBAC_IDENTITY_REQUIRE=1` 关闭回退）；非法/过期凭证直接 401 `RBAC_IDENTITY_INVALID` |
| 清单驱动业务闸（内部系统） | `lib/rbac-business-api.js` `createManifestBusinessGate` | 清单路由匹配 → `resource=api:<service>/<action>`；`args`=query+路径参数+body；可注入 `envFromRequest` | 清单 `mode`（shadow 只记不拦 / enforce 拒 403） | 清单外写路由 `guard.unmatched=deny` → 403 `RBAC_ROUTE_UNMAPPED`；缺/非法凭证 401；handler 在拒绝时不执行 |
| 外部系统接入代理 | `scripts/rbac-proxy.mjs` + `lib/rbac-business-proxy.js` | 同上；转发前先调 `/api/rbac/authorize`（凭证原样转 Facet 验签） | 清单 `mode` | 裁决点不可达/非法 → 503 `RBAC_UNAVAILABLE` 不转发；放行后剥离入口凭证再转发并注入 `x-rbac-verdict/mode/principal/resource` |
| Facet 授权/预演 API | `POST /api/rbac/authorize`、`/api/rbac/check` | `body.args` 或 `body.context` | authorize deny / check allow | 调用方可传 `context: { args, resource, env, meta }` |
| 团队岗位 RBAC HTTP | `POST /api/fleets/:fleetId/members/:memberId/rbac/authorize` | `req.body.args` 或 `req.body.context` | deny | 决策落 `fleet_rbac_decisions` |
| ACP 文件读写闸 | `facet/acp-chat.js` `#fsGate` → `facet/index.js` `acpChatRbac.authorize` | `{ args:{action,rawPath}, resource:{path}, meta:{channel:"acp-fs",sessionId} }` | deny | 撤销/条件不满足下一请求即拒 |
| MCP 共享卫星 host（cell） | `server/mcp-satellite-host.js` + `lib/rbac-mcp-adapter.js` | `args` = MCP arguments；`resource = {server,tool}`；`meta.phase = list|call` | deny | `tools/list` 只投影授权工具面；`tools/call` 转发前强制裁决，拒返回 `RBAC_DENIED` |
| MCP 共享卫星 host（Runner pod） | `agent-runner/fleet-bridge.js` `createRunnerFleetRbacAdapter` → 平台 `POST /api/runner-fleet/rbac/authorize` | `args` = MCP arguments；身份取 `turn_token`（在飞回合表）或 ACP 岗位头；策略取 `fleet_members.rbac` | deny | 无身份/远端失败 fail-closed；被拒调用不转发到卫星；裁决落 `fleet_rbac_decisions`（channel=`mcp-runner`）；`RUNNER_FLEET_RBAC=0` 回滚 |

### MCP 接入细节

- 工具资源规范名：`tool:<server>.<leaf>`（对应 `mcp__<server>__<leaf>`）。
- 兼容建队模板的裸叶名：adapter 在求值前把 `tool:write_tool` / `tool:write_*` 绑定到当前 server（`tool:alpha.write_tool` / `tool:alpha.write_*`）；已带 server 前缀的保持不变；`tool:*` 全局。
- `tools/list` 是投影不是安全边界：带条件的 allow 工具仍会列出（调用时按参数裁决）；无条件 deny / 岗位收窄明确拒绝（verdict=deny）的工具不列出。
- 未识别主体、策略读面失败、adapter 抛错/返回格式非法：全部 fail-closed。
- 请求头带 `x-rbac-identity` / `Authorization: Bearer rbac1.…` 时先验签；验签失败不回退裸 `x-fleet-*` 头，也不回退人类账号（`RBAC_IDENTITY_REQUIRE=1` 时裸 fleet 头一律拒绝）。
- 平台共享 host 在 `server.js` 注入策略源：成员按 `fleet_members.rbac` 编译的权限裁决并落 `fleet_rbac_decisions`；人类账号注入显式 `tool:*` allow 策略以沿用既有登录鉴权；`MCP_SATELLITE_RBAC=0` 可回滚。
- 成员身份头由成员私有 patch 传播到所有共享 MCP 行（`dsh-profile.js` `applyMemberOverrides`），模型无法在参数里伪造保留键。

### Runner 共享卫星接入细节

- Runner pod 一个共享 patch 服务多个 home，dsh 行的身份不在 headers/env，而在每轮提示词里的 `turn_token`（tool 参数）；所以 Runner adapter 的 `phase=call` 从 `args.turn_token` 取身份。
- 平台 `POST /api/runner-fleet/rbac/authorize` 挂在 runner bearer 门内：`turn_token` 必须能在服务端「当前在飞回合」台账解析，且 `fleetId/memberId` 与成员记录一致；无效 token 不会回退到其他身份头。
- `tools/list` 无逐回合身份/参数可查，只做工具面投影（返回全量工具，调用时强制）；有 ACP 岗位头的行可用身份做条件投影（带条件工具仍列出，未授权/明确拒绝的工具不列出）。
- 远端策略读面异常 / 网络失败 / 返回格式非法：Runner adapter 一律 fail-closed（调用被拒，不转发到业务路由）。
- 环境变量 `RUNNER_FLEET_RBAC=0` 关闭 Runner side adapter，回滚到旧行为（cell 侧 `MCP_SATELLITE_RBAC=0` 独立控制）。

### 双视图投影与条件

- 投影不带调用参数：条件 `allow` 不会像「未命中」一样从能力视图消失，而是标 `conditional: true` 并原样带出 `conditions`；MCP 工具对应带 `x-rbac-conditional` / `x-rbac-conditions`。
- 无条件 `deny` 仍优先隐藏；条件 `deny` 标在放行动作的 `denyConditions` 上；岗位声明带条件时，团队层无条件 allow 也会被收窄为 `conditional-allow`。
- `#/rbac` 新建策略可填条件 JSON，策略表展示 `条件：…`，投影面板给条件动作打「条件」标记。

### 身份信任边界（已接入短期签名凭证）

`x-facet-agent-id` / `x-fleet-*` 这类头只是入口坐标，不能直接当作公网可信身份。规则层现在提供**短期签名主体凭证** `lib/rbac-identity.js`：

- 形态：`rbac1.<base64url(payload)>.<base64url(hmac-sha256)>`；HMAC-SHA256，密钥 `RBAC_IDENTITY_SECRET`（至少 16 字符，生产建议 ≥32 字节）。
- 载荷只带主体坐标（`kind/id/teamId/roleId/ownerId/persona/fleetId/memberId`）+ `iat/exp/iss/aud`；默认 TTL 15 分钟，最大 24 小时，允许 60 秒时钟偏差；**只签名不加密**，不要放秘密。
- 验签失败分级（全部 fail-closed）：`MALFORMED / BAD_SIGNATURE / EXPIRED / NOT_YET_VALID / BAD_CLAIMS / BAD_AUDIENCE / SECRET_INVALID`；请求面统一回 `401 {code:"RBAC_IDENTITY_INVALID", reasonCode:<分级>}`，不降级到裸 header。
- 请求头：`x-rbac-identity: rbac1.…` 或 `Authorization: Bearer rbac1.…`；Facet `rbacMiddleware` / `requireUser`、MCP adapter、平台 MCP 注入都先验签。
- 滚动上线：默认 `RBAC_IDENTITY_REQUIRE=0` 兼容旧客户端（无凭证才回退旧头）；入口全部切到签票后设 `RBAC_IDENTITY_REQUIRE=1`，此时旧 `x-facet-agent-id` / 裸 `x-fleet-*` 一律 401。
- 可选受众校验：`RBAC_IDENTITY_AUDIENCE=facet`（签发时写 `aud`，验证时按环境变量比对）。
- 签发/验证工具：`RBAC_IDENTITY_SECRET=… node scripts/rbac-identity.mjs sign --kind agent --id legal-bot --team t1 --ttl 600`；`… verify <token>`；`… show`（不打印密钥）。
- 内部共享 MCP 仍有共享 host token + 服务端写入的成员私有 patch 两层边界；签名凭证是公网/多租户入口的升级路径，不替代 host token。

## 4. 建队四层交集与条件

`lib/team-rbac.js` 四层：`userPreferences ∩ teamGrants ∩ roleDeclaration ∩ pack.allowTools`。

- 每层权限项可带 `conditions`；两层都带条件时取 `{ all: [a, b] }`，只有一层带时保留该层，均不带时无条件。
- 编译后的 `member.rbac.permissions` 保留条件；`policiesFromMemberRbac()` 把条件带入统一裁决点。
- 权限项未知字段 / 非法条件 fail-closed 并标明 `待 agent-rbac 裁决`。
- 撤销权限仍按 `action + resource` 移除所有条件变体，下一请求生效。

## 5. 测试与复跑

```bash
node --test test/rbac-conditions.test.mjs test/rbac-decision.test.mjs \
  test/rbac-pack-layering.test.mjs test/rbac-projection.test.mjs \
  test/rbac-runtime.test.mjs test/rbac-business-api.test.mjs \
  test/team-rbac-build.test.mjs test/team-rbac-routes.test.mjs
node --test scripts/test-mcp-satellite-host-rbac.mjs
node --test scripts/test-member-mcp-patch.mjs
node --test test/rbac-projection.test.mjs test/rbac-runner-bridge.test.mjs
node --test scripts/test-runner-fleet-rbac.mjs
node --test test/rbac-identity.test.mjs test/rbac-replay.test.mjs
node scripts/test-rbac-conditions-mcp.mjs --story us-rbac-conditions-mcp --scenario A1|A2|A3|A4
FACET_PG_URI=postgres://user@127.0.0.1:5432/postgres node scripts/test-rbac-conditions-mcp.mjs --all
node --test test/rbac-service-manifest.test.mjs test/rbac-manifest-gate.test.mjs \
  test/rbac-business-proxy.test.mjs test/rbac-authorize-identity.test.mjs \
  test/rbac-onboarding.test.mjs
node scripts/rbac-onboarding.mjs check --repos-root /Users/chengsishi/finddata
node scripts/rbac-replay.mjs build && node scripts/rbac-replay.mjs run
FACET_BASE=http://127.0.0.1:3166 node scripts/browser-check-rbac-conditions.mjs
```

## 6. 规则层离线重放（P2 水准）

与评测系统 P2 同构：冻结代表语料 → 每次改动重放 → 结果留档，防止规则语义漂移。纯函数、不碰 DB。

- 语料：`~/.facet/rbac/replay-corpus.json`（31 条：默认档、deny 优先、shadow、岗位收窄、四层交集、保存面校验、条件 allow/deny 与 fail-closed、双视图/MCP 条件投影、撤销即时拒、身份凭证签发/过期/受众）。
- 命令：
  ```bash
  node scripts/rbac-replay.mjs build   # 重建冻结语料
  node scripts/rbac-replay.mjs run     # 重放并写 replay-latest.json / replay-history.jsonl
  node scripts/rbac-replay.mjs status  # 查看最近一次结果
  ```
- 当前基线：`RBAC_REPLAY_OK 31/31 passed (100%)`；单测 `test/rbac-replay.test.mjs` 把重放接进 CI 测试集，CI gates 另直接跑 `node scripts/rbac-replay.mjs run`（任何一条期望被打破即 `RBAC_REPLAY_FAIL` 并 exit 1）。

## 7. 服务接入与合规机制（内部建设 / 外部接入）

把「按规则构建维护内部系统 + 接入外部系统」落成可执行机制：统一服务清单 `rbac/services/<service>.json`、构建期路由覆盖扫描 `scripts/rbac-onboarding.mjs check`、运行时清单闸、外部接入代理 `scripts/rbac-proxy.mjs`、智能体执行模式 `rbac-onboarding` 技能与 Tide 七岗职责。详见 `docs/rbac-service-onboarding.md`；当前 19 个外部服务与内部 Coding 工作区 `acp-chat` 均已 enforce，`facet-host` 宿主 656 动作清单仍为 shadow（运行档由 `rbac_settings` 控制，按档位逐步推进）。

## 8. 明确不做（留给后续版本）

- 不做每 MCP server 各自 RBAC / ACL；工具层隐藏不作为安全边界。
- 不做审批 obligation 执行器（条件可表达范围，审批流编排由上层业务系统实现后回写策略）。
- 不做策略缓存/订阅推送（当前以「热读 + 撤销即时生效」为硬约束）。
- 不把所有能力强行 MCP 化；MCP 只是众多执行面之一。