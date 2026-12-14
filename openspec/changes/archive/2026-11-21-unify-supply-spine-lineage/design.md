# Design

## Context

动机见 proposal.md「Why」。这里只记约束（2026-11-21 实测）：

- **库存真源**：facet 进程的 `/data/facet/packs.db`（pack 141 / skill 108 / mcp 28 / facade 27 /
  official-data 483）。facet 是 `hostNetwork: true` + `dnsPolicy: Default`，钉在 cheap-3
  （`liuliangjkiimypbdzxa`），Recreate 策略，端口 3200 只能靠 loopback 互访。
- **广场静态站**在另一台主机（雷池 WAF 之后，Caddy `file_server`），由 cheap1 的 cron
  `17 4 * * *` 驱动「一次性 node:22-alpine 容器跑 `plaza-export.mjs` → tar → scp → 原子落位」。
- **registry**（cheap-6）已经在 `SPINE_REPLICA_MODE=1` 下跑脊柱副本
  （`/app/registry/repositories/spine/`，`spine_replica.db`：31 server + 238 skill，分钟级 pull），
  `spine_sync_state` 里存着 `as_of` / `pulled_at` / `stale` / 双计数。
  生产 tag `sha-5a668e2` 出自**公开出片仓** `FindDataTechnology/fd-mcp-registry` 的 `main`，
  GHA 2026-11-20T15:27Z 由该提交构建成功；该树内脊柱模块十个文件齐全，`1a78ace` 是其祖先。
  **本地 `~/code/mcp-gateway-registry` 是另一个仓**（上游 fork，谱系独立），拿它核对生产 sha
  必然「解析不到」——这是 2026-11-21 实查纠正的一处误判。
- 维护台账 §17.1 仍写「生产 registry = `sha-1a78ace`」，与部署清单的 `sha-5a668e2` 不符：
  **记录落后于事实**，不是代码不可重建。
- facet 的 `machine-paths.js` 刻意对这四条根路径返回空 404（当时机器面归广场域）。
- `facet-packs-backup` 只拷 `packs.db` + 两个边车；`bindings.json` 与落地目录不在任何备份里。

## Goals / Non-Goals

**Goals:**

- 一个进程（facet）产出并直供门厅 + 四个根机器面 + 每素材页，导出在进程内有界周期 + 发布事件触发。
- 生产在跑的每一个 registry 能力都能从谱系分支重建出来（本轮第一步）。
- registry 退出产品面，只留执行面与操作员面。
- 脊柱的完整状态可备份、可恢复，且恢复有实测证据。
- 副本陈旧度对消费面可见。

**Non-Goals:**

- 域名与边缘证书（C2 `front-door-on-facet`）。
- 重写 registry（ADR-0017 仍有效）。
- 扩物种枚举；插件、注释层、舰队模板都不升物种。
- 把 registry 控制台整站 absorb 进谦面（若未来需要，需另立变更，见 D4）。
- 壹座本体 `platform.*` / `paas-admin.*`。

## Decisions

### D1 先修记录，再动任何一处运行时行为

**决定**：任务的第一个组从「合分支重建镜像」改为**「把记录校准到事实，并让校准可自动判红」**：
生产 `sha-5a668e2` 已在出片仓可达、GHA 已成功构建过它，能力面无需重建；缺的是
维护台账 §17.1 的 tag、以及一道能发现「部署清单里的 tag ≠ 台账里的 tag」的检查。

**被否**：
- 按原计划重建镜像（会产出一个内容等价、sha 不同的新 tag，换 tag 本身是一次无收益的停服窗口）。
- 什么都不做，只改文档（台账会再次腐化——它已经是第三份会 rot 的表）。

**原判词订正（2026-11-21 实查）**：本设计初稿写「脊柱适配器只在分叉仓分支、生产镜像不可解析」，
依据是本地 `~/code/mcp-gateway-registry`。该仓是上游 fork（谱系独立，ADR-0017），**不是出片仓**；
出片仓是 `FindDataTechnology/fd-mcp-registry`，`5a668e2` 在其中且含完整脊柱模块。判词错误，
需求侧的「可重建」要求保留（它本就成立），任务 1.x 改写为记录校准 + 检查脚本。

