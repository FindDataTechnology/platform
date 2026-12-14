# Proposal

## Why

facet/harness/BYOK 的三把键、三层解析、两条命令对同名 flag 语义不同，是新手入门最大坑：
1. **两把键易混**：`wgk-` = 工具面调用键（connect 铸），`sk-` = 模型调用键（provision 铸），两者不同域不能互换
2. **三层解析不透明**：`显式 --harness > agent 级 > pack 级 > 全局默认 > 内建 dsh`，但 `facet chat --harness` 只收 `dsh|acp`，而 `tide dispatch --harness doubao` 有效 —— 三个命令对同名 flag 语义不同
3. **BYOK 落盘位置与权限**：`facet provider` 与 `facet key provision` 同落 `~/.facet/credentials.json`（0600）但字段不同，多 harness 共享同一文件、覆盖风险
4. **pack 级哈内斯绑定生效时机不明**：`facet harness set --pack <id> doubao` 后需重装 pack 还是即时生效？skill 只说「chat / tide 派发都走这条解析」

## What Changes

- **键域显性化**：`facet key` 子命令分 `tool`（wgk-）与 `model`（sk-）两组，互不相容；`facet provider` 仅管 model 键，`facet connect` 仅管 tool 键
- **解析链可视化**：新增 `facet harness explain` 打印完整解析链（显式/agent/pack/global/default 各层来源与值），`tide dispatch --harness` 与 `facet chat --harness` 的差异在技能与 help 里显性标注
- **凭据隔离**：`~/.facet/credentials.json` 改为分域存储：`tool_keys`（wgk-）与 `model_keys`（sk-），互不覆盖；权限 0600 保持
- **pack 哈内斯即时生效**：`facet harness set --pack` 后无需重装 pack，下一次 `facet chat --pack` / `tide dispatch --pack` 即生效；技能显性讲明「即时生效、无需重装」

## Capabilities

### New Capabilities
- `facet-harness-byok-clarity`: facet/harness/BYOK 的键域隔离、解析链可视化、凭据隔离、即时生效——消除新手入门三大坑。

### Modified Capabilities

（无——底层哈内斯机制不动，只补 CLI 面与技能）

## Impact

- `facet/cli/facet.js`：`facet key` 分组、`facet harness explain`、凭据存储分域、pack 哈内斯即时生效逻辑
- `~/.facet/credentials.json` 结构变更（分域），旧格式读时自动迁移
- 技能：facet-harness / facet-connect / facet-chat / tide-dispatch 补键域区分、解析链差异、即时生效说明