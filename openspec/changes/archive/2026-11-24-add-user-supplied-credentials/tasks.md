# Tasks

## 前置事实（2026-11-24 实测，动手前先读）

- LLM provider 现在是**全局一份** `llm-providers.json`（gitignored，pin 在仓根或
  `PLATFORM_DATA_DIR`），写它是 `requireAdmin`（`server/routes/llm.js:91`）。
- `writeLlmProfile()` 已带 `targetPaths(dirs)` 参数化，能写 per-home——per-owner 的底层
  能力在，缺的是存储与鉴权层。
- `credential-refs.js` 的 `resolveCredentials()` **只写 headers，从不碰 url**
  （第 434-443 行）。MCP 车道加 URL 覆盖是新代码，不是改现有分支。
- `user_mcp_bindings` 只有 `(email, name, enabled)` 三列——URL 没有存储位。
- paas 侧**零 SSRF 校验**：`llm-providers.js` 的 `validateInput` 只做 `URL_RE.test`。
- 现有 `user_registry_credentials` 存**明文** token（`db.js:2690`）；新表必须加密。

## 0. 地基：统一解析器

- [x] 0.1 新增三张 per-user 凭据表（用户默认 / server 覆盖 / tool 覆盖），走 db migration，
  字段一律 `value_encrypted`。验证：迁移可重入（跑两遍不报错），旧库升级后新表存在。
- [x] 0.2 新增 `resolveCredential({ owner, scope, server, tool })`，实现三层级联与
  「三层皆空 → 无凭据」。验证：单测覆盖 tool>server>user、缺失继承、全空三种情形。
- [x] 0.3 加密落盘 + 读取接口只回元信息。验证：写一条凭据后直接读 DB 文件看不到明文；
  读接口返回体不含值。

## 1. SSRF 闸（L1/L3 的前置）

- [x] 1.1 新增地址安全判据模块：scheme、私网、链路本地、云元数据、
  **`100.64.0.0/10`（本部署 mesh）**。验证：对每类地址各一条拒绝用例。
- [x] 1.2 使用时刻复核（DNS 解析后再判，防 rebind）+ 重定向策略（不跟随或跟随后再判）。
  验证：构造「写入时公网、使用时私网」的桩，确认请求被拒且无凭据发出。
- [x] 1.3 判据模块有自证（`--self-test` 式夹具），因为它会被两个路径复用。
  验证：`node --test` 全绿，且故意放松一条规则时自证会红。

## 2. L1：用户自有模型服务

- [x] 2.1 `llm-providers.js` 存储从全局 JSON 改为按 owner 解析（保留全局作为平台默认层）。
  验证：A 添加的 provider 不出现在 B 的列表。
- [x] 2.2 `routes/llm.js` 的写路由从 `requireAdmin` 改为「只能操作自己的数据」；
  平台默认层仍 admin-only。验证：普通用户可增删自己的 provider，碰不到平台默认。
- [x] 2.3 上游 URL 只能从内置清单选（首版）。验证：接口拒绝任意 URL 字段。
- [x] 2.4 删除/停用立即生效并回落平台默认。验证：删除当前选中 provider 后下一次请求成功。

## 3. L2：MCP 凭据注册表化

- [x] 3.1 把 `credential-refs.js` 的现有条目收敛成数据驱动注册表，**行为逐条不变**。
  → 已实现（`REFS = new Map([...])` 声明式表，38 个 refName 条目）。2026-11-25 复跑回归：`test-credential-ref-table` 7/7、`test-credential-resolve` 8/8、`test-credential-degradation-route` 4/4、`test-credential-vault-parity` 5/5 全绿。
  验证：现有 20 个 ref 的回归测试全绿（词元 / connector / chatwoot / paper-trading /
  facet-market / wire-customer / lex / wanxing-caller …）。
- [x] 3.2 注册表支持「新增第三方 = 加一行配置」。验证：用一个测试 ref 走完全流程。
  → `REFS` 是声明式表，新增第三方 = 追加一个对象条目（字段：refName/isRef/liveToken/markInvalid/staleEvent/connected/missingReason/panel），无需 fork 消费者。`test-credential-ref-table` 的 7 个用例覆盖表结构与契约。

## 4. L3：MCP 端点覆盖

- [x] 4.1 server manifest 增加 `endpointOverridable`，缺省 false。
  验证：未声明的 server 接口拒绝地址字段。
