---
name: bench-admin
description: 知验台（bench）作为 facet 官方 pack 的装卸与本地资产管理——读 GET /bench/status 判存储绑定状态、读 GET /bench/assets 列本体/尺子/金集/评测套件四类资产（各带 version+digest，断网可读）。当用户说「装/卸知验台」「知验台资产清单」「知验台连哪个存储」「bench 怎么长期管」时使用。
license: MIT
---

# 知验台管理（bench-admin）

> **第 0 步：入口自检**：先 `command -v node` 与 `command -v curl` 确认两个工具在；再跑 `node facet/cli/facet.js plugin list --json`（只读，答「装没装、启没启用」）；最后探 `curl -s -o /dev/null -w '%{http_code}' "${FACET_BASE_URL}/bench/status"`（答「面挂没挂」）。两者分工不同：注册表里有 `bench` 不等于面在，面 200 也不等于已启用——用两处交叉判。

## 入口分型：两条进入路径

- **模糊进入**（用户没点名，说「知验台怎么管」「知验台装了没」「现在连的是哪个库」）：先读现状再决定——`plugin list --json` 判装卸与启停、`/bench/status` 判 `state` 与 `store`、`/bench/assets` 判四类资产的 `version`+`digest`；三处都读完才答，判不准就问。
- **明确点名**（用户说「把知验台装上」「卸掉它」「给我资产清单」「它连平台库还是客户库」）：直接走对应章节的那条命令，不再自行选层。

知验台（bench）是本体（ontology）+ 尺子（ruler）+ 金集（gold）+ 评测套件（eval-suite）四类资产的供给方。本 pack 只做两件事：**声明**（manifest 的 `bench` 块：`mode: use`、四类 `assets`、`source` 钉 version+digest、`store.home`）与**本地能力面**（`/bench/status`、`/bench/assets`）。评测引擎、知验台后端与 `bench-ops` MCP 不在本 pack 里，照旧由平台侧提供；本地装的是**这一面 + 这一份台账**。

## 一、装 / 卸 / 启停（插件宿主 CLI）

```bash
node facet/cli/facet.js plugin add ./packs/bench   # 装：packs/bench 的 facetPlugin 段落成面
node facet/cli/facet.js plugin list --json          # 查：一行一个插件，带 routes / surfaces / 声明哈希 / state
node facet/cli/facet.js plugin disable bench        # 停用：声明还在，面不挂
node facet/cli/facet.js plugin enable bench         # 启用
node facet/cli/facet.js plugin remove bench         # 卸：摘面，台账不动
node facet/cli/facet.js plugin events --json        # 审计：add / enable / disable / remove 各一行
```

子命令只有 `list` / `add` / `remove` / `enable` / `disable` / `events` 六个（真源 `facet/cli/facet.js` 的 `PLUGIN_SUBCOMMANDS`）。没有 `install`、没有 `update`、没有 `bench reload` 这类二级命令——**没有的子命令不编**，缺能力就报缺口。

装 → 面出现；卸 → `/bench/*` 答 404（不是掉进 SPA 外壳拿一个软 200）；台账保留；重装同版本读回同一 `version`+`digest`。内容落在 `plugins/bench/<声明哈希前12位>/` 的不可变目录，台账落在 `state/`：重装时 GC 内容树，不会连台账一起带走。

## 二、读存储绑定：GET /bench/status

```bash
curl -s "${FACET_BASE_URL}/bench/status" | jq '{plugin, surface, state, store, assets}'
```

`state` 取自 `lib/pack-bench.js` 的 `BENCH_REPORT_STATES` 闭集：`bound` / `missing` / `awaiting-store-binding` / `unreachable` / `conformance-failed` / `forked` / `published` / `enrolled` / `already-enrolled`。按闭集读，不按印象读；闭集外的值一律当异常报，不硬翻译成 `bound`。

- `store.home: platform` 且平台存储可用 → `bound`。
- `store.home: customer` 而部署侧没有客户存储绑定 → `awaiting-store-binding`，**且不回落平台存储**（平台侧不新增一行资产）。这是声明边界，不是故障。
- `store.home` 写地址（`postgres://…`、裸路径、`sqlite` 文件）在校验期就被按「地址不是声明」拒掉（`bench_store_home_addressed`）：地址由部署侧从身份解析，一份可分发产物能命名数据库就能写进别人的库。

