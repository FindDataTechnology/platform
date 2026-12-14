## 1. 注释源加载与合并

- [x] 1.1 `initRegistryBridge` 加载仓库注释源（三条通道都经过这里），保留 `doRefresh` 的每轮重载
- [x] 1.2 `mergedMarketCatalog` 对每个非桥接条目合并仓库注释，优先级同 `mapServer`
- [x] 1.3 验证：离线模式下 `getCanonicalBriefs()` 从 6 条（启动器底座）变为 220 条

## 2. 名字对齐

- [x] 2.1 `ANNOTATION_NAME_ALIASES`：六对别名，每对由工具名身份证明（写进注释）
- [x] 2.2 `alignBriefsToComposedNames(briefs, composedServers)`：只添加、只对已拼装的名字生效
- [x] 2.3 `writeMcpPatch` 写 overlay 前调用对齐
- [x] 2.4 单测：别名只重映射已拼装的名字、不为未拼装的服务造条目、真实 bundle 上确实有增益
- [x] 2.5 真实数据验证：三个 live cell 的拼装名集上，briefs 从 0 → 26

## 3. 启动顺序

- [x] 3.1 `initRegistryBridge` 前移到首次 `writeMcpPatch` 之前（它原本在 boot 末尾）

## 4. 派生件对账

- [x] 4.1 随包 `market-annotations.json` 按导出器逐字节格式重生成（584 → 638 条）
- [x] 4.2 对账闸：条目集合与注释总数必须与真源一致；`fd-zhesi-reference` 显式白名单并注明原因
- [x] 4.3 确认被排除条目的理由成立（`validate.py` 对它 exit 2，从未到达消费者）

## 5. 出片与上产

- [x] 5.1 提交 paas 并推进 main
- [x] 5.2 公开仓快照（叠提交，无 force）→ image run success
- [x] 5.3 relay 回灌 ccr 并 skopeo 取证（digest `sha256:240bfeb8`, amd64）
- [x] 5.4 部署仓滚 tag：`platform-core` 组四份同片（闸拦下过一次「只滚一半」）
- [x] 5.5 ArgoCD 采纳 + 两个 deploy 滚动到位（gitee 镜像先行；syncPolicy 只有 selfHeal，需手动 sync）
- [x] 5.6 in-pod 实证：同批 20 个 cell，修复前 0 条 → 修复后 19 条（`3fdc7b8e8ac03b68` 拼装 `paper-trading`）
- [x] 5.7 覆盖面实测：349 个拼装位里 **335 个是平台内置 MCP**（`actions`/`fleet`/`library`/`cron`/
      `delegation`/`input-request`/`playwright`/`fd-memory`…），只有 14 个落在市场注释的覆盖范围内。
      即：本 change 修的是「通路」，送达量取决于「装了什么」——这是 6.2 的动因

## 6. 平台自带 MCP 的标签（同轮补齐）

- [x] 6.1 实测动因：390 → 349 拼装位里 **335 个**是平台自带 MCP；UI 无注释时显示原始可调用名
      （`mcp__fleet__dispatch_post`），中文用户直接看见英文标识符；36 条描述里 22 条短于 80 字符
- [x] 6.2 `builtin-annotations.json`：12 服务器 / 36 工具，zh + en 双轨（name + summary）
- [x] 6.3 并入 `getSupplyAnnotationIndex`（人读面）；**不进** `getCanonicalBriefs` ——
      这些描述本来就经 `tools/list` 到模型，再追加一遍是同一句话付两次 token
- [x] 6.4 `Dockerfile` 的 JSON 拷贝是逐条点名的，漏了就是静默降级（标签消失但镜像照常启动），已加
- [x] 6.5 三条判据：文件过 `validateAnnotation`、zh/en 分别投影且 ja 回落 zh、内置名不进模型索引

## 8. 真机走查抓到的两处（同轮修复）

- [x] 8.1 **标签只写了 36/50**：提取正则只认双引号描述，漏掉模板字符串那批 ——
      `fleet-architect`(5) / `blueprint-author`(3) / `pack-author`(4) /
      `skill-evolution`(1) / `persona-evolution`(1)。线上实测
      `mcp__fleet-architect__fleet_list` 拿不到标签就是这么来的。补齐后 17 服务器 / 50 工具。
- [x] 8.2 **测试从「写死 36」改成扫 `server/*-mcp.js` 的声明逐一比对** ——
      写死数量让「漏 14 个」静默通过了一整轮。
- [x] 8.3 **`web_search` 被 dsh 内建抢占**：`dsh-base` 组合 `tool-web` 注册裸名
      `web_search`/`web_fetch`，与我们的 `websearch` MCP 同名，dsh 自带的赢；它读
      `DEEPSEEK_API_KEY`（所有 cell 未配）⇒ 第一次搜索就报错，我们的 relay 版读
      `SEARCH_RELAY_URL`（已配）却拿不到名字。修法：`tool-web` 设 `search:false` + `fetch:true`
      —— 搜索名字让给能工作的 relay 版，抓取保留（`web-fetch-http` 是独立包、无凭据依赖，
      整块停用会白丢能力）。
- [x] 8.4 方法论：先让 agent **自报完整工具名**，再看 DOM 的 `data-tool-name`，最后比对索引键
      —— 三者对齐才知道断在哪一层。前两轮靠读代码推断，错了两次。

## 7. 后续（不在本 change）