### D2 导出在 facet 进程内，落地目录由 hostPath 提供

**决定**：facet 启动时读 `FACET_SITE_ROOT`（hostPath），按三件事运行导出：
1. 启动后立即一次（自愈：进程重启即补）；
2. 有界周期（默认每日一次，可配）；
3. 发布事件（写闸成功、pack 发布成功）后去抖触发。

导出物写到 `FACET_SITE_ROOT/.staging-<ts>/`，全部成功后原子换目录（一次 `rename`）；任何一步失败即
丢弃 staging，线上仍是上一代。**门厅静态件（`index.html`/`style.css`/`script.js`/`locales/`）来自镜像内
的 `site-plaza/` 构建产物，与导出物合并后整体落地**——门厅不是运行时可编辑的数据，它是随镜像走的代码。

**被否**：
- 保留主机 cron（失败形态静默，两个 change 已各栽一次）。
- 让导出写镜像内的只读层（容器 is not writable / 重启即丢）。
- 把导出搬到 CI（私有仓 Actions 被计费挡，见 `plaza-refresh.yml` 里已写死的实测结论）。

### D3 机器面归属闸从「404」反转为「必须回答，答不上 503」

**决定**：`machine-paths.js` 的语义改为：本域拥有这四条路径 ⇒ 命中就必须答 file-server 的真字节；
文件缺失或不可读 ⇒ **503 + 纯文本错误**，绝不 next() 到 SPA catch-all。仍然保留「不拥有该面则 404」
这条分支，因为未来可能有第二个 host 挂同一进程（C2 会把 `agent.` 变成这个角色的一段时间）。

**判据**：`curl -sI <host>/llms.txt | grep -E '^HTTP|content-type'` 必须是 200 + text/plain（或
application/json），或 503；**出现 `text/html` 即失败**。这一条必须在测试里红一次（注入「文件缺失」
断言 503 而非 200）。

**被否**：
- 保留 404（本域现在是拥有者，404 会把真缺口伪装成「这里没有机器面」）。
- 回落 SPA（软 200，最坏形态）。

### D4 registry 交出产品面，但控制台不整站迁入

**决定**：
- 匿名根 `/` 从「渲染落地页」改为 302 到供给域正门；
- 落地页资产（`landing-config.yaml` + 镜像内 `static_landing/`）从部署中移除；
- 控制台品牌串从产品名改为操作员命名（注册处 / registry console），登录页标题同步；
- 控制台的 **server / agent / skill 三个目录浏览页**标为 deprecated：页面仍在（操作员排障要用），
  但顶部提示「目录以供给域为准，此处为执行面视图」，且**不再作为产品入口**被任何产品面链接。

**被否**：
- iframe / 反向代理整站进谦面 `#/console`：双份 i18n、双份品牌、`ROOT_PATH` 下 cookie 域与
  OAuth 回调路径全部要重配，而它正是 fork 里最不该碰的部分；收益只是省掉一次跳转。
- 直接删掉目录页：操作员排障需要看到执行面的真实条目（含未公开、含探测状态）。

### D5 facade 吸收 AgentCard，枚举不动

**决定**：`facade` 条目新增 `runnable`（`installable`/`reachable`）与
`deployment: {state, provenance}`。registry 里注册了但没部署的 agent ⇒ `reachable` + `state: undeployed`
+ provenance 指向 registry。物种枚举 `SUPPLY_SPECIES` 与 `SUPPLY_SPECIES_VERSION` 不变。

**被否**：
- 新增第七个物种 `agent`：消费者视角只有一个问题「能不能用、怎么用」，两个都叫 agent 的物种是命名债。
- 沿用 pack badge 推导（`agent-materials-plaza` 已明令禁止：「不得由另一物种的徽标推导物种」）。

### D6 备份先补齐，再谈迁门厅

