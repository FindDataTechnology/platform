# live-stage · 新主机接入三步（invite → join → onboard 卡）

> 目标：一台没被打通过的 Windows 机器，从「什么都没有」到「进 fleet 账本、常驻、被验证过」，
> 由控制端出票、目标机一条命令接住，再由一张 onboard 工作卡把 pack 体检/补齐。谁都不用 ssh 进去手搓。

## 第 1 步：控制端出接入串（`fleet invite`）

```bash
facet fleet invite --config <fleet.json> --node <新主机 node id> --space live-stage \
  --capabilities windows,live-stage-onboard [--expires-min 60] [--json]
# 输出 fleet-invite/1：ticket = facet-join/1.<base64url>（含 workUrl/node/space/capabilities/expiresAt）
```

字段与校验见 `docs/facet-fleet-cli.md`（fleet invite/join 一节）。接入串当前是无状态的（只看有效期）。

## 第 2 步：目标机 `facet fleet join`

```powershell
facet fleet join --ticket "facet-join/1.…" --config C:\facet\fleet.json --json
```

- 写出 `facet-fleet/1` 配置（node 段带 workUrl/node/space/capabilities）；
- Windows 上同时写 `<configDir>\fleet-node.cmd`（`cmd :loop` 守着 `fleet node up`）并注册/启动登录时触发的计划任务 `FacetWorkNode`；
- join 完 `fleet status`/`fleet work nodes` 里应看到该节点心跳。

## 第 3 步：onboard 卡（`live-stage-onboard`，一次性 harness 卡）

`work-cards/live-stage-onboard.card.json`：`requires.kinds=["harness"]` + `capabilities=["live-stage-onboard"]` + `node=<目标节点>`，
`acceptance`: `command-succeeds` + `output-contains: ONBOARD_OK`，无 `cadence`（一次性）。

- **谁执行**：节点自己注册的 harness executor——`fleet node up` 在有 `FACET_WORK_ACP_SPEC`（机器级环境变量或 fleet.json 的 `acpSpec`）
  时会注册 `doubao-acp` harness（心跳里 `harness: doubao-acp`）；卡片据此在**目标机本地**用 ACP 会话跑卡片里的 prompt。
- **为什么要在 fleet.json 的 capabilities 里带 `live-stage-onboard`**：引擎按 `kinds` + `capabilities` 匹配 executor（`packages/facet-kernel/src/work.js` `createExecutorRegistry.match`），
  不带这个能力 executors 匹配不上，卡会被 `settleNotExecuted(no_executor)` 直接判死。
- **声明**（控制端一条命令）：

```bash
facet work declare --card live-stage/work-cards/live-stage-onboard.card.json \
  --store "$FACET_WORK_PG_URL" --space live-stage --json
```

- **卡片 prompt 的边界**：只做只读体检 + `schtasks /Run` 拉起未运行的 `fd-live-*` 任务，不改文件、不改任务定义、不装软件；
  全过输出 `ONBOARD_OK <汇总>`，否则 `ONBOARD_BLOCKED <缺什么>`（不能出现 ONBOARD_OK）。
- 目标节点换一台就改卡里的 `requires.node`（或复制一份卡改 id）。

## 已知缺口：真正的「裸机首装」还不闭合

仓库里的 `live-stage/` 是**分层进仓副本**（`server/` `pages/` `ability/` `content/` `scripts/` `ops/`），
而机器上跑的 `D:\live-stage` 仍是**旧扁平布局**（`server.mjs` `board.mjs` `doctor.mjs` `run-board.bat` 都在根下），并且：

- `doctor.mjs`、`board.mjs`、`run-board.bat` **只在 win-admin 的 D:\live-stage 里，没有进仓**；
- 没有 install 脚本把「仓里的分层副本」铺成「机器上的 D:\live-stage + 四个 fd-live-* 计划任务」。

所以现在的 onboard 卡是**已装机的接入自检**；做到「全新机器一张卡从零装好」，还需要先把上面三件补进仓/补一个 install 脚本，
再把 prompt 换成「缺就装」。补齐之前不要对裸机声明这张卡（会得到 ONBOARD_BLOCKED）。
