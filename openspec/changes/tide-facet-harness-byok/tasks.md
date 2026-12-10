# Tasks

## 1. 键域分组 CLI 互斥

- [ ] 1.1 `facet/cli/facet.js`：`facet key` 分 `tool` 与 `model` 两组子命令（`set/get/show/list/clear`），`tool` 只接受 `wgk-` 前缀，`model` 只接受 `sk-` 前缀，跨组报错并给正确命令提示
- [ ] 1.2 `facet provider` 仅读 `model_keys`，`facet connect` 仅读 `tool_keys`，跨域调用报错并给正确组提示

## 2. 解析链可视化

- [ ] 2.1 `facet harness explain`：打印 5 层解析链（显式/agent/pack/global/builtin），每层显示值与来源；help 与技能同步标注 `facet chat --harness` 只收 `dsh|acp`，`tide dispatch --harness` 接收具体名
- [ ] 2.2 `facet chat --help` 与 `tide dispatch --help`：显性标注 `--harness` 取值差异（chat: dsh|acp；dispatch: 具体 harness 名）

## 3. 凭据分域存储 + 惰性迁移

- [ ] 3.1 `~/.facet/credentials.json` 改 `{tool_keys:{}, model_keys:{}}`；读时按 wgk-/sk- 前缀自动迁移旧扁平格式（幂等）；写时按域分组
- [ ] 3.2 `facet connect --show` 只显示 tool_keys，`facet provider --show` 只显示 model_keys；`facet key --show` 分组显示

## 4. pack 哈内斯即时生效

- [ ] 4.1 `facet harness set --pack <id> <harness>` 后下一次 `facet chat --pack` / `tide dispatch --pack` 即生效（读取时实时解析，无需重装）
- [ ] 4.2 技能：facet-harness / tide-dispatch 补「即时生效、无需重装」说明（并入 skills-alignment change tasks 同模式）

## 5. 验收

- [ ] 5.1 交叉测试：`facet provider --api-key wgk-xxx` 报错并给正确组提示；`facet connect --key sk-xxx` 同
- [ ] 5.2 `facet harness explain` 在各层有值/无值时输出正确；对照 help 无歧义
- [ ] 5.3 旧 credentials.json 自动迁移到分域（wgk- 进 tool_keys，sk- 进 model_keys），读写不丢键
- [ ] 5.4 `facet harness set --pack` 后立即 `facet chat --pack` 生效，无需重装
- [ ] 5.5 `openspec validate tide-facet-harness-byok --strict` 通过；archive 前备份 specs；archive 并提交

## Workflow follow-up

- 技能改动并入 skills-alignment change tasks（同 4.2/4.3/4.4 模式），不重复改
- 环境变量与凭据文档进 README/技能，不单独立 change