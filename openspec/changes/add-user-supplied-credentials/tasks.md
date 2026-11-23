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

- [ ] 2.1 `llm-providers.js` 存储从全局 JSON 改为按 owner 解析（保留全局作为平台默认层）。
  验证：A 添加的 provider 不出现在 B 的列表。
- [ ] 2.2 `routes/llm.js` 的写路由从 `requireAdmin` 改为「只能操作自己的数据」；
  平台默认层仍 admin-only。验证：普通用户可增删自己的 provider，碰不到平台默认。
- [ ] 2.3 上游 URL 只能从内置清单选（首版）。验证：接口拒绝任意 URL 字段。
- [ ] 2.4 删除/停用立即生效并回落平台默认。验证：删除当前选中 provider 后下一次请求成功。

## 3. L2：MCP 凭据注册表化

- [ ] 3.1 把 `credential-refs.js` 的现有条目收敛成数据驱动注册表，**行为逐条不变**。
  验证：现有 20 个 ref 的回归测试全绿（词元 / connector / chatwoot / paper-trading /
  facet-market / wire-customer / lex / wanxing-caller …）。
- [ ] 3.2 注册表支持「新增第三方 = 加一行配置」。验证：用一个测试 ref 走完全流程。

## 4. L3：MCP 端点覆盖

- [ ] 4.1 server manifest 增加 `endpointOverridable`，缺省 false。
  验证：未声明的 server 接口拒绝地址字段。
- [ ] 4.2 覆盖值写入新表并过 SSRF 闸。验证：私网/元数据地址被拒。
- [ ] 4.3 `toMcpClientEntry` 的 url 按 owner 解析。验证：A 覆盖后只影响 A 的 patch。
- [ ] 4.4 一致性闸适配 `endpointOverridable`（改判「平台默认可达 + 至少一个用户端点可达」）。
  验证：覆盖场景下不报假漂移；默认场景判据一字不变。

## 5. L4：工具级覆盖

- [ ] 5.1 server manifest 增加 `credentialScopes` 与 `toolCredentialEnv`。
  验证：未声明 `tool` 的 server 接口拒绝工具级字段。
- [ ] 5.2 解析器支持 tool 层（已在 0.2 实现，这里接进 MCP 车道的注入点）。
  验证：声明了 tool 能力的 server 上，工具级值优先。
- [ ] 5.3 UI 如实标注「不支持按工具配置」。验证：对未声明 server，界面无工具级输入且有说明。

## 6. 验收

- [ ] 6.1 端到端：A 配自己的 LLM provider + 自己的 MCP 端点 + 一个工具级覆盖，
  确认三项都只对 A 生效。
- [ ] 6.2 安全对照：逐条尝试私网/元数据/mesh 地址，全部被拒且无出站请求。
- [ ] 6.3 回归：平台默认路由、i.e. 未配置的任何用户，行为与本 change 前一致。

## 7. 归档

- [ ] 7.1 `openspec archive add-user-supplied-credentials`（实现 + 验收后）。
