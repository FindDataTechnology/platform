# Green baseline 证据（tasks 4.2）

本文件是 `bench-contract-parity` 的「闸能跑绿」留档。design 的整个 Why 就在这条：
**恒红的闸等于没有闸** —— `check_domain_render_parity.mjs` 曾因坐标停在旧 checkout
而 exit 1 一整天没人发现。所以「能跑绿」本身是一条验收判据，不是附带说明。

台账以下面三条命令为准，任何人可原地复跑。日期 2026-12-11，树 `0b79fed55` + 本变更。

## 1. 闸本体（green baseline）

```bash
node scripts/bench-contract-parity.mjs --self-evidence
echo $?   # → 0
```

```
bench-contract-parity · root=/Users/chengsishi/finddata/paas-tide-bench-wt
  client   lib/bench-proposal-client.js  face=proposal  paths=2  bodies=2
  client   lib/bench-ops-client.js  face=machine  paths=8  bodies=3
  producer law-bench/src/web/routes/distribution.py  face=machine  routes=23
  producer law-bench/src/web/routes/console.py  face=session  routes=4
  parsed: client paths 10 (proposal 2 / machine 8) · client bodies 5 · producer routes 27
  auth: machine=[x-consumer-token] · session=[authorization, x-api-key]
  checked: 10 paths · 5 bodies · 35 fields  · known baseline 2 (registered 2)
OK: 路径全部存在 · 请求体字段 ⊆ 生产方可接受集 · 认证面一致
```

读法（design「坐标自证」）：两侧都被真读到 —— 客户端 10 条路径、5 个请求体，
生产方 27 条路由，认证面两侧各解析出一枚/两枚头。任一侧为 0 会走 `SELF-CHECK FAILED`
而不是 `OK`。

坐标：`law-bench/` 由 `PRODUCER_ROOTS = ["", ".."]` 解析到
`/Users/chengsishi/finddata/law-bench`（维护根的兄弟目录）。本机 `paas/` 旧 checkout
不被读取（`scripts/bench-contract-parity.test.mjs`「不读旧 checkout」一条钉住）。

## 1b. 生产方不在本机时（CI 的形状）

GitHub runner 上没有卫星仓 `law-bench`，这个 step 会打 SKIP。SKIP 之前仍判
**客户端那半**（6 条必需路径 + 解析下界），所以「SKIP」不是「这个 step 什么也不读」：

```
SKIP: producer source not found at /…/law-bench/src/web/routes/distribution.py
      also missing: /…/law-bench/src/web/routes/console.py
      tried: <root>/law-bench/src/web/routes/distribution.py · <维护根>/law-bench/src/web/routes/distribution.py
```

把 ops client 掏空重跑同一路径 → `SELF-CHECK FAILED: 客户端解析健全性断言不过`，exit 1。

## 2. 闸自己的双书测试

```bash
node --test scripts/bench-contract-parity.test.mjs
```

```
ℹ tests 24
ℹ pass 24
ℹ fail 0
```

含：配套→绿（真源码副本 `--root`）、改字段名→红且指名 `note`、删路径→红且指名
`/claim`、改认证头→红且指名两枚头、生产者缺失→显式 `SKIP`、生产者缺失+客户端塌陷→
仍 `SELF-CHECK FAILED`、`paas/` 幻影不影响结果、0 路由→`SELF-CHECK FAILED`、
配置解析四组合。

## 3. facet 主视图投影

```bash
node --test facet/web/src/lib/bench-resources.test.mjs
```

```
ℹ tests 9
ℹ pass 9
ℹ fail 0
```

## 4. 既有 bench 两客户端套件（resolver 合并的零回归证据）

```bash
node --import /tmp/bench-sdk-stub/register.mjs \
  --test scripts/test-bench-proposal-client.mjs scripts/test-bench-ops-client.mjs
```

```
ℹ tests 73
ℹ pass 73
ℹ fail 0
```

为什么带 `--import`：本机没有 `node_modules`（8 GB 机器，本变更不 build），
`server/bench-*-mcp.js` 顶层的 `@modelcontextprotocol/sdk` 无法解析。`--import` 的
loader 把一个 **link-only** 桩（`Server` / `StdioServerTransport` / 两个 schema 常量，
无行为）映射到该裸名，只为让模块能 link；两套件里所有断言都走注入的 `transport`
缝，不碰网络也不碰 MCP 协议。CI 有 `npm ci`，那里不需要这个桩。

## 5. OpenSpec

```bash
openspec validate bench-contract-parity --strict
# → Change 'bench-contract-parity' is valid   (exit 0)
```

## 已知差异基线（`KNOWN_DIVERGENCES`，每条带 reason）

| path | field | 为什么不算漂移 |
|---|---|---|
| `/api/v1/distribution/{}/proposals` | `submitted_by` | 机器面从令牌派生身份（`submitted_by=source`），请求体里那个只作面板显示 |
| `/api/v1/distribution/{}/runs` | `verdict` | `/runs` 是跑批台账、从不读 verdict；判定经 `/verdicts` 单独落库（客户端注释即此约定） |

两条都是**现状的债**，不是新漂移。新增一条 = 一次评审事件。
