# Tasks

## 1. provider 子命令

- [x]1.1 `facet/cli/facet.js` 加 `provider` 子命令：`--base-url --api-key --model` 写入 `~/.facet/provider.json`（0600），`--show` 掩码回显，`--clear` 清除。
- [x]1.2 解析顺序：命令/env 显式 > provider.json > `facet connect` 词元 token > 无；无时明确报「未配置 provider」。
- [x]1.3 单测：写入后 0600、读回掩码、清空；解析序逐档命中。

## 2. harness 自动发现

- [x]2.1 用 `SKILLS_SUBDIR` 目录表写 `detectInstalledHarnesses()`：扫 `~/.<dir>` 存在则命中。
- [x]2.2 `install` 不带 `--target` 时：唯一命中用它，多个命中列出让选，`--target` 覆盖。
- [x]2.3 单测：零命中 / 唯一命中 / 多命中三态。

## 3. chat 本地宿主

- [x]3.1 `facet/cli/facet.js` 加 `chat` 子命令：`--prompt` 单轮 + `--harness`（默认 dsh）；调内核会话运行层 `createSession` + `turn`。
- [x]3.2 provider 解析结果注入会话；会话状态落用户根。
- [x]3.3 零命中外部 harness 时用内建 dsh 直接跑；要外部 harness 时给安装指引。
- [x]3.4 `facet/cli/package.json` 加 `@finddatatechnology/facet-kernel` 与 dsh SDK 依赖。

## 4. 验收

- [ ] 4.1 只装 node 的机器：`facet provider` 配自己的 baseUrl+apiKey → `facet chat --prompt "..."` 离线跑通一轮，不触达平台。**部分实测（2026-12-10）**：ACP 线已证（剥代理 + 本机凭证 + 平台 router 503 期间 `facet chat --harness acp` 跑通）；**dsh 线未证**——用本地 stub 供货（anthropic messages 形状）时 dsh 仍出空回合，因为 dsh 内建路由只认 `deepseek-official` 等自有 provider，不接受任意 baseUrl。解除条件：二选一——(a) 用真 deepseek 兼容端点配 FACET_PROVIDER_* 跑通 dsh 一轮；(b) dsh 侧补「任意 OpenAI/Anthropic 兼容 baseUrl」支持（独立 change）。
- [x]4.2 自动发现：本机唯一 harness 时 `install` 无需 target 命中。
- [x]4.3 `openspec validate facet-cli-local-host --strict` 通过。
