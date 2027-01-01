# pack.distribute

`pack.distribute` 是 FACET 的平台级分发 Ability：把任意 pack 投影到常见 Harness 与分享渠道。

它不重做现有能力：

- 安装到 WorkBuddy / Codex / Claude Code：复用 `facet install <packRef> --target <harness> --write-mcp`
- 静态托管、版本化分享、受控链接与二维码：优先交给 `fd-pages`
- 核心数据、RBAC、审计与实时调用：留在 FACET（需要实时数据走 API / MCP）

## 它产出什么

一个可独立托管的静态目录：

```text
dist/<pack-slug>/
├── index.html                 # 移动端优先的 pack 分发页（自包含样式/脚本）
├── release.json               # pack-distribution-plan/1：目标、步骤、文件指纹
├── share-copy.md              # 微信/企微、飞书、WorkBuddy、Codex、Claude Code、豆包工作 文案
├── qr.svg                     # 有公开链接时生成
├── README.md                  # 发布与重生成说明
├── targets/<target>.md        # 每个目标的安装/人工步骤
├── targets/doubao-workbench.md
├── targets/doubao/skills/...  # 豆包工作工作台可用的技能文件
└── dashboard/<id>/...         # manifest 内嵌看板静态文件（若有）
```

## 使用

```bash
facet distribute <pack目录或manifest.json> \
  --out <输出目录> \
  --pack-id <packId> \
  --targets workbuddy,codex,claude-code,doubao,wechat,feishu,fd-pages \
  --public-url <分发页真实发布后的 HTTPS 链接> \
  --json
```

生成后：

1. 本地打开 `index.html` 核对文案、安装命令与看板链接；
2. 用 fd-pages 或目标平台托管整个目录（只上传 `index.html` 的轻量发布会使 `dashboard/` 链接失效）；
3. 拿到 HTTPS 链接后用 `--public-url` 重新生成，更新二维码与分享文案；
4. 安装类目标按 `targets/<target>.md` 里的 `facet install` 命令执行；没有公开 API 的目标按人工步骤操作。

## 边界

- `target.status=ready` 只表示发布包已生成，**不代表已经在目标平台发布**；只有真实拿到平台 URL 后才能说 published。
- 不模拟点击客户端、不保存账号 cookie、不调用未公开接口。
- 不编造客户/数字/排名/实测结果；页面只使用 manifest 的公开描述与已声明内容。
- 不把密钥、令牌、数据库连接串写进输出目录。
- 不迁移核心数据、RBAC、审计；需要实时数据时走 FACET API / MCP。

## 验证

```bash
node --test lib/pack-distribute.test.mjs facet/cli/distribute-commands.test.mjs
node facet/cli/facet.js ability validate --file abilities/pack-distribute/pack.distribute.json
```

蓝图：`product-blueprints/pack-distribution.yaml`

变更记录：`openspec/changes/pack-distribution-ability/`

设计说明：`docs/pack-distribution.md`

验证绑定：`verification/bindings/pack-distribution.yaml`