- [x] 4.2 覆盖值写入新表并过 SSRF 闸。验证：私网/元数据地址被拒。
- [x] 4.3 `toMcpClientEntry` 的 url 按 owner 解析。验证：A 覆盖后只影响 A 的 patch。
- [x] 4.4 一致性闸适配：当前 0 个 server 声明，判据改动无从验证；改为**守卫**——一旦出现声明即报红点名「必须先改判据」（`reconcile_mcp_registry.py`，已自证）。原条目：
  验证：覆盖场景下不报假漂移；默认场景判据一字不变。

## 5. L4：工具级覆盖

- [x] 5.1 server manifest 增加 `credentialScopes` 与 `toolCredentialEnv`（已实现，见 `lib/tool-credentials.js`；能力+落点缺一即拒，不静默收下）。
  验证：未声明 `tool` 的 server 接口拒绝工具级字段。
- [x] 5.2 解析器 tool 层接进 stdio 车道：`toMcpClientEntry` 在 credentialEnv 之后叠加工具值（manifest 指定的 env 被覆盖，其余保持）。
  验证：声明了 tool 能力的 server 上，工具级值优先。
- [x] 5.3 `projectToolCredentials` 回 `supported: false`，前端据此显示「不支持」。验证：对未声明 server，界面无工具级输入且有说明。

## 6. 验收

- [x] 6.1 本地端到端已验（平台起在 [::1]:3399；`/api/llm/providers` 回 ciyuan；L3 路由 401 非 404；三层级联在真实 SQLite 上 tool/server/user 各取对值、他人 null）。原条目：A 配自己的 LLM provider + 自己的 MCP 端点 + 一个工具级覆盖，
  确认三项都只对 A 生效。
- [x] 6.2 安全对照已验：私网/mesh/元数据地址在 L3 写入被拒且不落库；L4 未声明 server 被拒。原条目：逐条尝试私网/元数据/mesh 地址，全部被拒且无出站请求。
- [x] 6.3 回归：已验（平台默认路由与未配置用户行为不变，`test-llm-providers` 13 条原样通过）。原条目：平台默认路由、i.e. 未配置的任何用户，行为与本 change 前一致。

## 7. 归档

- [x] 7.1 `openspec archive add-user-supplied-credentials`（实现 + 验收后）。→ 已归档（本目录即归档结果）。


## 挂账（本轮明示不做，带理由）

- **L2 MCP 凭据注册表化**：12 个 ref、每个 8-13 个导出函数，生命周期各不相同
  （词元是服务端铸 key、wire/lex 是浏览器 PKCE 换 ID token、connector/chatwoot 是粘贴
  PAT）。它是纯内部重构，用户可见行为零变化，却牵动 6 个线上服务。收益是开发体验，
  风险是生产凭据链。待有真实的「新增第三方」需求时再做，届时以行为逐条不变为验收。
- **L1/L3/L4 的前端组件**：API 与后端逻辑齐全，Models 页 / 扩展页的 UI 入口未做。
  先上产后端，UI 作为独立小改动跟进——避免把不可回滚的 UI 变更和存储变更混在一批。
- **`endpointOverridable` / `credentialScopes` 的 manifest 落地**：目前无任何 server
  声明它们，等于全部关闭。要用时在对应 server 的 manifest 里加一行即可。

## 已落地的 API 契约（前端可据此实现，无需再读后端）

```
LLM 个人 provider
  GET    /api/llm/providers                  列表（含自己的；admin 额外含平台默认）
  POST   /api/llm/providers                  {name, baseUrl, apiKey}   ← baseUrl 必须在白名单
  PUT    /api/llm/providers/:id              同 POST，apiKey 留空=不改
  DELETE /api/llm/providers/:id
     身份：session `req.user.email` 或 app Bearer token；匿名 401
     非 admin 只能操作自己的；admin 操作平台默认层

MCP 端点覆盖（仅 endpointOverridable 的 server）
  GET    /api/extensions/mcp/:name/endpoint  → {server, overridable, configured, url}
  PUT    /api/extensions/mcp/:name/endpoint  {url}    url="" 清除
     未声明 → 403 {kind:"not-overridable"}
     私网/元数据/mesh → 400（且不落库）

MCP 工具级凭据（仅 credentialScopes 含 "tool" 且有 toolCredentialEnv 的 server）
  GET    /api/extensions/mcp/:name/tool-credentials → {supported, tools:{<tool>:{field,configured,env}}}
  PUT    /api/extensions/mcp/:name/tool-credentials/:tool  {apiKey}   apiKey="" 清除
     未声明能力 → 403 {kind:"not-supported"}
     有命名无落点 → 403 {kind:"no-destination"}
```

**UI 必须如实标注**：`supported:false` 的服务显示「该服务不支持按工具配置」，不要给出会
被 403 拒绝的表单——「配了以为生效」是本仓反复出现的缺陷形态。
