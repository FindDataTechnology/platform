## Why

`artifact-contract` 的产物形态规范此前**硬编码在 `server/agent-session.js` 的 system message 里**。于是「平台能交付哪些形态」这件事同时存在于两处：CaaS 权威表（`lib/caas-forms.json`，跨线唯一源）与这句中文字面量。

后果不是理论风险：**加一个形态要改 JSON 并且记得改这句话，忘了也不会有任何东西变红。** 这正是 `add-caas-delivery-contract` 要消灭的「第二份口径静默漂移」——只是它还留了一个尾巴在这里。

跨线契约已经落地（finddata 根 `openspec/specs/caas-delivery/`，含「形态知识只有一个实现点」这条 requirement），本 change 是它在 paas 仓的落地承接。

## What Changes

- **新增 `lib/artifact-contract.js`**：`composeArtifactContract({agentName, agentDescription})` 纯函数，形态名与标签读 `lib/caas-forms.json`；只有平台自有规则（echarts 围栏、工作区相对路径、`data:` URI 禁令、资源库落库纪律）写在这里。
- **`server/agent-session.js` 改为调用它**：remote-fork 的 system message 不再含形态字面量。
- **文案逐句保持原样**，只在末尾追加一行 `（本平台可交付形态：…）`，由权威表生成——让读者一眼看出这句话与表是否还一致。
- **`scripts/test-artifact-contract-guard.mjs` 的判据升级**：原先 grep 源码里的中文字面量，现在断言「调用点真的调用 + 函数真的产出带硬规则的契约」。判据变严了——它验证运行时会拿到什么，而不是源码里写了什么。

## Capabilities

### Modified Capabilities
- `artifact-contract`: 「契约内容固定形态约定」这条 requirement 增加一条约束——形态词汇 MUST 从 CaaS 权威表派生，MUST NOT 在实现里另写一份；新增形态 SHALL 只改权威表即可生效。

## Impact

- **代码**：`lib/artifact-contract.js`（新）、`server/agent-session.js`（调用点）、`scripts/test-artifact-contract-guard.mjs`（判据）。
- **规格**：`openspec/specs/artifact-contract/spec.md` 一次 delta。
- **跨仓依赖**：`lib/caas-forms.json` 是 finddata 根 `openspec/changes/add-caas-delivery-contract/caas-forms.json` 的逐字节副本，由跨面合规闸校验 sha。
- **风险**：契约文本变了一个尾句。模型看到的指令略长（241 字符），仍在「baseline-skill sized」范围内。
- **未覆盖的面**（本 change 不碰，如实记录）：规格要求契约送达四类 persona（内置预设 / pack / 自定义预设 / 远程 agent），但实测**只有 remote-fork 这一处**注入了完整契约文本；其它三类靠 `skills/platform-output-contract/SKILL.md` 的目录行承载。这个缺口先记着，不在此处扩范围。
