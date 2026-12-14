# 档位真机对照测量（1.2）

状态：**未达门（BLOCKED_ENV/上游不可用 + RSS 降幅未达 60MB 判据）**。1.2 不勾；按 tasks 1.2 判据回 proposal 重定范围——撤回组合缩减轴（composition / toolFace / mcpStartup），只保留子代理（subagents）轴与计量。本文所有读数均来自真机 pod，未用单测绿冒充真机。

## 真机环境（2026-12-08，ns `fd-prod`，context `cheap`）

- 投片 runner-c：pod `agent-runner-c-5f5b478c77-rmzvc`（100.64.0.14），镜像 `ccr.ccs.tencentyun.com/law-bench/platform:sha-2962897`（源 main `3ea3e6f6e`，**不含** `57cf174de`），模型 `deepseek-v4.1-flash`，`AGENT_RUNNER_HOME=/data`，端口几何 base `8891` / span `32`，fleet `runner-c`。
- runner-serving `agent-runner-serving-b6bcb8ddc-vrjh7`（100.64.0.9）实测 **34 个 agent / span 32，已满容**，新 deploy 绑不上端口，本轮未向其投递。
- 探针：`scripts/probe-runtime-profile-live.mjs`（可复跑；pod 内 `cd /app && node scripts/probe-runtime-profile-live.mjs [--resume]`）。部署两个合成 agent：同一人格、同一模型、无 skills、无声明 MCP；`std` 不声明档位（standard 基线），`min` 声明 `serving.runtimeProfile: "service-minimal"`。
  - std：`/packs/rp-std-20261208055037/std`，key `packs-rp-std-20261208055037-std`，registry `metadata.runtime_profile` 缺省（standard）。
  - min：`/packs/rp-min-20261208055037/min`，key `packs-rp-min-20261208055037-min`，`metadata.runtime_profile=service-minimal`（source=agent）。
- 复跑命令（runner-c pod 内，带有效上游凭据时）：
  ```bash
  cd /app && node scripts/probe-runtime-profile-live.mjs          # 部署两档 → waitPickup → 2 轮/档 → 采样 → finally disable
  cd /app && node scripts/probe-runtime-profile-live.mjs --resume # 复用已认领条目（先 re-enable）
  ```

## 物化产物证据（落盘 patch，本片镜像实测）

| 产物 | standard（std） | service-minimal（min） |
| --- | --- | --- |
| `runtime-profile.patch.yml` | 不存在（standard 不写档位 patch） | 存在，25 行 disable（bash/pwsh/jobs/fs/fs-search/web/web-*/workflow/goal/team/todo/working-directory/子代理工具行 + `subagent` 行 `maxActiveSubagents: 0`） |
| `tool-face.patch.yml` | 不存在 | 存在，15 行（bash/pwsh/jobs/fs/fs-search/web/web-*/workflow/tool-ralph/子代理工具行） |
| `mcp.patch.yml` | 2 行：`mcp-fleet`、`mcp-fleet-architect` | 1 行：`mcp-fleet`（core 启动集） |

路径：`<home>/profiles/platform/`；home 根 `AGENT_RUNNER_HOME=/data`。

## 回合与 RSS 读数

PID1（runner 主管进程，**不是**档位信号，单列）：空闲基线 `109.9–120.9MB`（/proc/1/status `VmRSS`）。dsh 子进程身份锚点：cmdline `--patch <home>/profiles/platform/*.patch.yml` 带 per-agent home 路径（`DSH_HOME` 是共享 `/opt/dsh-home`，不用来认人）；RSS 直读 `/proc/<pid>/status` `VmRSS`，容器无 `ps`。

真机跑了三轮（探针 `REPORT_JSON=` 单行输出；下列 MB 为 dsh 运行时子进程峰值/稳态）：

