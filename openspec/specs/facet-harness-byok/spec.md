# facet-harness-byok Specification

## Purpose
facet/harness/BYOK 的键域、解析链、凭据存储 SHALL 显性化、可视化、隔离，消除新手入门三大坑（键域混淆、解析链不透明、凭据互覆盖）。

## Requirements

### Requirement: 键域分组互斥

`facet key` 子命令分两组互斥：`facet key tool`（wgk-，工具面调用键，`facet connect` 专用）与 `facet key model`（sk-，模型调用键，`facet provider` 专用）。跨组调用（如 `facet provider` 传 wgk-）SHALL 报错并提示正确组。

#### Scenario: 新手把 wgk- 当 sk- 用
- **WHEN** 执行 `facet provider --base-url ... --api-key wgk-xxx`
- **THEN** 报错「wgk- 是工具面调用键，请用 `facet key tool` 管理；模型调用键请用 `facet key model` 或 `facet key provision`」

### Requirement: 解析链可视化

`facet harness explain` SHALL 打印完整解析链（层级、来源、值）：

```
harness resolution for current context:
  1. explicit --harness      : (none)
  2. agent-level (task)      : (none)
  3. pack-level (facet-guide): (none)
  4. global default          : doubao (source: facet harness set-default)
  5. builtin default         : dsh
→ effective: doubao
```

且 `tide dispatch --harness` 与 `facet chat --harness` 的差异 SHALL 在 help 与技能里显性标注：前者接收具体 harness 名（doubao/claude/...），后者只收 `dsh|acp`。

#### Scenario: 用户困惑为什么 --harness doubao 报错
- **WHEN** 执行 `facet harness explain` 并对照 `facet chat --help` 与 `tide dispatch --help`
- **THEN** 明确看到：chat 只收 dsh|acp，dispatch 接收具体名；选 doubao 应用 `facet harness set-default doubao` 后省略 --harness

### Requirement: 凭据存储分域互不覆盖

`~/.facet/credentials.json` 结构 SHALL 改为：
```json
{
  "tool_keys": {"default": "wgk-..."},     // wgk-，工具面
  "model_keys": {"default": "sk-..."}      // sk-，模型面
}
```
旧扁平格式读时 SHALL 自动迁移（按前缀判断 wgk-/sk-），写时 SHALL 按域分组。两域互不覆盖，权限 0600。

#### Scenario: 同时配 tool 和 model 键
- **WHEN** 执行 `facet connect --key wgk-...` 与 `facet key model --set sk-...`
- **THEN** credentials.json 含两域，互不覆盖；`facet connect --show` 只显示 tool_keys，`facet provider --show` 只显示 model_keys

### Requirement: pack 哈内斯即时生效

`facet harness set --pack <id> <harness>` 后，**下一次** `facet chat --pack` / `tide dispatch --pack` SHALL 即生效，**无需重装 pack**。技能与 help 显性标注「即时生效、无需重装」。

#### Scenario: 调整 pack 哈内斯后立即验证
- **WHEN** 执行 `facet harness set --pack my-pack doubao` 后立即 `facet chat --pack my-pack --prompt "test"`
- **THEN** 使用 doubao（无需 `facet install` 重装）
