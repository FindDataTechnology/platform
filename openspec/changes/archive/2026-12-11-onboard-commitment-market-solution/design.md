# Design

## Context

承诺市场（求职/招聘）在 2026-12-06 已具备可运行的服务面与市场面：五个谦面套装已上架，`fd-commitment-registry` 已部署并带共享 bearer 门，陈旧扫描 CronJob 已 `electrified`，首条真实账本 `cm-seed20261206` / `v-seed20261206` 已落。它的价值不在「再做一个招聘站」，而在把一份工作变成**可被第三方复跑的履约凭证**：边界正反两面、判据派发冻结、执行者不得自证、通过有保质期、雇主事实按主体锚核验、试作三件套。

但领域解决方案系统没有接住它：

- `domain-catalog.json` 现有 16 个领域，无 `commitment-market`；`domain-dossiers.json`、`domain-demo-channels.json`、`domain-demo-readiness.json` 同样没有。
- `check_domain_catalog.py` 当前因 `education` 在目录、不在就绪账本而 rc=1；`check_demo_channels.py` 绿（14 个 demo 域）；`check_domain_backing.py` 绿（11 个领域有背书，市场 160 个名字）。
- `check_domain_backing.py` 只对市场 display name 做解析，不核套装声明的 `mcpServers` / `allowTools`；一个套装可以「名字在、装得上、工具全死」而背书闸仍绿。
- `domain-demo-readiness` 只要求领域有证据，不要求探针覆盖方案声明的每个 MCP server；六 server 的方案可以只探一个 server 就读作可试。
- `domain-demo-vertical-slice` 要求 `demo_account` 与 `reset` 成对，但没有说**追加型账本**怎么复位；删除裁决记录会毁掉凭证链，不能当 reset。

本 change 先把这个方案接进谦面方案频道，再把它暴露的两个系统缺口补成通用闸。

## Goals / Non-Goals

**Goals:**
- `commitment-market` 成为可发现、可试、可核的一等领域方案：目录、档案、就绪账本、演示通道四处同 id。
- 方案页同时讲清需求方与供给方两侧，绑定全部五个已上架套装，不把双边市场压成一句「招聘套件」。
- 首试给出一条真实、可复跑、能显示「曾通过但已陈旧」的账本证据；不手写样例、不把 `state=pass` 单独渲染成绿色。
- 套装 MCP 闭包与探针覆盖成为可机检的通用要求；承诺市场是第一个被它约束的方案。
- 追加型账本的演示边界写死：只读或独立演示命名空间，不得写生产账本、不得删记录复位。
- 先修 `education` 漂移，再新增领域；新增前后的红绿可区分。

**Non-Goals:**
- 不新建招聘站、不做简历解析/匹配、不做 ATS 内嵌、不做岗位列表。
- 不修改 `fd-commitment-registry` 的运行时契约（工具名、表名、env、MCP 端点）；本 change 只读消费。
- 不修改五个套装的 manifest 或技能正文；它们已上架，改内容走独立 change。
- 不在本 change 内实现「写入演示命名空间」；首试只读，写入演示留作后续 change（见 Open Questions）。
- 不把承诺市场提升为第六/第七条产品线 slug；本 change 只登记在 `facet` 线下。
- 不解决试作付费的监管口径；方案页只执行既有的「范围/付费/同意」三件套与六条负面清单。

## Decisions

### 1. 领域 id `commitment-market`，line `facet`，不新增 line slug

**决策**：目录条目 `id: "commitment-market"`、`line: "facet"`、`visibility: "public"`、`order: 160`；label 用「承诺市场（求职/招聘 · 双边可裁）」。不新增 `commitment` line，也不改五线 slug 契约。

**理由**：谦面是 pack 市场与方案频道的宿主，承诺市场的交付形态就是谦面套装；把领域挂在 facet 线下，用户从 `#/domains` 的谦面分组就能看到。新增 line 会改公开目录形状与官网导航，收益只是多一个 tab，不值得。