| 轮次（UTC） | 档 | 回合结果 | 子进程峰值 RSS | 子进程稳态 RSS | 回合延迟 |
| --- | --- | --- | --- | --- | --- |
| 05:56:23→05:57:29 | std | 2 轮真实回包（16 字 / 16 字） | 直连 /proc 快照 239.4MB（pid 657） | 239.4MB | 25.6s / 10.2s |
| 同上 | min | 2 轮真实回包（20 字 / 13 字） | 直连 /proc 快照 216.3MB（pid 669） | 216.3MB | 25.0s / 2.1s |
| 06:05:59→06:08:25 | std | 回合上游错误（-32003 502/503/429，replyChars=0） | 238.7 / 306.6 | 238.4 / 240.8 | 22.2s / 50.2s |
| 同上 | min | 同上上游错误 | 216.3 / 285.4 | 216.0 / 218.6 | 17.9s / 0.7s(429) |
| 06:11:58→06:20:09 | std | 回合失败（-32001 turn budget 3m；-32003 502） | 238.7 / 310.7 | 238.7 / 310.7 | 197.4s / 22.3s |
| 同上 | min | 回合失败（-32001 budget 3m；-32003 503） | 216.3 / 284.3 | 216.3 / 281.9 | 197.0s / 17.6s |

- 可对账的降幅（直连 /proc 稳态快照）：`std 239.4 − min 216.3 = 23.1MB`；06:20 轮探针峰值差 `26.4MB`、稳态差 `28.8MB`。**所有观测样本降幅均 < 60MB 判据线**。
- 口径提醒：06:05 / 06:11 两轮回合未拿到真实回包（上游 502/503/429/预算超时），其 RSS 属错误路径/暖启动样本，不能当作完成回合后的稳态水位；唯一一轮真实回包后的直连快照降幅 23.1MB。

## 就绪分段与 MCP roster 边界

- **就绪分段**：runner（A2A serving）路径不经过 cell bridge，不产生 `[wake] total=… profile=… spawn+handshake=… mcp_declared=…` 行；该分段只在 platform pod `server.js:1979` 由 cell 会话发出。已在 platform pod `platform-5b447667cc-x5wbz`（`kubectl logs -c platform --since=40m`）按 key/时间戳检索 `rp-std` / `rp-min`，**无任何关联 wake 行**；探针不自造计时器，仅记回合往返延迟作旁证。现有 cell 基线 wake（`cell 1da519d4…`）`tiered=0 deferred=0 mcp_declared=40 mcp_unreachable=1`，与 standard 基线一致，档位默认值未被误改。
- **MCP roster**：探针 manifest 未声明 MCP server，live 侧观察不到 core/all 的 roster 差值；启动集对照只以离线 patch 指纹为准（std 2 行 / min 1 行，见上表），**不宣称 live MCP 数差**。
- 就绪耗时：三轮回程延迟被上游错误/排队主导（2.1s–197s），无档位归因的改善信号。

## 判据裁决（1.2）

- RSS 降幅：实测 23.1–28.8MB，**< 60MB**；就绪耗时：runner 路径无 wake 分段可核，回合延迟无改善证据。
- 按 tasks 1.2 判据：**未达门，不勾 1.2**。回 proposal/design 重定范围：撤回 composition / toolFace / mcpStartup 组合缩减轴，保留子代理（subagents）轴与子会话计量。
- 复测解除条件：上游 LLM 凭据/配额恢复后，在空闲 runner 上以 `scripts/probe-runtime-profile-live.mjs` 各跑 ≥2 轮真实回包回合，复核稳态 dsh 子进程 RSS 降幅是否 ≥60MB、就绪分段（cell 路径）是否改善；若仍不达标，按上条收敛范围。
- 收尾：探针条目已在 `finally` 里 toggle `enabled=false`（registry 直查确认 std/min 均 `enabled=false`），runner-c health `agents=0, children=0`；`/data/packs-rp-*` 为本机探针 home 残留，未删除。
