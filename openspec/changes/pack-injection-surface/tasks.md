# Tasks

## 0. 先量后改（改动前必须完成）

- [ ] 0.1 扫描全部已装包的 manifest，列出「零 MCP 声明」的包与它们的 persona（生产实测 13 包 / 24 persona），产出一份「改动后会失去全量工具面」的名单
- [ ] 0.2 对名单逐个判断：这些 persona 里哪些是真的不需要工具（应显式声明空），哪些只是没写声明（应保持不变）
- [ ] 0.3 把判断结果作为 `resources.mcpServers: []` 写进对应包，或明确标注「保持未声明」——这一步不改代码

## 1. 三值解析（pack-agent-scoping）

- [ ] 1.1 `lib/pack-manifest.js` `effectiveMcpTools`：返回值区分 `null`（未声明）/ `{}`（显式空）/ `{face}`，并补单测三个分支
- [ ] 1.2 `dsh-profile.js` `faceForPresetFromPacks` / `faceForPacks`：透传三值，不再把 `{}` 归一成 `null`
- [ ] 1.3 `trimServersToFace`：新增空面部路径（保留 memory，其余全裁），并补单测
- [ ] 1.4 端到端单测：一个显式空声明的 persona 合成后只剩记忆服务；一个未声明的 persona 合成结果与改动前逐字节一致

## 2. 注入面记账（injection-surface-accounting）

- [ ] 2.1 在合成路径调用 `summarizeInjectionSurface`，把结果写进合成日志一行
- [ ] 2.2 把同一份计数挂到该角色后续回合的 detail（复用 `cron-runner.js` 已有的 `injectionSurfaceFacts` 位置）
- [ ] 2.3 单测：合成日志行格式、回合 detail 字段、以及「读不到时不写 0」

## 3. 别名去重

- [ ] 3.1 合成期按「解析后的端点 + 允许工具集」判定同一服务，合并为一个条目
- [ ] 3.2 端点相同但 allowTools 不同的情况保留两份并在日志点名冲突
- [ ] 3.3 单测：`facet-market` / `facet-market-mcp` 合并；allowTools 不同则不合并

## 4. 包分类补齐（数据修正）

- [ ] 4.1 给 13 个缺 `category` 的包补上分类（fleet / facet / wire / guide 之一，按包的形状判断）
- [ ] 4.2 校验：`pack-domain-taxonomy` 的校验器对这 13 个包不再报缺失

## 5. 验收（真实落点）

- [ ] 5.1 灰度一个 cell：改动前后各采一段，对比「≥12 server 的回合占比」与 context pressure 次数
- [ ] 5.2 判据：显式空声明的 persona 其 profile 只剩记忆服务；未声明 persona 的 profile 与改动前逐字节一致
- [ ] 5.3 生产日志能检索到 `N MCP server(s), M skill root(s), K skill byte(s)`，且数值与 profile 文件实际条数一致
