# fd-pages 站点发布 Pack 自检与排障

## 何时使用

当用户反馈“fd-pages 站点发布 Pack 看不到/装不上”“`site-publishing` Ability 无法解析”“发布或告警状态不符合预期”时加载本技能。本技能只做只读自检与定位，不擅自变更生产配置。

## Ability 与 Pack 自检

1. 校验全局 Ability manifest：
   ```bash
   node facet/cli/facet.js ability validate --file abilities/fd-pages/site-publishing.json
   ```
2. 本机开发环境发布到千面（FACET） Ability 注册表（仅操作本机库）：
   ```bash
   node facet/cli/facet.js ability publish \
     --file abilities/fd-pages/site-publishing.json \
     --url postgres://chengsishi@127.0.0.1:5432/facet \
     --published-by fd-pages-publishing-pack
   ```
   重复发布同版本同内容应幂等；同版本不同内容会被 `409 ability_version_immutable` 拒绝，应升版本而不是改历史版本。
3. Pack 仓库校验：确认 `packs/fd-pages-publishing/manifest.json` 通过 `validatePackManifest`，`skills` 与磁盘 `SKILL.md` 一致，`dashboards[0].files[entry]` 与 `dashboard/web/index.html` 一致，并运行 `node --test test/fd-pages-publishing-pack.test.mjs`。
4. 安装/挂载后确认 `site-publishing@^1.0.0` 能在 Ability 目录解析；若不可见，先检查 Pack 是否启用以及 Ability 是否已发布，不要把未发布说成已上线。

## 连接与健康检查

```bash
fd-pages meta --json
fd-pages whoami --json
curl -fsS "$FD_PAGES_URL/healthz"
curl -fsS "$FD_PAGES_URL/readyz"
curl -fsS "$FD_PAGES_URL/metrics" | head -60
```

- `whoami` 可确认令牌作用域与 owner 绑定；`403 forbidden_owner_scope` 表示 owner 级令牌访问了全局端点。
- `/metrics` 提供请求计数/时延直方图、存储配额与数据盘水位、定时发布/Webhook 积压、active 自定义域名数量；`/healthz`、`/readyz` 用于存活与就绪探测。

## 告警与备份运维口径

- 平台级备份、恢复演练与主动告警由部署仓运维脚本/定时器执行（v0.19/v0.20）：每日备份并外置留存、每日检查远端最新备份、每周恢复演练；告警评估输出应关注 `evaluated`、`firing`、`unknown`、`delivery_failures`。
- `unknown` 不能当作健康；真实告警需验证送达、去重与恢复通知。不要在生产实测中留下站点/分享/域名测试数据，验收后清理。
- 云厂商基础设施（对象存储、CDN、多副本 HA、WAF/DDoS、公网证书签发）不属于本 Pack 的 Ability 缺口；不要将其包装成自建控制面。

## 护栏

- 只读自检优先；任何发布、删除、撤销、暂停、轮换令牌动作需明确目标与用户授权。
- 不打印或回显 `PAGES_API_TOKEN`、`fdp_` 部署令牌、Webhook secret 或 Cookie。
- 状态判断以生产 API 实际响应为准，不以本地仓库文件或旧克隆推断线上已生效。