- [~] 7.1 多语言：`canonical.brief` 目前 599/644 英文。切语言只需重写 overlay（bridge 每次注册
      都重读文件），但前提是本 change 的三层先通
      归档豁免：2026-11-26 本条在「§7 后续（不在本 change）」标题下，是刻意留置的后续项；
      不是本 change 的交付缺口；三层主链（§1–§6）已独立完成。
- [~] 7.2 内置标签的 ja/es/fr 三轨（当前 zh + en；缺轨按 `projectAnnotation` 回落 zh）
      归档豁免：2026-11-26 同上，§7 后续项；回落行为（缺轨回 zh）已在 8.x 实测覆盖，
      不阻塞本 change 的验收判据。

## 9. web_search 归位尝试（回退，根因未定）

- [x] 9.1 已确认事实：`dsh-base` 组合 `tool-web` 注册裸名 `web_search`，读
      `DEEPSEEK_API_KEY`（所有 cell 未配）⇒ 模型第一次搜索必报「凭据未配置」。
      我们的 `websearch` MCP 读 `SEARCH_RELAY_URL`（已配），但拿不到这个名字。
- [x] 9.2 尝试 `tool-web: {search:false, fetch:true}`：内建搜索成功消失（agent 确认
      「不存在」），但**我们的 relay 版没有补位** ⇒ 净倒退（从「有个会报错的搜索工具」
      变成「完全没有」）。**已回退**（`0f26dd5fb`）。
- [x] 9.3 排除的假设（都实测过，不是推断）：
      · 不是 raw 名重复 —— 同 cell 五个 stdio server 握手后 9 个 raw 名零冲突
      · 不是服务器起不来 —— 子进程在跑、`initialize` + `tools/list` 手测正常（返回
        `web_search,web_read`）、即使剥掉 TOKEN 形状的 env 也能起来
      · 不是 patch 写错 —— YAML 结构与其它 server 逐字一致（`- id:` 在 `insert:` 下）
      · 不是 dsh 没加载 —— 进程命令行里 `--patch .../mcp.patch.yml` 正确
      · 不是过滤器 —— `mcpTools: {}` 空对象按 `platform-tool-scope.js` 是**全部放行**
      · 不是时序 —— patch 写入早于子进程启动，重启 cell 后行为不变
- [~] 9.4 **下一步（需要读 dsh 源码）**：`dsh-mcp-client` 的注释说 tools/list 有任何失败
      （含 duplicate raw name）就整批拒绝并保留上一代。上述排除项之后，只剩「插件内部对
      `websearch` 这一代的拒绝原因」没查——需要读
      `/opt/dsh/node_modules/@deepseek-ai/dsh-mcp-client/lib/index.js` 的 fetch 阶段，
      或开 dsh 的 debug 日志看它为什么跳过这一代。
      **2026-11-26 已读源码，两条硬结论**：
      ① **「duplicate raw name」假设被排除**——`publicToolName(serverName, raw)` 把工具名
      命名为 `mcp__<server>__<raw>`（`dsh-mcp-client/lib/index.js:96`），`syncTools` 的重复
      检测 `definitions.has(publicName)` 只在**单个 server 的清单内部**生效；跨 server（内建
      `tool-web` vs 我们的 `websearch`）永远不可能撞出这条错。
      ② **「整批拒绝」机制确认但口径不同**——`registrationFailure` 默认 `"contain"`
      （`index.js:485`）：`ctx.tools.register` 抛错时记 error 日志并**一个工具都不注册**，
      只有 `failOnStartupError` 的启动臂才是 `"throw"`。所以「保留上一代」的形态是真实的，
      但触发点是 register 抛错，不是 tools/list 撞名。
      ③ **9.2 的「relay 没补位」另有其因**：`websearch` 在 `platform.bundle.json` 里声明、
      但已被刻意移出 `PACK_BASELINE_MCP`（`platform.yaml` 注释：wire-dsh-live-runtime-control
      2026-10-14，会话级 Composer chip 是唯一开关、默认 OFF）——focus 聚焦的 pack cell 的
      keep-set 里没有它，patch 里就不写（实测 spider-heal cell 的 `mcp.patch.yml` 仅
      fd-health-config/fleet/fleet-architect 三个 server）。所以 `tool-web search:false` 之后
      「没有搜索工具」是**按设计**的，不是 relay 补位失败。
      **剩余待验**：`tools/set`（dsh-bridge.js:313，"default-closed set declared at
      initialize"）能否把一个**不在 patch 里**的 server 动态加载——能则 chip 就是正路，
      不能则「pack 人格要用搜索」需要把 websearch 加回 PACK_BASELINE_MCP（产品决策）。
      本机不可判定（需要一次真 cell 上的 chip 翻转）。
      归档豁免：2026-11-26 源码结论已入档（见上 ①②③），剩余的 tools/set 动态加载验证需真 cell chip 翻转，非本机可判定。
- [x] 9.5 附带发现：`TOOL_FACE_DROPS.chat`（本仓既有代码，禁 `tool-web`/`web`/
      `web-search-deepseek`/`web-fetch-http`）在 **cell 车道从未生效** ——
      `writeToolFacePatch()` 只被 `agent-runner/compose.js:301` 调用（runner 车道），
      cell 车道不调它，所以所有 cell 都没有 `tool-face.patch.yml`。这同时解释了内建
      `web_search` 一直在、`web_fetch` 也在。**修 `web_search` 的正路是让 cell 车道也
      写这个 patch（走既有机制），而不是新加一条 `tool-web` config 行** —— 后者可能
      与 `tool-face` 的整行 disable 语义冲突，这正好能解释 9.2 的「内建没了、我们的
      也没上来」。

