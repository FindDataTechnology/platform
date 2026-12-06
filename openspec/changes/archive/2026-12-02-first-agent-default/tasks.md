# Tasks

> 状态记号：`[x]` = 已实现并有本地证据（单测/语法）；`[ ]` = 未完成，行末注明阻塞原因。
> 本机不 build/不跑服务（8GB 规则），前端类型与 e2e 交公共 CI。

## 1. 第一个 agent（服务端）

- [x] 1.1 内置主理人种子：`server/family-manager.js` 重写为 `ensureHostSteward`（稳定 id `official-steward`、显式工具面 `fleet-architect`、tag 查找、冲突不覆盖）。验证：`node --test scripts/test-first-agent-default.mjs` 2.1–2.3 通过。
- [x] 1.2 解析器 `resolveFirstAgent`：显式 → 已装 pack → 内置 → standard，返回 `{id, source}`。验证：同测试 1.1–1.6。
- [x] 1.3 `db.createUserPreset` 支持显式 id（仅种子用），冲突返回 null 不覆盖。验证：同测试 2.3（经假 DB 复现契约）。
- [x] 1.4 启动解析改写（`server.js`）：`FIRST_AGENT` 开关、`agent.preset.explicit` 标记、迁移一次、日志带 source。验证：代码审阅 + 1.6 的"roster 未含内置 id 时不选它"。
- [x] 1.5 首次启动同步预设名册（种下行后立即 `writeCatalogAgentPresets`，消除两段式）。验证：代码审阅；真实启动行为由 4.2 真机验收覆盖。
- [x] 1.6 显式标记写入（`markPresetExplicit`）：用户切换（含切回 `local`）才写；启动解析不写。验证：代码审阅 + `commitPresetChoice` 调用点唯一。

## 2. 选择器与切换

- [x] 2.1 组合根不再是行：`AssistantPicker.compositionRows` 过滤 `standard`；`code/minimal/cordis` 开关语义不变。验证：e2e 2.4。
- [x] 2.2 名册搜索：输入框 + 三个分组过滤 + 显式空态。验证：e2e 2.4（搜索段）。
- [x] 2.3 `local` 行改称「平台默认助手」+ 副标题；触发器与头部标签对 `standard` 也显示该名。验证：e2e 2.4 / 2.5。
- [x] 2.4 已开始会话换角色自动新建会话：服务端 `switchAgentToInner` 先 `startNewSession` 再切；前端只发 `set_agent`。验证：e2e 2.5；`currentSessionHasTurns` 读取失败按锁定处理。
- [x] 2.5 切换成功后同步 `currentAgentId` + 广播 `agent_changed`（`commitPresetChoice` / `commitAgentForPreset`）。验证：e2e 2.5 头部标签。
- [x] 2.6 失败文案给补救：`sessionStartedMessage` 把 `already started` 译成"换个助手会另开一个新对话"。验证：代码审阅。

## 3. 冷启动名册

- [x] 3.1 抽出 `presetsMessage()`；`list_presets` 复用。验证：e2e 3.1。
- [x] 3.2 `ready` 广播补发名册；成功切换后重推（宿主未挂载时静默）。验证：e2e 3.1。

## 4. 首启一张卡

- [x] 4.1 `FirstRunCard` 内集齐三岔 + 未装专家的诚实分支；三岔与读取状态解耦；五语文案。验证：e2e 4.1。
- [x] 4.2 门卡降级为兜底（与观察卡互斥）；`chat-welcome-state` delta 已写。验证：e2e 4.2。
- [x] 4.3 `ChatWelcome` gating 重写（`showFirstRun` / `showDoor`）。验证：e2e 4.2。

## 5. 上产与真机

- [x] 5.0 本地真机（`DSH_HOME`/`PLATFORM_DATA_DIR` 隔离实例 + WS 驱动）：
  - 首启解析 `first agent: official-steward (source=builtin)`；连开三次恒为 builtin（自动写入不再被当成显式选择）；
  - 灌入 `team-steward` 定义后 `source=installed-pack, replaced 'official-steward'`（装包可升级）；
  - 种子行落库 `official-steward`，工具面裁到 `[fleet-architect, input-request]`；
  - 点「平台默认助手」→ `current_preset` 由 official-steward 变 standard（修复前不变）；
  - `agent.preset.explicit=standard` 时下次启动 `source=explicit` 且不回迁。
- [x] 5.1 CI 构建绿。快照 `7ca3fdf7c`（含并行 chat-kit 修复 8781ed7fb/7ca3fdf7c）：`lint → contracts → typecheck → locales → build` 全绿，`image`（run 46844467103）与 `image-build-check`（run 46844467169）均 success；上游 live 片 `sha-99204bb` 已在产（见 5.2/5.3）。原阻塞的 chat-kit 源码直引（`ChatHeader.tsx` 找不到 `react`）已消除。总体 CI 唯一剩余红是 `scripts/test-owner-cross-line-spend.mjs` 1.4–1.6 的上游 egress flake：该测试文件在本变更及修复提交 `443904fb7..7ca3fdf7c` 中均未改动（最后一次改动为 041e7b93d，已是祖先），同一文件在 99204bb 快照 run 46839911273 的 unit shard 3/8 为 success，测试自身注释即记录「CI runner 对 LEX_ORIGIN 的 egress 挂起 → lex 报 degraded → 仅 CI 失败」。与本变更无关，不阻断本变更的构建与出片。
- [x] 5.2 `fd-infra-deploy` 收敛开关（旧 env → `FIRST_AGENT`）。已把 `FAMILY_MANAGER_DEFAULT`/`STEWARD_DEFAULT` 替换为 `FIRST_AGENT=steward`，platform/demo/runner-b/c/serving/facet 同批滚到 `sha-99204bb`。验证：线上 pod `printenv FIRST_AGENT`=steward；`/app/BUILD-INFO.json` baseCommit=443904fb7。
- [x] 5.3 ego 真机验收（prod，aloadtree）：新 cell 首屏人格=主理人；picker 无 standard 行；已开始会话换角色落到新会话；冷启动后名册非空。证据：cell `2b043ce050ca134c` boot log `first agent: official-steward (source=builtin, replaced 'standard')`（已有显式选择的账号 cell `3fdc7b8e8ac03b68` 保持 `source=explicit`）；picker 143 行、无 `standard`、`local`=「平台默认助手」；已开始会话内选「主理人 Steward」→ 新建 `New chat`（旧会话保留）、trigger 与 footer 同步、无错误 toast；名册非空。
