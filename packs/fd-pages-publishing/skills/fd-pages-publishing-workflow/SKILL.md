# fd-pages 站点发布工作流

## 何时使用

当用户要把静态站点、单文件 HTML、报告或前端构建产物发布为可访问页面，并需要分享链接、Git/CI 部署、自定义域名或站点备份时加载本技能。

## 先确认边界与凭据

- **能力边界**：本 Pack 只编排 fd-pages 的应用层控制面（发布、版本、分享、部署令牌、自定义域名、站点备份恢复）。对象存储、CDN、多副本 HA、WAF/DDoS、公网 TLS 基础设施由云厂商/平台运维负责，不在本技能范围。
- **连接凭据**：通过环境变量 `FD_PAGES_URL`（管理 API 地址）与 `PAGES_API_TOKEN`（作用域 API 令牌，通常 `fda_` 前缀）连接；不要把令牌写进命令、仓库、分享链接或回复。
- **对外暴露需有明确意图**：默认保持分享私有（需要访问口令/有效期/次数上限时按用户要求设置），不要擅自设置 `--allow-index` 或 `allow_download`。删除站点、撤销/轮换分享、暂停站点等破坏性动作需用户明确要求。

## 发布主流程

1. **发布前检查**
   ```bash
   fd-pages preflight <dir|zip|html> --strict --json
   ```
   读取 `ok`、`errors`、`warnings` 与 `securityScan`；有错误先修复，不要绕过内容安全拦截。

2. **创建站点并发布**
   ```bash
   fd-pages publish <dir|zip|html> --name "<名称>" --spa --json
   ```
   记录返回的 `site.id`、当前版本与公开 URL；只对确知是 SPA 的构建传 `--spa`。需要指定归属或检索元数据时可加 `--owner` / `--project` / `--task` / `--source` / `--tags`。

3. **创建交付入口（按需二选一或并行）**
   - 临时/受控分享：
     ```bash
     fd-pages share create <siteId> --ttl-hours 24 --label "<标签>" --json
     ```
     需要公开下载或更多门禁时按 `fd-pages-share` 技能设置固定版本、IP 白名单、访问口令、下载上限或定时生效。
   - 自动化部署：按 `fd-pages-deploy` 技能创建站点级部署令牌；CI 中通过 `fd-pages deploy-git <token> ...` 或 `fd-pages deploy <token> ...` 发布，令牌只保存在 CI secret 中。

4. **迭代版本**
   ```bash
   fd-pages version upload <siteId> <dir|zip|html> --note "<说明>" --json
   ```
   需要灰度/待审时加 `--no-activate` 生成草稿，再用 `fd-pages version schedule <siteId> <version> <ISO时间>` 定时激活；可用 `fd-pages diff <siteId> <from> <to>` 与 `fd-pages manifest <siteId>` 核对变更。

5. **绑定自定义域名（按需）**
   使用 `fd-pages domain add/verify/check/activate`；只有 `domain check` 显示 `active` 且用自定义 Host 实测可访问时才能声称域名生效。

6. **验收与留证**
   用 `fd-pages sites --q <名称> --json`、`fd-pages analytics --site <siteId> --json`、`fd-pages audit --json` 核对真实输出；关键产物（发布 URL、站点/版本 ID、分享 URL、验收命令结果）如实记录。

## 护栏

- 不编造命令输出或线上状态；以 JSON 返回、HTTP 状态与退出码为准。
- 公网 WAF 拦截上传且返回非 JSON 403 时，优先用 CLI `--base64` 兼容上传路径重试，不尝试绕过安全策略。
- 出错按真实错误码处理：`422 content_blocked` 先整改内容；`429 quota_exceeded` 说明配额超限；`409 slug_taken` 换 slug；`401` 检查令牌是否失效/作用域不足。
- 不在聊天中索要明文令牌；不把服务端内部地址写给外部用户，公网使用 `https://pages.finddatatech.cloud`。