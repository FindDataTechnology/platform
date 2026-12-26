# tide-coding-fleet Specification

## Purpose
TBD - created by archiving change tide-v2-task-lease-acp-workers. Update Purpose after archive.

## Requirements

### Requirement: 角色技能随包物化，不得只靠 persona 口令

每个运行时角色 MUST 在 pack 的 `skills` 中声明其职责所需的技能，并用 `resources.skills` 收窄到本岗。涉及 OpenSpec 的角色（conductor、proposer、worker、reviewer、verifier、steward）MUST 带 `tide-openspec-workflow` 技能；技能正文 MUST 随包发布，并在 session 启动前物化到工作台的 `.claude/skills/<name>/SKILL.md`。物化失败或所需技能缺失时，角色 MUST fail-loud 拒绝开波或领取，MUST NOT 仅凭 persona 中的命令名猜用 `openspec`。

#### Scenario: 无技能不得开波

- **WHEN** pack 的 `skills` 为空或某角色所需的 `tide-openspec-workflow` 未声明
- **THEN** 开波/领取 MUST 被拒绝，错误点名缺失技能，不进入执行

#### Scenario: 技能随包落到工作台

- **WHEN** 角色 session 启动
- **THEN** 工作台 `.claude/skills/tide-openspec-workflow/SKILL.md` 存在，frontmatter 含 name 与 description，正文可被角色读取

#### Scenario: 带资源的技能不能被截断

- **WHEN** 技能声明 `files`（`scripts/`、`references/`、`assets/`）
- **THEN** ACP 工作台 MUST 写全树，不只 `SKILL.md`；缺任一文件或路径越界时判红，MUST NOT 让角色拿到「有说明书没脚本」的技能

#### Scenario: 负例——persona 提到命令不等于有技能

- **WHEN** manifest 的 `skills` 为空但 persona 里写了 `openspec validate --strict`
- **THEN** 判定为「有口令无知识」，发布门 MUST 判红并要求补技能正文

### Requirement: 逐岗工具面按证据职责最小授权

每个角色 MUST 声明自己的 MCP 工具面与内置工具面，按「本岗要产出什么证据」授权，MUST NOT 六岗同面。conductor MUST 只有派发与只读舰队工具，MUST NOT 改代码或开浏览器；worker MUST 有代码工具与浏览器交互面，MUST NOT 合并、归档或改舰队编制；reviewer/verifier MUST 只读代码面，verifier 可开浏览器，二者 MUST NOT push；steward MUST 只有合并/归档/看板面，MUST NOT 改代码或开浏览器。`fleet`/`fleet-architect` 的自动 bridge 行 MUST 同样按角色收窄，MUST NOT 让执行岗拿到 `fleet_apply`。浏览器 lane 缺失时，需要浏览器的角色 MUST fail-loud 或走 `request_input`，MUST NOT 以「看代码」冒充 UI 验收。

#### Scenario: 执行岗拿不到舰队编制权

- **WHEN** manifest 生成 worker 的 MCP 行
- **THEN** worker 的 `fleet-architect` 工具面为空，调用 `fleet_apply` 被拒；conductor 只保留 `fleet_list`/`fleet_spec_read`/`fleet_turns_read`

#### Scenario: 只读审核不能被内置工具绕过

- **WHEN** reviewer/verifier 的 session 启动
- **THEN** `Edit`/`Write`/`NotebookEdit`/`git push` 在工具面被拒绝，只读由工作台与凭据双重保证，不只是 persona 文字

#### Scenario: 浏览器缺失不得静默

- **WHEN** `playwright` lane 未供给且 verifier 需要跑核心流程
- **THEN** verifier MUST 报 `BROWSER_NOT_WIRED` 或用 `request_input` 请人登录/接管，MUST NOT 声称已验收

### Requirement: 完成判据

一条 change 或被拆分出的任务被标记为完成 MUST 经确定性 gate 求值产生（`verdict: "pass"`），同时满足：CI 绿（公开仓真实 CI 结果）、acceptance 打到真实判点（探针/端点/日志证据）、文件白名单未越界、`openspec validate --strict` 通过；四项任一 `unknown` MUST NOT 折算为完成。执行者（实施岗 / 验证岗 / worker）MUST NOT 自证完成——其回合正常结束只把任务推进到 `ready`（跑完未验）。本机绿测试 MUST NOT 计为完成。

