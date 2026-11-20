## Why

`add-pack-memory-declaration` 让 pack 能声明四轴记忆块，并把「已声明但无人执行」列为要消灭的缺陷
（`lib/pack-memory.js:319` 的 `EXECUTED_MEMORY_SUBKEYS`、`fd_agent_graph/memory_decl.py:92` 的
`EXECUTED_SUBKEYS` 都写着「`store`/`read`/`write` 由注入梯子与宿主对账消费」）。2026-11-13 逐条实测，
这句断言对**三个轴都不成立**——它们能校验、能继承、能解析，但没有任何运行期消费方：

| 子键 | 台账声称 | 实测 | 证据 |
|---|---|---|---|
| `process.distill` | 已执行 | **成立** | fd-memory 调度器读 `d-<pack>` 根策略行；线上 `distill: off` 实测不调 `/distill` |
| `process.promote_after` / `cold_after_days` | 未执行 | 成立 | 无逐页证据计数、无淘汰面（读面已如实标 `executed:false`） |
| `store.home` | 已执行 | **不成立** | `yongyi-client` 的 `memoryNamespaceFor(entry)` 无条件返回 `` `d/${packId}/${agentId}` ``，从不读 `home`；`pack-store.js` 对 `memory` 零引用，装包也不传播 |
| `read.scope` / `read.budget` | 已执行 | **不成立** | 唯一注入消费方 `server/fleet-context.js:578` 读的是 `knowledgeProfile(fleet.id, me.id)`，其来源是 cell 默认 + `fleets.knowledge_profile`（蓝图/UI 设），**从不读 `manifest.memory.read`**；全工作区（paas / fd-memory / fd-agent-graph / runner）无第五处消费方 |
| `write.authority` | 已执行 | **不成立（作为闸）** | 只有发布/安装校验与 `memory_scope` 简写冲突检查；采集路径无授权判定。按规格第 76 行它本来就只由「正文纪律 + 清单校验」承载，因此它是**设计如此**，不是缺陷——但把它算作 `executed` 会让读面声称它已生效 |

后果有两层，第二层才是本条要修的：

1. **声明不生效**：pack 写 `store.home: fleet` 或 `read.scope: off`，落地后行为与没写完全一致。
2. **读面会说谎**：`memoryRows()` 会给这三轴输出 `executed: true`。规格 116–118 行要求读面对**每一轴**
   给出四列，而当前唯一挂着的读面（`GET /api/memory/policy`）只透传 fd-memory 的 process 三行；
   `memoryRows()` / `unexecutedMemory()` / `EXECUTED_MEMORY_SUBKEYS` 在生产侧**零消费方**，只有 CI
   闸门在吃——`add-pack-memory-declaration` 的 tasks.md 3.3 自己写着「未覆盖：HTTP/UI 承载」。

影响面为零（线上 695 个 pack 版本无一携带 `memory` 键），所以这是修在第一个真实声明出现之前。

## What Changes

- **`executed` 只反映能指出消费方的子键**：`EXECUTED_MEMORY_SUBKEYS` 收敛为 `process.distill`；
  `fd-agent-graph` 的 `EXECUTED_SUBKEYS` 同口径收敛（两份实现必须一致，parity 闸只对拍 process 轴，
  所以这次要人肉同步）。`write.authority` 单独注明：它的"执行"是正文纪律与清单校验，不是运行期闸。
- **挂上四轴四列读面**：新增 `GET /api/memory/declaration?packId=<id>`，用 `memoryRows()` 对
  `manifest.memory`（含 `knowledge.memory` → `read` 轴的等价写法）算七行四列 + `not_executed` 清单。
  只收 `packId`，根键由 `packMemoryRootKey()` 推出（与 `/api/memory/policy` 同一条边界）；要求已登录。
  这条路由回答「pack 声明了什么、谁给的、有没有人执行」，与 `/api/memory/policy` 回答的
  「记忆服务里实际存着什么」分开呈现，避免把两者混成一份。
- **文档改正**：`docs/creating-packs.md` §3.2 把「只有两个 process 子键未执行」改成实测表，
  并明说 `store`/`read`/`write` 当前**只被记录**。
- **不在本条处理**（需另开 change，涉及外部包）：`store.home` 真正生效需要在成员物化时按 `home`
  选命名空间，落点是 `@finddatatechnology/yongyi-client` 的 `memoryNamespaceFor` 与 fd-memory 的
  令牌铸法；`read` 轴真正生效需要把 pack 声明接进 `fleet-context` 注入梯子，而那会与
  member-knowledge-profile 形成第二个来源，需要先定继承顺序。两条都写进 tasks 的「后续」。
- **BREAKING**：无。没有 pack 声明 `memory`，读面新增的是独立端点，既有三个端点的响应逐字节不变。

## Capabilities

### Modified Capabilities

- `pack-memory-declaration`: 「四列读面」补上 `executed` 的判据（必须能指出消费方）与 pack 预览端点的
  存在性；新增两条场景钉住「声明了但没人执行」必须如实标出，而不是标成已生效。
