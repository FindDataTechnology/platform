# 在 Qwen Code 中使用 FACET 功能集

从发现到可用三步：连接 → 安装 → 验证。全程不需要壹座账号。

## 0. 前置

- Node 18+（`npx` 可用）。
- 一次性的注册处身份：Logto 注册（免费）。

## 1. 连接

```bash
npx @finddatatechnology/facet connect
```

浏览器打开注册处 → Logto 登录 → 生成个人 wgk- 键 → 粘贴回 CLI。CLI 验活后存 `~/.facet/credentials.json`（0600）。

## 2. 安装

```bash
npx @finddatatechnology/facet install <packRef> --target qwen --write-mcp
```

- 技能落 `~/.qwen/skills/<skill>/SKILL.md`（用户级）或 `<dir>/.qwen/skills/`（`--project <dir>`）。
- MCP 写 `~/.qwen/settings.json` 的 `mcpServers`（**`httpUrl`** + headers——与 Gemini CLI 同一个 http 型键名），CLI 打印所写文件清单。

`<packRef>` = FACET 市场（https://facet.finddatatech.cloud）详情页的功能集 id。

## 3. 验证

新开 qwen 会话，技能可被发现、MCP server 已连接；让它查一个真实数据点（如最新 CPI），返回真实数据即全链通。

## 备注

- 免费月度额度内调用免费；超额 402，次月重置。law-bench 属付费档。
- 键随时可在注册处吊销；本地清除 `facet connect --clear`。
- 改了 `~/.qwen/settings.json` 必须重启 qwen，否则新配置不生效（与 Gemini CLI 相同）。
- 字段名是 `httpUrl` 而不是 `url`：写错不会报错，只表现为工具列表为空。