#### Scenario: 仅本地测试不得标记完成

- **WHEN** 实施岗或验证岗仅提供本机单文件测试结果
- **THEN** 该 change MUST 保持 `ready` 状态，不得进入 `merged`

#### Scenario: 完成经 gate 求值

- **WHEN** 任务四项判据在本机与真实 CI 上全部 `pass` 且经 gate 求值
- **THEN** 任务转为 `done`，证据包记录四项检查各自的真实裁决

#### Scenario: 判不出不得完成

- **WHEN** 任一判据返回 `unknown`（如 CI 探针未接线、验收文件不可读）
- **THEN** 任务 MUST 停在 `ready` 并记录 `unknown` 原因，MUST NOT 置为完成

### Requirement: CI 原始材料经受管证据映射进入 verify 证明

CI/GitHub Actions 只 MUST 产出原始材料（artifact），MUST NOT 在 CI 内写 Tide 的 verdict、changeId 或客户视图；Tide 侧 MUST 通过规范位置 `openspec/changes/<change>/notes/verify-evidence-map.json`（schema `verify-evidence-map/1`）声明从 raw 文件到场景/artifact 的映射规则，并由映射器生成 `verify-evidence-bundle/1` 与解析/来源快照。验证岗 MUST 负责导入 raw、生成并激活映射、干跑并映射、落 gate；审核岗 MUST 只读核对映射、bundle、来源快照与客户视图；主理人 MUST 在合入/归档前确认该证据链完整且未被手改。DRAFT（`verdict: "blocked"`）、映射校验失败、未覆盖 raw 文件、缺解析快照、映射构建后又被修改（stale）或 provenance 被篡改 MUST NOT 被折算为通过。看板 MUST 提供受管映射读面（`#/tide?view=mappings`，`GET /api/tide/evidence-mappings`）展示生命周期、规则、解析统计与错误。

#### Scenario: DRAFT 映射不能当通过

- **WHEN** 验证岗用 `--init-map` 生成映射后未人工改成 `verdict: "pass"`，或映射仍为 `verdict: "blocked"`
- **THEN** gate 的 `verify-evidence-bundle` 检查 MUST 返回 block；看板映射生命周期显示草稿（DRAFT），MUST NOT 显示为已通过

#### Scenario: 受管映射完整链可追溯

- **WHEN** raw 文件经 `tide-map-evidence` 映射成 bundle 并写入 `verify-evidence/`
- **THEN** 目录内 MUST 同时存在 `bundle.json`、`import-receipt.json`、`mapping-spec.json` 与 `mapping-resolution.json`，且 receipt 的 bundle sha256、mappingId、resolution 快照 sha256 与 mappedArtifacts 的 rawPath/bundlePath 逐项对齐；篡改任一快照 MUST 使 gate block 且证据 API 返回 409/跳过

#### Scenario: 审核/主理人按岗位职责核对证据链

- **WHEN** 审核岗或主理人评审/合并一个带 CI 证据的 change
- **THEN** 审核岗 MUST 在只读面核对映射与 provenance 并在不一致时判 BLOCK；主理人 MUST 在 `verify-evidence-bundle` pass 且来源快照完整时才能放行合并，不得手改快照绕过 gate

#### Scenario: 看板映射读面受工作区约束

- **WHEN** 客户端请求 `GET /api/tide/evidence-mappings`
- **THEN** 服务端 MUST 只读配置的单一工作区（`TIDE_WORKSPACE` / `FACET_WORKSPACE` / 启动 cwd），返回生命周期、规则摘要、解析统计与错误，不返回绝对路径、不接受 query 指定任意文件系统路径

#### Scenario: 映射在构建后修改必须标为过期

- **WHEN** 规范映射文件在映射成 bundle 之后又被修改（当前映射字节与 `mapping-spec.json` 快照不一致），或 bundle 缺少映射快照
- **THEN** 看板与 `--list-mappings` MUST 返回 `lifecycle: "stale"`（带 `staleReason`），MUST NOT 显示为 `mapped`；重新映射刷新快照后才恢复 `mapped`