## 三、读资产清单：GET /bench/assets

```bash
curl -s "${FACET_BASE_URL}/bench/assets" | jq '.assets[] | {class, version, digest}'
```

四类各带 `version` 与 `digest`，从插件 `stateDir` 台账读——**断网可读**：读面不发起任何网络请求，联网与断网逐字段一致。清单是本地台账的投影，不是现场去远端拉的结果；远端出了新版本，本地台账不会自己变，别把远端版本号当成这里的 `version`。

## 四、版本钉：source 与 digest

`bench.source` 四项齐备才算声明：`tier`（`official`/`pack`/`customer`）、`name`、整数 `version`（写「最新版」直接被拒——同一份 manifest 解析出不同资产，就不是同一个包）、`digest`（64 位十六进制，可带 `sha256:` 前缀）。

**改 `assets` 或改 `name`/`version` 必须同改 `digest`**：本 pack 的 digest 按 `bench:<name>@<version>:<assets 按声明顺序逗号连接>` 的 sha256 钉，`node --test test/bench-pack-manifest.test.mjs` 会重算一遍——改了资产集没重钉就红。这是**声明自洽**的钉，不是远端资产字节的哈希；等知验台后端接上，真拉取时以远端回归的 digest 为准。

## 输出

一次管理动作的收尾报告，四项都要给：

- **做了什么**：装 / 卸 / 启停 / 只读查询，和标识（插件 id `bench`、声明哈希前 12 位）。
- **`plugin list` 里 `bench` 那一行**：`state` 是 `enabled` / `disabled` / 不在。
- **`/bench/status` 的 `state`** + `store.home`；**`/bench/assets` 的四类**各 `version` + `digest`。
- **复跑指令 + 期望变化**（装后 200、卸后 404、重装同 version+digest）；重跑一次确认状态真变了再收尾，不把「命令跑过」当「已生效」。

## 输入

三件事：**对象**（哪一类资产：`ontology` / `ruler` / `gold` / `eval-suite`，或整个 pack）+ **动作**（装 / 卸 / 启停 / 只读查）+ **范围**（只这台 facet，还是某客户部署）。

缺省推断：动作缺省取只读（先 `plugin list --json` + `curl "${FACET_BASE_URL}/bench/status"`，只读不写）；对象缺省取四类全列。歧义时：比如「把尺子更新一下」——本地没有更新子命令，`asset` 也没有远端拉取入口，那就说清本地只有 version+digest 的钉，问用户是不是要走平台侧动作，不猜、不自己造一条装法。

## 状态分支

- **If `plugin list` 里没有 `bench`：** 没装。`node facet/cli/facet.js plugin add ./packs/bench`，装完复跑 `plugin list --json` 确认出现。
- **If `/bench/*` 答 404 但 `plugin list` 里有 `bench`：** 装了但面没挂。看 `state`：`disabled` 就 `node facet/cli/facet.js plugin enable bench`；`enabled` 仍 404 则报声明哈希与注册表不一致，让宿主重同步，不自删注册表。
- **If `state: awaiting-store-binding`：** 部署侧没有客户存储绑定。报给部署者去绑，**不回落平台存储**，也不改 `store.home` 蒙混过去。
- **If `FACET_BASE_URL` 未设 / curl 连不上：** 只报「地址未声明 / 服务不通」，用 `plugin list --json` 给只读替代；不自造端口、不猜域名。
- **If `/bench/assets` 四类缺项：** 台账没写全。报缺哪一类、缺的是 `version` 还是 `digest`，让部署侧重灌；不补假数据。

## 纪律

- 只走 `facet plugin` 六个子命令；不手改插件宿主的注册表（`plugins/` 下的运行期文件，不在仓内），不手删 `plugins/<id>/<hash>/`。
- 台账只落插件 `stateDir`；不在核心源码树写一个字节，不新建第二套 pack 台账。
- `awaiting-store-binding` 不报成 `bound`；`unavailable` 不报成「一切正常」。
- 读面不联网：`/bench/assets` 的答案只能来自本地台账。

## 禁止

- 不 fork 这一面去手搓第二套 `status`/`assets`；核心不 import 任何插件，插件也不为核心长出一条功能分支。
- 不编不存在的子命令与端点（`install` / `update` / `reload` 都没有）。
- 不把本地版本钉说成「远端已同步的最新版」。
