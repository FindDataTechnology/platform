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

- [ ] 5.1 公共 CI（unit 分片含新测试 + typecheck + design-lint + e2e）绿。阻塞：待推送。
- [ ] 5.2 `fd-infra-deploy` 收敛开关（三个旧 env → `FIRST_AGENT`）。阻塞：待镜像出片后同批。
- [ ] 5.3 ego 真机验收：新 cell 首屏人格=主理人；picker 无 standard 行；已开始会话换角色落到新会话；冷启动后名册非空。阻塞：待 5.1 出片。
