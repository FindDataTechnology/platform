# Proposal

## Why

门 K（每条线的客户凭据轨）的**三层判据已经写成可复跑闸** `fd-infra-deploy/tools/check_line_token_tracks.py`：① 网关 JWKS 公钥与线侧 Secret 公钥逐字节同源；② 该线在 `LINE_EXCHANGE_LINES` 且网关有对应私钥；③ 用生产私钥铸一枚短票，在**生产 pod 内**走一次 MCP/REST 握手（匿名 401、本线票 200、别线 source 401、超 600s TTL 401）。脚本还**按形状发现人口**（env 里有 `FD_<PREFIX>_LINE_TOKEN_ISSUER` 就算一条线），不会漏掉新加的线。

但这只闸**没有生产调用方**——它的 live 模式从未被无人值守地跑过：

- 全仓 grep：`check_line_token_tracks` 只出现在 `fd-infra-deploy/tools/fd_hygiene_check.sh` 的 `GATE_SELFTESTS` 清单（`:1241`）与一段注释里；注释自己写着「`check_line_token_tracks` 这类**连调用方都没有**的闸更是只剩这一条」（`:1205`）。
- 卫生链对它的行使路径是 `--self-test`（`:445-446`，纯函数：PEM→x/y、JWKS 比对、判定表变异），**不碰集群**。真正回答「生产上三层还一致吗」的那条 live 路径（`discover_lines` → `gateway_state` → `fetch_jwks_for` → `probe_line`，`:455-484`）没有任何定时作业或 CI 调用。
- 产线现状：7 条已接线（`fd-erp-ledger-mcp` / `fd-info` / `fd-legal-search-mcp` / `fd-sentiment` / `fd-wire-api` / `fd-zhengxin-reference` / `fd-zhesi-reference`），全部是 2026-11-15~17 手工三层接线后「那一刻」跑闸确认的。之后没有读者。

**失败场景（真数据形态，不需要构造）**：轮换 `line-signing-keys` 的 `LINE_EXCHANGE_KEY_INFO`（网关侧新私钥），但漏改 `fd-info-line-token/public_key_pem`（线侧仍旧公钥）。此时：

- 网关 `/api/lines/info/jwks.json` 仍 200（发布的是新公钥），线侧 pod Ready，两仓单测全绿；
- 客户换票时网关签出的票，线侧验不过 → 该线客户轨全 401；
- 没有任何日频判据看这件事——唯一的读者是 `check_line_token_tracks`，而它不跑。**「门放行但会话建不起来」与「通过」在现有读数里同形。**

这正是 `closed-loop-must-have-probe-and-reader` 禁止的形态：判据齐全、负例自证也有，但**没有定时读者**，所以「已闭环」不成立。它不是「判据写错了」，是「判据没在跑」——与 round6 的 `schedule-concept-routability-gate` 同型，只是这次对象是门 K 的三层一致性。

## What Changes

- **给门 K 三层闸挂一个无人值守读者。** 读者 SHALL 在集群内（或等价无人值守环境）按日频运行 `check_line_token_tracks.py` 的 **live 模式**（不是 `--self-test`），并带 `--surface wire=rest:/api/v1/datasets`（否则 `wire` 被按 `/mcp` 探测、只会得到「判不出」）。入口二选一，取运维面最小者：
  1. **集群内 CronJob**：一个专用 ServiceAccount，仅授予本闸所需的最小权限——`fd-prod` 的 `secrets get`（只限 `line-signing-keys`、各线 `*-line-token`）、`pods get/list`、`pods/exec create`（仅限被探的线 pod）；token 只在内存与 pod 内临时文件流转、用完删除，MUST NOT 落日志。需要一个带 `pyjwt[crypto]` + `cryptography` 的解释器与 `kubectl`。
  2. **cheap1 宿主 timer**：复用 `edge`/ops 宿主已有的 kubeconfig 与 python 环境，systemd timer 日频跑同一命令；结果写日志并通过既有告警通道投递。若选此路，该 reader MUST 按 `chain-electrification` 的 host-timer 契约登记，并在同一 change 里补上它的 liveness 心跳（不得沿用当前 `reader-host-timer` 只登记不验活的形态）。
- **红必须产生运维可见信号，不只是日志。** 读者的非 0 退出（`1`=有一层不一致；`2`=判不出）SHALL 让作业以非零结束（或经既有 `notify` 通道投递），使 `check_cronjob_health` / 告警链能接住。`2` 与 `1` MUST 分开表达（前者是「没查成」，后者是「查出来不一致」），不得把 `2` 当绿。
- **登记进链注册表并只在读者真跑后标 `electrified`。** `fd-infra-deploy/tools/chain-probes.json` 增一条门 K 客户轨链（probe=`check_line_token_tracks.py`，reader=新读者），初始 `state` 依读者是否已跑过取 `probe_only`/`electrified`；`--self-test` 不算读者运行。若走 host-timer 路线，同批补 liveness（心跳对象 + 闸判新鲜度），否则该 reader 只会是又一个恒绿项。
- **保留并扩充自证：** 现有 `--self-test` 的判定表变异保留；新增一条「三层缺一层」的离线负例（例如构造 JWKS 与线侧公钥不一致、或线不在 `LINE_EXCHANGE_LINES`），断言闸判红且点名缺的是哪一层。live 模式的负例通过「临时移除一条线的名单/env 再恢复」在生产验证（可回滚，测试环境允许），或用一个已知未接线的测试线做只读探针——二选一写在 tasks 里。
- **权限面写清。** 若走 CronJob，RBAC 清单 SHALL 只含上述最小权限并注明「exec 仅用于把短票投进目标 pod 并发一次握手，不读文件、不改状态」；不得复用 `cluster-admin` 或过宽的 `pods/exec`。

非目标（划清边界）：不改 `fd-line-auth` 的验票逻辑；不新增线、不轮换密钥；不把 `wire` 的 REST 面改造成 MCP；不为省权限而删掉第 ③ 层（pod 内握手是本闸与「只比 JWKS」的分水岭）；不在本 change 里修 `host-timer` 的其他条目。

## Capabilities

### Modified Capabilities

无 spec 行为变更（`skip_specs: true`）：`chain-electrification`「链探针必须由定时读者执行」「已通电的链必须登记且可机检」与 `closed-loop-must-have-probe-and-reader` **早已要求**这道闸有定时读者、判红可见、登记可机检；本 change 只是把这条既有契约第一次落实到 `check_line_token_tracks.py` 的 live 模式，不改任何能力的行为契约。

## Impact

- 新增读者清单（CronJob + SA/Role/RoleBinding，或 cheap1 systemd unit + 告警接线）于 `fd-infra-deploy/all-services/prod/` 或 `fd-infra-deploy/host/`。
- `fd-infra-deploy/tools/chain-probes.json`：门 K 客户轨条目（含 reader；若 host-timer 需 heartbeat 字段）。
- `fd-infra-deploy/tools/check_line_token_tracks.py`：仅在需要时加离线负例臂/心跳输出；live 判据不改。
- `fd-infra-deploy/tools/fd_hygiene_check.sh`：读者登记后，`GATE_SELFTESTS` 仍保留（自证与 live 是两件事），不得用它替代读者。
- 文档：`fd-infra-deploy/README.md` / `docs/SOURCE_PROXY_HEALTH.md` 同类运维入口处注明「门 K 三层闸的日频读者与告警落点」。
- 不在本 change 内：`host-timer` 其他条目、验票逻辑、法务/密钥轮换流程。