**替代**：照 ERP 先例新增 `commitment` 板块 line。否决——本 change 的目标是方案可见，不是导航扩容；若日后需要独立 tab，另立 change 扩 `lines`，不影响本领域 id。

### 2. 绑定五个套装：两侧 required，三协议 optional

**决策**：

```
承诺市场 · 需求方   sZCzVC4Jg6NOdg5JfdPFdQ  required  role=需求方/立契
承诺市场 · 供给方   kt_Fa1cmqBpZ0hOtmR9SMQ  required  role=供给方/竞契
承诺协议           XrcoYAtPtP_oRWNkQmFBzg  optional  role=共用协议
裁决协议           8jXkCpwFe6dIZctAlpBaLQ  optional  role=共用协议
责任协议           1pY6RBfVPGHpE_Q2QlNmPQ  optional  role=共用协议
```

**理由**：这是一套双边市场，只列需求方等于把「候选人带证据议价」这一半藏掉；三份协议是两个垂直包内联的共用语法，单列出来是给只想拿协议的作者用。`domain-catalog` 的套装要求是「列出该领域全部直接相关的已上架套件」，五个都在范围内。

**代价**：方案页会比其他领域多四个套装入口。用 `required|optional` 与角色标签分组，不堆成一张平表。

### 3. 首试只读种子，写入演示另立

**决策**：首试 prompt 读取 `cm-seed20261206` 与 `v-seed20261206`，页面显示交付/不交付、判据版本、裁决三态与 `stale/staleReasons`；样例正文来自 `get_commitment`/`get_verdict` 的真实返回，带 `source` 与 `as_of`。另给一句「把这句话立成承诺」的草稿 prompt，只生成草稿、不写登记账；任何写入动作必须显式标注「写入演示账本」并有清账路径。

**理由**：`fd-commitment-registry` 是单库、追加型的生产账本；公开首试直接写入会污染凭证链，也会把「演示数据」混进真实履历。种子对恰好展示了这套方案最重要的性质：**一条 `pass` 可以因判据升版而陈旧**——这比一条新写的「通过」更有说服力。

**替代**：首试直接 `create_commitment` 写生产账本。否决——破坏 append-only 凭证语义；用删除记录复位更不可接受。

### 4. 探针覆盖三层，四态退出码

**决策**：新增 `commitment_market_probe.py`，一次运行覆盖：

1. **市场层**：五个套装页 200 且名字对；
2. **账本层**：`get_commitment("cm-seed20261206")` 与 `get_verdict("v-seed20261206")` 返回 `status=ok`，且裁决带 `stale=true` 与 `staleReasons`；
3. **雇主工具层**：`ia35_company_search(credit_code=91440300708461136T)` 命中 1 行；`wenshu_search("华为技术有限公司劳动争议")` ≥1；`wenshu_search("华为技术有限公司 劳动争议")` = 0（假零命中反例）；`province_wage_read(北京市, 2024, urban_unit)` = 224608。

退出码：`0` 全绿；`1` 不一致（套装缺、种子缺、工具缺、反例不再成立）；`2` 判不出（市场/网关/凭据不可达）；`3` 能力缺失（server 未上牌或工具不在 commercial 面）。登记进 `chain-probes.json`；首次全绿后升 `electrified`，之前 `probe_only`。

**理由**：方案的价值横跨市场、账本、雇主工具三层；只探套装页会漏掉「装得上但账本死了」。带空格反例是既有的「假零命中」判据，必须让它继续能红；它不再为 0 时说明技能文案要复核，探针应报红而不是静默放过。

**代价**：探针需要网关令牌。无令牌时 rc=2，页面显示「待复测」，不显示绿色——这是有意的。

### 5. MCP 闭包进 `check_domain_backing.py`，不另起脚本

**决策**：扩展 `check_domain_backing.py`：对每个有 `packs` 的领域，解析每个 `packId` 的 manifest `mcpServers[]`；逐 server 调 `GET /api/servers/<registryName>` 断言在册且 enabled；逐 `allowTools` 断言在该 server 的 `commercial_tools` 内。第一方套装从 `fleet-packs/**/manifest.json` 按 display name 取 manifest；第三方套装从市场详情 API 取；两者都取不到时判「判不出」，不判一致。负例自测：注入缺失 server、注入非 commercial 工具，两臂都必须红。

