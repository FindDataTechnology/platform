# FACET 本地部署指南

**不用装我们的软件。你自己机器上粘一条命令，FACET 就在本地跑起来。**

- 适用系统：macOS / Linux / Windows（WSL）
- 全程耗时：约 3 分钟
- 需要什么：Node.js ≥ 20、一个能联网的终端
- **不需要**：Docker、PostgreSQL、我们的服务器、任何账号

> 本文所有命令均在 macOS + Node v26.13.0 + facet 0.5.6 / 0.5.7 / 0.5.8 上实测通过（2027-01-01 ~ 01-02）。未经实测的部分会明确标注「未实测」。

---

## 0. 先选一条路

不同的人装 FACET 是为了不同的事，别一上来就全装。

| 你是 | 想要 | 走 |
|---|---|---|
| **A. 我只想用现成的能力**（装在 Claude Code / Cursor / Codex / 豆包 / WorkBuddy 里） | 让我的 AI 助手会做具体领域的事 | [第 2 步](#2-第一条命令) → [第 4 步](#4-装-packsfacet-本体不含能力) → [第 5 步](#5-接入你的-ai-工具) |
| **B. 我要 AI 在我本机动真格**（改代码、跑命令、写文件） | 一个能干活的本地 agent | [第 2 步](#2-第一条命令) → [第 4 步](#4-装-packsfacet-本体不含能力) → [第 5.2 节](#52-通用接入任意-mcp-客户端) |
| **C. 我要在自己机器上跑团队 / 多机** | 一套持续运行的 agent 集群 | [第 2 步](#2-第一条命令) → [第 4 步](#4-装-packsfacet-本体不含能力) → [附录 C](#附录-c什么时候才真的需要-postgres) |

绝大多数人只需要 **A**。A 路走完，你在终端里只会用到 `npx`，不用记别的。

**一条必须先说清的事：FACET 本体是个空内核，能力全在 pack 里。** 只跑完第 2、3 步，你的 AI 助手什么都不会多——所以第 4 步不是可选项。

---

## 1. 前置条件

| 项 | 要求 | 说明 |
|---|---|---|
| Node.js | **≥ 20** | `npm view @finddatatechnology/facet engines` 实测返回 `{ node: '>=20' }` |
| 包管理器 | npm（随 Node 自带） | 不需要 yarn / pnpm |
| 网络 | 能访问 npm 源 | 国内见[第 6 节](#6-国内网络) |
| 磁盘 | 约 50 MB 起 | 装包时解压约 5 MB，运行态数据另计 |
| 权限 | 普通用户即可 | 不需要 root / sudo |
| 数据库 | **不需要** | Postgres 只在 C 路上才用得上，见附录 C |
| Docker | **不需要** | — |

先确认 Node 版本：

```bash
node -v      # 需要 v20 或更高
npm -v
```

版本低于 20 就去 <https://nodejs.org> 装 LTS。

---

## 2. 第一条命令

```bash
npx -y @finddatatechnology/facet@0.5.8 list --limit 6
```

会打印类似这样的输出（实测）：

```
Facet catalog · https://facet.finddatatech.cloud

0J-_Tt1Zb88ZlTLoQcgwRA  v1  模型训练工作台 · facet
    FACET 模型飞轮的 pack 自带工作台：一页看清 17 个领域走到哪一步…
fHSGscAwbnzV3F83J2giPg  v1  模型训练 · tool
    面向企业与个人训练专属决策模型的交付 Pack…

50 total, showing first 6 (--limit up to 100).

Install: npx @finddatatechnology/facet install <id>
```

看到 `50 total` 就说明：Node 没问题、网络没问题、CLI 已经在跑。**这一步不会往你机器上写任何东西**，只是读一次目录。

> 懒人做法：把这一长串定义成别名，后面就只打 `facet`。
>
> ```bash
> facet() { npx -y @finddatatechnology/facet@0.5.8 "$@"; }
> ```
>
> 加进 `~/.zshrc` 或 `~/.bashrc` 就能长期用。这等价于 `npx`，不往系统里装任何东西。

---

## 3. 先体检，别急着装

```bash
npx -y @finddatatechnology/facet@0.5.8 doctor
```

这是**只读**命令，不改任何东西。它会告诉你缺什么。实测输出长这样：

```
facet doctor · 环境体检（target=claude-code）
  ✓ facet 0.5.8 · node 26.13.0
  ✓ 数据目录 …/.facet
  ✓ 磁盘：可用 32.00 GB（写盘门槛 1.00 GB）
  ✗ 未发现已装的 AI harness
      → 装一个（claude-code / cursor / codex / qwen…），或 --target 手动指定
  ✗ 未配置 provider（模型调用没有凭证）
      → facet provider --base-url <url> --api-key <key>
  ✗ 缺工具面调用键 wgk-（授权访问 MCP / 工具面）
      → facet connect --registry https://mcp.finddatatech.cloud
  ✗ 缺模型调用键 sk-（付你自己的 LLM 调用费）
      → facet key provision --target claude-code
  ✓ 已装 0 个 pack
```

### 怎么读这份体检

| 行 | 含义 | 必须补吗 |
|---|---|---|
| `✓ facet / node / 数据目录 / 磁盘` | 基础环境就绪 | 已经是 ✓ |
| `✗ 未发现已装的 AI harness` | 你机器上没检测到 Claude Code / Cursor 之类 | **只有 A 路需要**，且可用 `--target` 手动指定绕过 |
| `✗ 未配置 provider` | 没有模型凭证 | **要真跑 AI 就必须有**（见下） |
| `✗ 缺 wgk-` | 没有工具面通行钥匙 | 只在要调**远程** MCP 服务时需要 |
| `✗ 缺 sk-` | 没有平台发放的模型键 | 可选，你也可以用自己的 API key |
| `✓ 已装 N 个 pack` | 已装的包数量 | 信息项 |

**最重要的一条注意事项：FACET 不自带模型。** 它是个执行与编排层，模型调用要么用你自己的 API key，要么用平台发的 `sk-` 键。没有凭证，CLI 能跑、pack 能装、工具能列，但**对话不会出结果**。

用自己的模型凭证（BYOK，不进我们的系统）：

```bash
npx -y @finddatatechnology/facet@0.5.8 provider \
  --base-url https://api.openai.com/v1 \
  --api-key sk-你的key \
  --model gpt-4o-mini
```

凭证写到 `~/.facet/provider.json`，权限 `0600`，只在本地。

---

## 4. 装 packs（FACET 本体不含能力）

pack 是一份打包好的能力：技能正文 + MCP 引用 + 人设。装到你的 AI 工具里就能用。

先把这句记住：**FACET 本体是内核，不是应用。** 它干四件事——装包、记账、暴露本地 MCP 工具面、在你要跑团队时当控制面。真正的「会做事」全在 pack 里。只装 CLI 不装包，你的 AI 助手什么都不会多。

### 4.1 目录里到底有多少包

```bash
npx -y @finddatatechnology/facet@0.5.8 list --limit 100
```

实测输出 `50 total`（2027-01-01）。按线（`--line`）分开看：

| 线 | 包数 | 里面是什么 |
|---|---|---|
| 壹座 · 智能体团队 | 13 | 多岗团队模板：内容流水线、客服班组、投研晨会、官网内容团队… |
| toolkit | 8 | 单领域工具箱：数据本体、电商店面、营销信号、壹座建队验收… |
| 千面 · 业务流 | 6 | 内容制作岗位包、文本引擎、模型训练工作台、谦面工作台… |
| 柏讯 · 数据与情报 | 6 | 取数 / 商业分析 / 策略事件 / 舆情风险 / 模拟交易 |
| 识律 · 法律智能 | 3 | 法律自助、法律工作台、识律控制台伴随助手 |
| 未标线 + agent + tool | 14 | Builder 建队队、分身工坊、寻数分身、团队架构师、模型训练… |

比「有多少个」更要紧的是一个分水岭：**50 个里有 22 个是纯技能包**——不接任何 MCP、不需要任何键，装进去 AI 就多会一件本事；**另外 28 个要接平台 MCP**（需要 `wgk-` 调用键，个别还要求你进某个组）。所以第一步先装纯技能的，等你确认这套流程顺了，再去接键。

### 4.2 主理人是入口，不是一个必装的包

这件事先说清，不然很容易把它做成「客户先装一个自己还不会用的东西」：FACET 的**主理人**有两种壳，两者不是一回事。

| 壳 | 怎么来的 | 什么时候用 |
|---|---|---|
| **主理人窗口**（coordinator） | 什么都不装，`facet chat` 不给 `--pack` 时就自动是它（`--mode auto` → 无包 → coordinator），也可以 `--mode coordinator` 显式进 | 手里只有 CLI、还没决定要做什么：它只挂 7 个控制面工具——看状态 / 看已装 / 看详情 / 列市场 / 搜市场 / 装包 / 派发岗位 |
| **主理人包** | 市场里的「团队主理人（官方种子）」`r6jfwR2ZXcgSLPoYqDhuKg`（1 岗 2 技能），或仓库里的五岗版「主理人团队」（主理人 / 寻队官 / 计划官 / 军师 / 书记） | 已经跑在壹座、或已接平台 MCP：这两个包的 `mcpServers` 是 `steward`、`fleet-architect`、`fd-memory`、`library`、`zhiyu-manager` 这类平台服务，裸 harness 里装上会「技能在、工具不在」 |

所以「主理人包必须装」这条我们不写。**裸装 CLI 的客户，主理人就是那个默认窗口**——0.5.8 起它自己就能查市场、装包，不需要先装任何包；等客户真在壹座里跑团队，再装主理人包，那时依赖的 MCP 也都在。

主理人在窗口里干的事，顺序是固定的：

1. 先看你已经有什么（`packs_list` / `pack_show`），别重复装；
2. 不够就搜市场（`market_search` / `market_list`），把「这包能给什么、要不要 `wgk-` 键或进组、装到哪个 harness」讲清楚；
3. 你点头才 `pack_install`（`confirm:true`），一次一个，带写入路径与审计回执；
4. 真活不在主窗口扮演，用 `role_dispatch` 派给对应岗位，再把结果整合回来。

「要不要上 Tide、用哪个开发模式、需不需要 Postgres」这类选择也先问主理人：它给一条明确路径（单机试用 / 多人协同 / 持续调度），而不是把一堆选项丢给客户自己挑。

实测（0.5.8，本机）：`facet chat --mode auto` 且没有 `--pack` 时，能力挂载计划落在 coordinator，`facet-core` 的 allowTools 正好是这 7 个（`status`、`packs_list`、`pack_show`、`market_list`、`market_search`、`pack_install`、`role_dispatch`）；平台义务 MCP 与岗位 MCP 一律不进这个窗口。

### 4.3 最小起步：先装一个，别一次装一堆

**不要预装全量。** 50 个包今天在目录里，明天可能 100 个：领域越铺越宽，一次性塞给客户几十个智能体，是心智负担而不是能力。起步只装**一个**跟你当下活儿对得上的包，跑通这条链路，剩下的用它自己的机制按需加。

三个不需要任何键的候选（实测，2027-01-02）：

| 包 | id | 技能数 | 装完你会多出什么 |
|---|---|---|---|
| 内容创作工作台 | `vG9ZfKRpcpm7cPAg9wxZhw` | 13 | 按周报 / 公告 / 长文出稿；把素材和新闻收成带出处的简报；出 docx / xlsx / pptx；用自然语言改 PDF；做品牌视觉 |
| 工程实践工作台 | `ijGYaDI-QRXFZyjjLi4cUQ` | 2 | 按工程指南设计并实现 MCP server；用 Playwright 验前端、排查 UI 行为 |
| 学习与技能工作台 | `rocCEamDFcdWhkt5LWlT8w` | 7 | 推荐学习路径；从零写 / 改 / 量技能；查平台操作与制作指南 |

```bash
F="npx -y @finddatatechnology/facet@0.5.8"
$F install vG9ZfKRpcpm7cPAg9wxZhw --target codex --project ~/my-project --no-write-mcp
```

实测：单包装完约 3.5 秒，内容创作工作台落 13 个 `SKILL.md`（三个包合计 22 个），`facet packs` 立刻能查。把 `--target codex` 换成你自己的工具（13 个目标见[附录 B](#附录-b13-个安装目标)）；`--project` 不填就是装到用户级全局，不跟项目走。

> 想让 AI 在你干活时自己判断「要不要再加一个包」，看下一节——那才是长期该走的路，4.3 只是让你有东西先跑起来。

### 4.4 缺能力时：让 AI 自己搜市场、按需装

这是这次新增的机制，也是我们不愿意预装全量的底气。`facet-core` 的工具面里补了三个工具，任何接了 `facet-core` 的 harness 里的 agent 都能自己走完「发现 → 报价 → 装一个」：

| 工具 | 干什么 | 读/写 |
|---|---|---|
| `facet_core_market_search` | 按关键词搜目录（跨线），返回包 id、所属线、技能数、是否官方 | 读（联网） |
| `facet_core_market_list` | 按线浏览目录（`line` + `limit`），看清这一线有什么 | 读（联网） |
| `facet_core_pack_install` | 装**一个**包，`packId` + `target`（可选 `project`） | 写，必须 `confirm:true` |

写工具的规矩和别的 Core 写工具一致：先向用户说明「装哪个、装到哪、要不要接键」，用户点头才带 `confirm:true`；返回审计回执（`~/.facet/core/audit.jsonl`）与 `idempotencyKey` 幂等。**我们的预期行为是一次装一个、装完就用**，不是把目录批量搬下来。

实测（2027-01-02，跑在本机 `facet core call` 上）：

```
facet_core_market_search {"q":"法律","limit":2}      → 命中「知验台评测工作台」等 2 条，带 lineLabel / skillCount
facet_core_pack_install {"packId":"rocCEamDFcdWhkt5LWlT8w","target":"claude-code",
                         "project":"/tmp/demo","confirm":true}
  → result.written: /tmp/demo/.claude/skills/<7 个技能>/SKILL.md + .mcp.json
  → receipt.id 落审计；重放同 idempotencyKey 直接返回缓存结果，不重复写
facet uninstall rocCEamDFcdWhkt5LWlT8w  → 账本清空，回到「本地无安装记录」
```

CLI 版本旧、工具面还没有这三个（0.5.6 及以前）时，agent 走等价的命令行即可，效果一样：

```bash
$F search 法律                        # = market_search
$F list --line "识律 · 法律智能"       # = market_list
$F install <packId> --target codex    # = pack_install
```

两条边界，写在这里省得你踩：

- **豆包（doubao）装不了 pack。** `install --target` 的 13 个目标里没有 doubao——豆包侧只能把 `facet-core` 当自定义连接器（STDIO `npx -y @finddatatechnology/facet@0.5.8 core mcp`）用工具面，没法把 pack 的 `SKILL.md` 落进去。要在豆包里真正用上某个包的能力，得换一个支持的 harness（WorkBuddy 在名单内），或让 AI 走 Bash 档直接调这个包背后的 MCP。
- **要接键的包，装上也用不了。** 目录里 28 个包依赖平台 MCP（`wgk-` 调用键，个别还要进组如 `legal` / `analysts`）。先确认用户有没有键，再决定装不装——别装一堆空壳。

### 4.5 想自己挑：三条路，都能落地

1. **按线看**：`$F list --line "识律 · 法律智能"` → 实测 3 条（法律自助、法律工作台、伴随助手）
2. **按词搜**：`$F search 法律` → 实测 4 条，跨线命中（法律三包 + 知验台评测、数据本体）
3. **看网页**：<https://facet.finddatatech.cloud> 是同一个目录的图形面，带每个包的示例指令，适合先读再装

**装之前不用猜依赖——`install` 的输出会直接告诉你这个包要接哪些 MCP、要进哪个组**，实测原文：

```
· fd-legal-search-mcp（需要组：legal）
  端点 https://mcp.finddatatech.cloud/fd-legal-search-mcp/mcp — 连接需 wgk- 调用键
```

看到这一段就说明这个包不是纯技能的，想真用得上得走第 5 节接 MCP。不想要的包，`uninstall` 撤掉即可（只撤账本记录的字节）。

### 4.6 装完之后：查、更新、停用、撤

```bash
$F packs                              # 已装了什么（离线可读账本）
$F update <packId> --target codex     # 拉最新快照（实测已最新时输出 "already latest v11; nothing to update."）
$F disable <packId> --target codex    # 停用，保留记录
$F enable <packId> --target codex     # 恢复
$F uninstall <packId> --target codex  # 撤掉（实测逐个打印撤掉的 skill 目录）
```

参数说明：

| 参数 | 作用 | 默认 |
|---|---|---|
| `<packId>` | 目录里的那串 ID | 必填 |
| `--target` | 装到哪个 AI 工具 | `claude-code` |
| `--project <dir>` | 装到某个项目目录（项目级） | 不填 = 用户级全局 |
| `--no-write-mcp` | 不代写这个包的 MCP 连接配置 | 默认会代写 |
| `--dry-run` | 预演 | **有已知缺陷，见第 7 节** |

> 关于「内置包」：我们不把 pack 打进 npm 包。理由三条——内容创作工作台已经到 v11、客户装到的 CLI 可能是半年前的版本，内置必然过期；内置等于把内容版本绑死在 CLI 版本上；而从市场按 id 装只要几秒、可卸载可回滚，还能自己发布。所以「随指南一起装」做成了 4.3 的一条 `install` 命令，而不是塞进安装包；而「以后要加哪个」交给 4.4 那套发现—安装机制。

---

## 5. 接入你的 AI 工具

这一步是「**让它真的能用**」和「**只是把文件放过去**」的分界线。

FACET 把能力暴露成一个本地 stdio MCP 服务，任何支持 MCP 的客户端都能接。接入方式有两类：

### 5.1 自动写入（省事）

一条命令，直接把 MCP 配置写进对应工具的配置文件。实测支持的 target **只有 5 个**：

```bash
npx -y @finddatatechnology/facet@0.5.8 core install --target claude-code
```

```
facet core install --target claude-code|cursor|gemini-cli|qwen|codex [--project <dir>]
```

它的特点（官方说明原文）：**不需要调用键、不需要网络、不需要看板** —— 只往配置文件里写一条本地 stdio 条目，环境快照存在本地 `0600` 文件里。

如果你的工具在这 5 个里，到这一步就结束了。**装完记得重启你的 AI 工具**，MCP 配置一般只在启动时读。

### 5.2 通用接入（任意 MCP 客户端）

不在上面 5 个里？不要紧。所有支持 MCP 的客户端，填的都是同样两个值：

```
命令：npx
参数：-y @finddatatechnology/facet@0.5.8 core mcp
```

这个 stdio 服务实测握手成功：

```json
{"result":{"protocolVersion":"2024-11-05",
 "capabilities":{"tools":{}},
 "serverInfo":{"name":"facet-core","version":"0.5.8"},
 "instructions":"Facet Core is the harness-agnostic control face for Facet…"}}
```

它对外提供 **26 个工具**（`core tools` 实测 `count: 26`），统一前缀 `facet_core_*`：工作卡、agent 消息、目标、值班、叙事、注意力、记忆、pack 列表、Tide 状态。工具返回统一信封 `{schema:'facet-core-tool-result/1', ok, tool, data|error}`。

**如果 MCP 传输出问题，还有 Bash 兜底**（官方在 instructions 里就写了）：

```bash
npx -y @finddatatechnology/facet@0.5.8 core call facet_core_status
```

### 5.3 豆包（重点，需要手点一次）

豆包不在 `install --target` 的 13 个目标里，也不在 `core install` 的 5 个里，**不能用命令自动写入**。它走 UI：

1. 打开豆包 → 插件 / 连接器页面 → 右上角「+ 添加」→「**新建自定义连接器**
2. 传输类型选「**STDIO**」（用于连接本地运行的程序）
3. 命令填 `npx`，参数填 `-y @finddatatechnology/facet@0.5.8 core mcp`
4. 保存 → 确认连接器出现在列表里且状态为已连接

填完的效果：豆包这一侧的对话，可以调用你**本机**的 FACET 工具，算力全在你自己的机器上。

**这一步不能自动化**，必须点一次 UI。这是豆包客户端的设计，不是我们的限制。

> 注意：这个入口是**桌面版**的功能。手机上只有连接器的「安装/授权」面，没有「新建自定义连接器」；手机要用本机能力，正路是「手机遥控电脑」——在任务里连接那台已装豆包工作的电脑，远程调用它的文件和工具。

### 5.4 WorkBuddy

WorkBuddy 支持 MCP，但**我没有实测过它接受 `npx` 形式的本地 stdio 配置**（本机没有安装 WorkBuddy，只有配置残留）。这条路要验，先按它自己的 MCP 配置界面填上面那两行（命令 + 参数），填完能连上就成立。

### 5.5 一张表看完

| 工具 | 自动写入 | 手填 stdio | 实测状态 |
|---|---|---|---|
| Claude Code | ✅ `core install` | ✅ | 已实测 `core install` |
| Cursor | ✅ `core install` | ✅ | 已实测 `core install` |
| Gemini CLI | ✅ `core install` | ✅ | 已实测 `core install` |
| Qwen | ✅ `core install` | ✅ | 已实测 `core install` |
| Codex | ✅ `core install` | ✅ | 已实测 `core install` |
| **豆包（桌面版）** | ❌ | ✅ UI 新建连接器 | 已实测握手，**UI 步骤需你自己点一次** |
| **WorkBuddy** | ❌ | 待验证 | **未实测** |
| ZCode / OpenCode / Qoder / Pi / OpenClaw / Hermes / Trae | ❌ | ✅ | `install` 支持装技能，MCP 走手填 |

---

## 6. 国内网络

| 目标 | 实测结果 | 结论 |
|---|---|---|
| `registry.npmjs.org` | HTTP 200，0.83 s | **可用** |
| `registry.npmmirror.com` | HTTP 200，0.22 s | **更快，推荐** |
| `raw.githubusercontent.com` | **TLS 握手即断（curl 返回 000）** | **不可用，别设计依赖它** |

所以：

**（1）npm 加速**（可选，但国内建议开）：

```bash
npm config set registry https://registry.npmmirror.com
```

想改回来：`npm config set registry https://registry.npmjs.org`。

**（2）不要从 GitHub raw 取任何东西。** pack 内容一律走 `https://facet.finddatatech.cloud`（实测可用）。如果你自己写脚本去 `raw.githubusercontent.com` 拉文件，在国内客户机上一定失败——这是本机实测过的坑，不是猜的。

**（3）内网 / 离线环境**：`npx` 需要联网。真要离线，先在有网机器上 `npm pack @finddatatechnology/facet@0.5.8` 拿到 tgz，拷过去 `npm i -g ./finddatatechnology-facet-0.5.8.tgz`。

---

## 7. 十一个坑（都是实测踩过的）

1. **`--dry-run` 会真的写盘。** `install <pack> --dry-run` 实测照样把文件写进 `.codex/skills/`，而且**不进账本**——也就是说 `uninstall` 撤不掉它，留下孤儿文件。**不要在有价值的项目目录里跑 dry-run。**
2. **`PLATFORM_DATA_DIR` 没设时，可写状态会落到仓库根目录。** 启动时会打印警告：
   `[paths] PLATFORM_DATA_DIR and the store override are both unset; 'llm-providers.json' pins to <repo>/…/llm-providers.json (repo root, not cwd)`。
   建议显式设一下：`export PLATFORM_DATA_DIR=~/.facet/data`。
3. **你以为要装 Postgres，其实不用。** `core status` 在 PG 全部未配置时依然返回 `ok: true`，26 个工具全套可用。**别为了试用去装数据库。**
4. **FACET 不自带模型。** 没配 provider / `sk-` 时，CLI 能跑、能列工具，但对话出不来结果。这不是 bug。
5. **装完必须重启你的 AI 工具。** MCP 配置大多数客户端只在进程启动时读取。
6. **`doctor` 的 harness 探测不准。** 它可能报「未发现 harness」而你明明装了。用 `--target` 手动指定即可绕过，不影响后续使用。
7. **`install --target` 是 13 个，`core install --target` 只有 5 个。** 两个列表不一样，别混。前者决定「技能写到哪个目录」，后者决定「MCP 配置写进谁」。
8. **豆包那一步必须手点 UI。** 没有任何命令行能替你做，这是客户端功能边界。
9. **`uninstall` 只撤账本里记录的字节**，不碰 MCP 配置。想彻底干净，MCP 条目得手动删。
10. **别把 pack 和「跑起来」混为一谈。** pack 装进去是**能力定义**（技能文本 + MCP 引用）；真要让模型用上，得再接 MCP（第 5 节）。只装 pack 不接 MCP，你的 AI 只是「读到了一个说明书」，不能调用。
11. **`pack deps` / `permission check` 传 id 会报错（0.5.6 与 0.5.7 都没修）。** 按 `--help` 的写法传位置参数实测失败：0.5.6 报 `facet: Unknown option: <packId>`，0.5.7 报 `facet: 未知参数：<packId>`。装包前想看依赖与权限，就看 `install` 输出里那几行「需要组 / 连接需 wgk-」，等价且可用。

---

## 8. 故障排查

| 症状 | 原因 | 解法 |
|---|---|---|
| `npx` 卡住不动 | npm 源慢或不通 | 换 npmmirror（第 6 节）；或 `curl -I https://registry.npmmirror.com` 先验证 |
| `command not found: npx` | Node 没装 / 不在 PATH | 装 Node ≥ 20；检查 `which node` |
| 报 `engines` 不匹配 | Node < 20 | 升级 Node |
| `doctor` 全是 ✗ | 常见，不是坏了 | 只补你需要的项（第 3 节表格） |
| pack 装了但 AI 不会用 | 只装了技能，没接 MCP | 走第 5 节 |
| MCP 连不上 / 工具列表为空 | 客户端没重启 | 重启 AI 工具 |
| MCP 连上了但工具调用报错 | 传输层问题 | 用 Bash 兜底：`core call <tool>` |
| 对话没有输出 | 没配模型凭证 | 配 `provider` 或 `key provision` |
| 国内下载失败 | 走了 GitHub raw | 改用 `facet.finddatatech.cloud` |
| `uninstall` 撤不干净 | 用了 `--dry-run` 留下的孤儿 | 手动删目录（第 7 节第 1 条） |

自查三板斧：

```bash
npx -y @finddatatechnology/facet@0.5.8 doctor        # 环境
npx -y @finddatatechnology/facet@0.5.8 core status   # 工具面是否可达
npx -y @finddatatechnology/facet@0.5.8 packs         # 装了哪些
```

---

## 9. 卸载

```bash
# 撤掉某个 pack（只撤账本记录的字节）
npx -y @finddatatechnology/facet@0.5.8 uninstall <packId> --target <t>

# 停用但保留记录
npx -y @finddatatechnology/facet@0.5.8 disable <packId> --target <t>

# 想全清：删运行态目录
rm -rf ~/.facet
```

`~/.facet` 是 FACET 的全部本地状态（目录含 `data`、`chat`、`runtime`、`installed.json`）。删了等于恢复出厂。**别在它下面放别的东西。**

---

## 10. 诚实边界

| 是 | 不是 |
|---|---|
| CLI 是开源的（MIT），你可以审代码、自己编译 | 服务端的市场目录是我们运营的 |
| 运行全在你机器上，我们不碰你的数据和凭证 | 我们不会替你托管运行，也不承担你的算力 |
| pack 一旦安装就是本地快照，卸载/版本都在你手里 | 我们不会远程收回已安装的内容 |
| 模型凭证可以是你自己的 key，不进我们的系统 | 我们不做模型的代理转发 |
| 你可以自己发布 pack 到市场 | 我们不会替你审核别人的内容质量 |

两条版本边界，别被文档骗了：

- 那三个市场/安装工具（`market_search` / `market_list` / `pack_install`）**0.5.7** 进 Core（23 → 26 个），**0.5.8** 才挂进主理人窗口——`npx -y @finddatatechnology/facet@0.5.8 core tools` 实测 `count: 26`，`npm pack` 取回的 `dist/facet.js` 里能搜到 `# Facet 主理人（coordinator mode）` 与那 7 个控制工具。用 0.5.6 及更早的客户端没有这三个，走 4.4 里的 CLI 等价命令，效果一样。
- **国内镜像会滞后。** 本机 `registry` 指向 npmmirror 时实测 `npx …@0.5.7` 报 `ETARGET`（镜像还没同步），加 `--registry=https://registry.npmjs.org` 立刻可用；npm 官方源也可能有几秒到几分钟的索引延迟。
- 豆包支持是**工具面**的支持，不是**技能面**的支持：豆包能接 `facet-core` 的 MCP 工具，但装不了 pack 的 `SKILL.md`（第 4.4 节边界）。

一句话：**装在你机器上，跑在你机器上，凭证在你自己手里。**

---

## 附录 A：命令速查

```bash
F="npx -y @finddatatechnology/facet@0.5.8"

$F list --limit 20          # 看目录
$F list --line "识律 · 法律智能"   # 按线筛选
$F search 训练              # 搜
$F install <id> --target codex --project .   # 装 pack
$F packs                    # 已装
$F update <id> --target codex   # 拉最新快照
$F disable|enable <id> --target codex   # 停用 / 恢复
$F uninstall <id> --target codex             # 卸
$F doctor                   # 环境体检
$F core status              # 工具面状态
$F core tools               # 列出全部 Core 工具
$F core call facet_core_status               # Bash 降级调用
$F core install --target cursor              # 把 MCP 写进 Cursor
$F core mcp                 # 手工 stdio（给豆包等用）
$F provider --base-url <u> --api-key <k> --model <m>   # 自带模型
$F chat --prompt "试一句"   # 本地起一个会话（须先配 provider；本机未实测）
$F metrics snapshot         # 指标快照
```

## 附录 B：13 个安装目标

`claude-code` · `cursor` · `zcode` · `codex` · `gemini-cli` · `workbuddy` · `qwen` · `opencode` · `qoder` · `pi` · `openclaw` · `hermes` · `trae`

豆包不在其中，走第 5.3 节。

## 附录 C：什么时候才真的需要 Postgres

只有这三件事成立时才需要：

1. 多台机器共享同一份工作账本（Fleet）
2. 团队多人协作，需要服务端统一状态
3. 要跑 Tide 的持续调度与配额

单机自用、只装 pack、只接 MCP —— **完全不需要**。别提前装。

## 附录 D：本文档的实测记录

| 命令 | 结果 |
|---|---|
| `node -v` | v26.13.0 |
| `npm view … engines` | `{ node: '>=20' }` |
| `npm view … dist-tags` | `{ latest: '0.5.7' }`（`npm view … version` 早几分钟还读 0.5.6，索引有延迟） |
| `facet list --limit 6` | 50 total，正常输出 |
| `facet list --limit 100` | 50 total（2027-01-01） |
| `facet list --line "识律 · 法律智能"` | 3 条 |
| `facet search 训练` | 命中 2 条 |
| `facet search 法律` | 4 total，显示 3 条 |
| `facet doctor` | 全项输出正常，含 4 个 ✗ 提示 |
| `facet core status` | `ok:true`，PG 全 false 仍可用 |
| `facet core tools` | `ok:true`，`count: 26`（0.5.7 起；0.5.6 是 23） |
| 主理人窗口挂载 | `buildChatAbilityPlan({mode:auto,hasPack:false})` → coordinator，`facet-core` allowTools 7 个（status/packs_list/pack_show/market_list/market_search/pack_install/role_dispatch），platform-obligations 与 pack-mcp 不挂 |
| `npm pack @0.5.8` 内容核对 | `dist/facet.js` 含 `# Facet 主理人（coordinator mode）` 与 `facet_core_market_search` 相邻的 `facet_core_pack_install` |
| `facet core mcp` 握手 | `facet-core 0.5.7`，protocol `2024-11-05` |
| `facet install … --target codex` | 写出 4 个 SKILL.md，记账成功 |
| 三个纯技能包分别单装（内容创作 / 工程实践 / 学习与技能） | 3.5 秒/包，分别落 13 / 2 / 7 个 SKILL.md，各自入账本 |
| `facet update`（已最新） | `already latest v11; nothing to update.` |
| `facet uninstall` | 逐个打印撤掉的 skill 目录，22 → 15 |
| `facet pack deps <id>` / `permission check <id>` | **0.5.6 与 0.5.7 都失败**（`Unknown option` / `未知参数`，见第 7 节第 11 条） |
| `facet core call facet_core_market_list --args '{"limit":2}'` | `ok:true`，2 条候选（0.5.7 源码/本机构建） |
| `facet core call facet_core_market_search --args '{"q":"法律","limit":2}'` | `ok:true`，跨线命中 2 条 |
| `facet core call facet_core_pack_install`（`dryRun:true`） | 返回 `argvPreview` + `confirmationRequired:true`，不写 |
| 同上缺 `confirm` | `CONFIRMATION_REQUIRED`，状态未变 |
| 同上 `confirm:true` + `--project /tmp/demo` | 落 7 个 `SKILL.md` + `.mcp.json`，返回 `receipt.id` |
| 同 `idempotencyKey` 重放 | 返回缓存结果，不重复写 |
| `facet uninstall <id>` | 撤掉技能目录，账本回到「本地无安装记录」 |
| `facet packs` | 3 行已装，含 manifest |
| `npm ping` | PONG 598ms |
| `registry.npmmirror.com` | HTTP 200，0.22s |
| `raw.githubusercontent.com` | **000（握手失败）** |
| 豆包 UI 新建连接器 | **未实测**（需用户本人点） |
| WorkBuddy 接 MCP | **未实测**（本机无此应用） |
| Windows / WSL | **未实测** |