**决定**：`facet-packs-backup` 扩展到同时拷 `bindings.json` 与 `FACET_SITE_ROOT`（落地目录可重建，
拷它是为了让「恢复后立即能服务」不依赖一次成功导出），并按 WAL 语义取备份（`sqlite3 .backup`
或对 stop-writing 快照拷三件套）。恢复演练必须**真的跑一次**并把证据写进台账。

**被否**：
- 先迁门厅再补备份（备份洞只会变大）。
- 只加作业不做演练（`local-path` 与 offsite 两次假绿的历史证明「有作业」不是证据）。

### D7 陈旧度按「上次成功 pull 的时间」表达，不按布尔

**决定**：registry 的副本状态暴露 `lastSuccessfulPullAt` + `stale: bool`，`stale` 由「距上次成功超过
N 个周期」推导，而不是由「最近一次请求是否成功」或「进程是否刚启动」推导。进程重启不清陈旧度——
它存在 replica 的 `spine_sync_state` 里，不存内存（这是「内存态在 pod 滚动时静默清零」那类坑的正面写法）。

## Risks / Trade-offs

- **D1 的记录校准会推翻台账里其它「生产跑的是哪个 tag」的记载**：§17.1 只是最先发现的一处。
  → 校准脚本查的是「部署清单 ↔ 台账 ↔ 出片仓可达性」三者，不查人写的散句；散句在 1.2 一次性顺过。
- **D2 导出进进程会抬高 facet 的内存/耗时**：广场导出是全量（1000+ 页）。→ 导出在子进程/低优先级执行，
  不阻塞 HTTP；导出期间的门厅读取仍指向上一代目录（原子换目录保证）。
- **D2 落地目录在 hostPath 上，facet 是 `Recreate` 策略**：换 pod 时新 pod 会先看到旧目录 → 先服务旧
  一代（正确行为），再触发一次导出。
- **D3 反转闸时若导出从未成功**：机器面在本域会 503。→ 保留部署期种子（镜像内的上一代生成物）作为
  启动时的最低库存，让「刚上线还没导完」不至于对外 503。
- **D4 退役落地页会让外部指向 registry 域的旧链接落到 302**：→ 302 目标就是供给域正门，语义正确；
  且 C2 会把 `mcp.` 的匿名根也指向同一处。
- **D5 语义变化会让部分条目的 `facade` 计数上升**（吸收 AgentCard）：`counts.json` 会变，而
  `agent-materials-plaza` 的对账门要求导出的数与源相等。→ 源侧（facade 投影）在同一变更里改，
  对账门拿新源对照，不需要放宽门。
- **D6 备份体积**：落地目录是 1000+ 静态页（约数十 MB）。→ 按「可重建优先」策略，落地目录每日只留
  最近一代 + 一份周档。

## Migration Plan

1. **组 1（记录校准）**：核对生产 tag 的真实出处 → 校准台账 §17.1 → 写并挂上
   `check_registry_image_lineage.py`。**不换 tag、不出新片**。回滚 = 无需回滚（纯记录 + 只读检查）。
2. **组 2（机器面与门厅）**：先在 facet 上开 `FACET_SITE_ROOT` 只读影子（导出写到影子目录，不对外），
   对照影子与线上广场的 `catalog.json` 逐字节；一致后再切 Caddy 上游（C2 之前仍由广场域服务，本组只
   让 facet 具备直供能力并自证）。回滚 = 关开关，门厅回落到原静态站。
3. **组 3（registry 退出产品面）**：落地页退役 + 品牌改操作员命名 + 目录页标弃用。回滚 = 恢复
   `landing-config.yaml` 与镜像内基线目录（两者都保留在部署仓，不删文件，只停挂载）。
4. **组 4（备份与演练）**：补作业 → 演练 → 台账。
5. **组 5（facade 吸收）**：字段 + 投影 + 对账门跑通。

## Open Questions

- 门厅静态件的构建产物是否继续留在 `paas` 镜像里，还是在出片时由 `site-plaza/` 打进 facet 镜像层？
  两者都能满足需求；本设计倾向「进镜像」（门厅是代码）。实现时若镜像体积明显变大（当前 141 页 × 五语），
  可改为「构建期产出 → 打进镜像只读层」，仍不改任何需求。