**理由**：现有闸只核 display name，无法发现「套装在、工具死」。放在同一个脚本里可以复用已有的市场拉取与三态退出码，避免第二套网络路径。承诺市场有六个 server，是这条闸的第一个真实样本。

**替代**：新建 `check_solution_mcp_closure.py`。否决——两套脚本会各自维护市场分页、超时与三态；同一个领域的背书应该一次求值。

### 6. 探针覆盖进 `domain-demo-readiness`

**决策**：方案声明的每个 MCP server 必须至少有一个工具被该领域的探针调用；缺一个判该领域失败并点名 server，不判「判不出」。工具缺失/凭据不可用/上游不可达三类失败分类分别记录。

**理由**：一个套装装得上、但六个 server 里死了一个，用户看到的是「装好了但不能用」；这比装不上更坏。就绪读数必须反映整条声明链，而不是任意一条通道。

### 7. 追加型账本的写入演示：只读或独立命名空间

**决策**：任何向承诺/裁决/审计账本写入的演示，必须使用可清账的演示命名空间（独立 DB/tenant/instance）或保持只读；不得向生产账本写演示数据；不得以删除生产记录作为复位。首试只读，因此不需要 `demo_account`/`reset`；将来加写入演示时，`reset` 必须指向独立命名空间的清理，而不是删记录。

**理由**：裁决账是凭证层，记录的价值在于「不可改写、可复跑、会过期」；删除记录等于伪造历史。`domain-demo-vertical-slice` 现有的 `api`/`instance` 两值复位没有覆盖「追加型账本」，这里补上语义。

### 8. 先修 `education` 漂移，再加领域

**决策**：在添加 `commitment-market` 之前，先把 `education` 与 `domain-coverage.json`、`domain-demo-readiness.json` 对齐（补 coverage 与账本行，或从目录/档案移除该领域——以该领域是否真的可展示为准）。`check_domain_catalog.py` 回绿后，再做新增。

**理由**：当前目录闸已经是红；在红上再加一个领域，无法区分「新领域导致的红」与「旧漂移」。这也是 `criterion-must-fire-on-real-data` 的同一条纪律：判据要先能在已知坏数据上红，再用来判新数据。

**风险**：`education` 可能是并行会话的在途改动。只补账本行/移除目录条目，不碰其它字段；先看 `git status` 与最近提交，避免覆盖别人的工作。

### 9. UI 复用共享 `DomainSolutionView`，新增块可选

**决策**：在 `paas/web/src/components/domain/DomainSolutionView.tsx` 增加可选的 `distinct`、`solves`、三态裁决、雇主三态块；只有字段存在时渲染。谦面 `DomainDetailView` 传新字段；壹座现有调用不传，行为不变。不 fork 一个 facet 专用详情页。

**理由**：共享视图已经是三面同源的落点；fork 会制造第二套口径。可选 props 是最小侵入，也符合 `facet-solution-channel` 的「保持壹座现有渲染」约束。

### 10. 官网只做派生，不新增板块

**决策**：目录是三面共用的，官网 `/domains` 会自动出现 `commitment-market`；它的 `line` 是 `facet`，所以归在谦面组。官网主 CTA 指向谦面方案频道（由在途 `facet-solution-channel` 提供），不新增官网板块 tab，不改五线口径。

**理由**：方案频道在谦面，官网是发现面；两边同 id 深链即可。新增第六个 tab 会把「板块」与「产品线」再次混在一起，违背 `domain-catalog` 的五线 + 板块口径。

## Risks / Trade-offs

