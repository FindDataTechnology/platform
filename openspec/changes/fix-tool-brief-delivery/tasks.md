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

- [ ] 7.1 多语言：`canonical.brief` 目前 599/644 英文。切语言只需重写 overlay（bridge 每次注册
      都重读文件），但前提是本 change 的三层先通
- [ ] 7.2 内置标签的 ja/es/fr 三轨（当前 zh + en；缺轨按 `projectAnnotation` 回落 zh）