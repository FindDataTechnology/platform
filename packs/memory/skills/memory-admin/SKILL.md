---
name: memory-admin
description: 永忆（YongYi 记忆服务）的管理操作：给特定智能体开专属记忆区、按 pack 共享、临时开放（带过期）、人/agent 两种管理入口。当用户说「给某岗位开记忆」「临时开放记忆」「记忆分区」「永忆怎么管」时使用。
allowed-tools: Bash(yongyi:*), Bash(curl:*)
license: MIT
---

# 永忆管理（memory-admin）
> **第 0 步：入口自检**：先跑 `command -v yongyi` 与 `yongyi --version` 确认 CLI 在；再 `curl -s -m 5 http://127.0.0.1:49375/healthz` 确认服务在。两者任一失败按「状态分支」降级（Portal / REST 可替代）。

## 入口分型：两条进入路径

- **模糊进入**（用户没点名，说「记忆/知识怎么管」「开个记忆」这类）：先从缺口判断层——问自己「用户要的是哪一层」（专属/pack/全库；检索/发布/审核），再走对应命令；判不准就读现状（`memory_overview` / `knowledge search`）再决定。
- **明确点名**（用户说了「给 X 岗位开只读记忆」「把 Y 页发布」「建临时 feed」这类具体动作）：直接走对应章节的命令，不再自行选层。

永忆是三层记忆：**专属区**（agent 私有）→ **pack 共享区**（团队）→ **全库**。
管理就是「在哪一层、给谁、开多久」。

## 一、三层模型与对应操作

| 层 | 命名空间 | 谁能读 | 怎么开 |
|---|---|---|---|
| 专属（member） | `d/<pack>/<agent>` | 只有该 agent 的令牌 | `yongyi token mint --kind agent --namespace d/<pack>/<agent> --label "<岗位名>"` |
| pack 共享 | `d/<pack>` | 持 pack grant 的成员 | 在 token 的 grants 里加 `{kind:"pack", mode:"r"\|"rw"}`（读/读写） |
| 全库 | person root `u/<user>` | 该用户所有 harness | `yongyi connect <harness> --as <email>`（常规接入，非管理操作） |

**铁律：兄弟成员的专属区互不可见**——member token 不能经 pack 授权读兄弟私有区（服务端强制，不是约定）。

## 二、临时开放（唯一正确形态）

给外部协作者一个只读、带过期的入口——**绝不交 person token**：

```bash
# 1. 建 feed：切片 + 过期时间 + 只读
yongyi feed create --source u/<your-email> --label "临时协作-<why>" \
  --slice '{"projects":["d/<pack>"]}' --mode ro \
  --expires-at "2026-12-20T00:00:00Z" --user <your-email>

# 2. 把返回的 feed key 给对方，挂 MCP：
#    Authorization: Bearer <feed-key>（只读工具面：query/recent/read_page/overview/handoff_list）

# 3. 到期自动失效；提前收回：
yongyi feed revoke --id <feed-id> --user <your-email>
```

**负例（禁止）**：直接给 person token；`--expires-at` 不设（永久入口）；把 feed 用在写操作上（read tools only）。

## 三、岗位 ↔ 记忆范围的数据文件

潮汐岗位的分区映射在 `fleet-packs/tide/tide-coding-roles/memory-scopes.json`：
`role → {project, sharedGrants, knowledgePaths}`。改岗位范围改这个文件（单一真源），
lane 启动时按它解析令牌与检索白名单。

## 四、人在哪管（可视化面板）

- **永忆 Portal**：`http://127.0.0.1:49375/portal`（本机常驻）/ `https://memory.finddatatech.cloud`
  - 「记忆入口」tab = feed 管理（建/列/吊销/轮换）
  - 浏览/筛选按 scope/layer/tier/tag/时间窗
- **壹座**的 `/memory` 页是另一个宿主读面（provenance 标注来源 harness）

## 五、agent 怎么管（MCP 工具面）

挂载后可用：`memory_query`（全文检索）/ `memory_recent` / `memory_read_page`（分页读全文）/
`memory_overview`（分区总览）/ `memory_handoff_list`（交接件）/ `memory_write_page`（写入，
带 type=note|reference）/ `memory_handoff_begin`（会话收尾交接）。

## 六、纪律

- **先查再开**：`yongyi feed list --user <email>` / `memory_overview` 看现状，再建新的。
- 写前查重（`memory_query`），更新既有结论时写「更正」note 并 `supersedes` 旧页。
- 分区不是权限的全部：**共享区写入仍受 pack grant mode 约束**，r 只读、rw 可写。

## 输出
每次管理操作的收尾报告：
- 做了什么（建了哪个 feed / 改了哪个分区 / 发了哪页）与它的标识（feed-id / namespace / page-id）。
- 验证结果（healthz 200 / search 命中数 / publish 后读面状态）。
- 判不出或失败时报告缺什么、下一步是什么，不把「命令跑过」当「已生效」。

## 输入
需要三件事：**谁**（agent/pack/用户邮箱）+ **哪一层**（专属 namespace / pack 共享 / 全库）+ **多久**（永久 or `--expires-at`）。缺省推断：层缺省按「最小可见面」（专属 > pack > 全库），时长缺省**不视作永久**——未提供必需显式确认。歧义时：多个候选（同名 feed / 同名岗位）必须列出让用户选，询问用户，不猜。

## 状态分支
- **If 服务不通**（healthz 非 200 / CLI 不在）：不硬磕——报告哪个面不通、建议的恢复动作（`launchctl kickstart gui/$(id -u)/com.finddata.yongyi-server` 对永忆；`knowledge serve` 对知库），并给只读替代（Portal / REST）。
- **If 令牌/鉴权失败**（401/403）：说明该操作需要什么身份（person token / deployer key / admin），不猜不借别人的。
- **If 目标不存在**（feed/page/pack 未找到）：先列现状（feed list / search）再让用户点名，不创建重复物。