- **[种子被清或账本重建]** → 首试样例消失。页面必须显示「暂无可读种子」并给出 `get_commitment` 的复跑命令，不得编造样例；探针 rc=1 点名缺失种子。
- **[探针无令牌]** → rc=2，页面显示「待复测」。这是诚实状态，不得为了绿灯把凭据写进脚本或页面。
- **[市场详情 API 不暴露 `mcpServers`]** → 第一方套装从源 manifest 取；第三方套装取不到时判「判不出」，不判一致。若长期取不到，推动市场详情 API 增加只读字段（独立 change）。
- **[`wenshu` 空格反例失效]** → 探针 rc=1，提示复核 `employer-attestation` 的假零命中警告；不把「反例不再成立」误判成方案坏。
- **[`education` 漂移是并行会话在途]** → 先 `git status`/最近提交；只改账本行或目录条目，不 `git add -A`；若冲突，停下并让 owning session 处理。
- **[在途 `facet-solution-channel` 改 `domains.json` 形状]** → 本 change 依赖其结构化 `packs[]` 与 `#/solutions/:id`；落地顺序在其后或并行，冲突时以该 change 的目录形状为准，不复制一套 `faces` 逻辑。
- **[官网出现新领域但 CTA 旧]** → 部署后抓 `/domains` 与 `/domains/commitment-market` 的 HTML，断言 CTA host 为 facet；否则回退 CTA 常量。
- **[方案页把「求职/招聘」读成岗位站]** → 边界块必须首屏可见：不做岗位列表、不做简历匹配、不做 ATS；平台不代赔、不保证录用。

## Migration Plan

1. **阶段 0：闸回绿**
   - 修 `education` 与就绪账本的漂移；跑 `check_domain_catalog.py` 至 rc=0。
   - 记录修前 rc=1 的红证与修后绿证。
2. **阶段 1：数据登记**
   - 加 `commitment-market` 目录条目、档案、就绪账本行；先不加 `demo` 通道，避免无证据的按钮。
   - 跑 `check_domain_catalog.py`、`check_domain_backing.py`、`check_demo_channels.py`。
3. **阶段 2：真实首试与演示通道**
   - 用 `get_commitment`/`get_verdict` 取种子真实返回，写入档案 `example_exchange` 与目录 `demo.sample`；加 `workspace` 通道证据。
   - 跑 `check_demo_channels.py`，确认 `verified_at` 在 30 天窗内。
4. **阶段 3：方案页**
   - `DomainSolutionView` 加 `distinct`/`solves`/三态裁决/雇主三态块；谦面详情传字段；跑 `npm run check:locales`、typecheck、facet build、壹座 typecheck。
5. **阶段 4：探针与闸**
   - 写 `commitment_market_probe.py`，跑四态；登记 `chain-probes.json`。
   - 扩展 `check_domain_backing.py` 的 MCP 闭包与负例自测；扩展 `domain_demo_readiness.py` 的 server 覆盖。
6. **阶段 5：派生与出片**
   - `sync_domains_site.py` 三面派生，`check_domain_render_parity.mjs` 绿；官网/facet 构建；bump `fd-infra-deploy` tag → ArgoCD sync → in-pod 验证。
7. **阶段 6：归档**
   - 线上验收证据留档；同步 `commitment-market-solution`、`domain-solution-dossier`、`domain-demo-readiness`、`domain-demo-vertical-slice` 四个 spec 后归档。

**回滚**：数据条目是 JSON，回滚=恢复上一版四个 JSON 与派生副本；UI 回滚=隐藏新块（字段缺省即不渲染）；探针回滚=从 `chain-probes.json` 移除或降 `probe_only`；不删除任何账本记录。

## Open Questions

- 承诺市场日后是否需要独立板块 line/tab？当前挂 `facet`；若官网导航需要第六个板块，另立 change 扩 `lines`。
- 写入型演示是否值得做一个独立演示命名空间（独立 SQLite/tenant + `reset`）？本 change 首试只读，写入演示留待后续。
- 三份协议包是否应改为 required？当前 optional：两个垂直包已内联协议，单装协议包的作者是少数。
- 官网领域详情的主 CTA 是否统一指向谦面 `#/solutions/commitment-market`？本 change 依赖在途 `facet-solution-channel` 的 CTA 规则，不另造。
