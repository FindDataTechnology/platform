# fd-pages 站点发布全局 Ability 目录

本目录承载 fd-pages 的应用层发布与分享能力定义；`packs/fd-pages-publishing` 通过 `abilityRefs` 引用它，不把对象存储、CDN、多副本、WAF 等云厂商基础设施包装成 Ability。

## 能力清单

| Ability | 覆盖能力 | 主要命令/入口 |
| --- | --- | --- |
| `site-publishing` | 静态站点发布、版本与受控分享、部署令牌/Git 部署、自定义域名、站点级备份恢复 | `fd-pages preflight/publish/version/share/deploy-token/deploy-git/domain/backup` |

`site-publishing` 内置 5 组 skill 指令：`fd-pages-publish`、`fd-pages-share`、`fd-pages-deploy`、`fd-pages-domain`、`fd-pages-backup-restore`。

## 发布与校验

```bash
# 校验 manifest（不需要数据库）
node facet/cli/facet.js ability validate --file abilities/fd-pages/site-publishing.json

# 发布到本机 FACET Ability 注册表（stable 通道）
node facet/cli/facet.js ability publish \
  --file abilities/fd-pages/site-publishing.json \
  --url postgres://chengsishi@127.0.0.1:5432/facet \
  --published-by fd-pages-publishing-pack
```

约定：

- manifest 为 `schema: "ability/1"`、`version: "1.0.0"`、`domain: "fd-pages"`。
- 命令契约以 fd-pages 仓库 `bin/fd-pages.js --help` 与真实 API 输出为准。
- 边界：只封装应用层控制面；云厂商负责的基础设施能力不作为 Ability 或 Pack 的交付项。
- 发布新版本走不可变版本发布；跨 major 需声明 `compatibility.breaking: true`。