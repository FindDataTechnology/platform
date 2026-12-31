# tasks — cross-machine-expose

- [x] 1. 目录：`lib/expose-catalog.js`（machine/service/grant/audit；upstream/slug/pathPrefixes/TTL 校验；节点密钥只存 hash）
- [x] 2. 授权：`lib/expose-grants.js`（Ed25519 签验 `exg1.`、Bearer/?grant 抽取）+ `lib/expose-authorize.js`（三模式纯函数裁决、路径前缀、限流器）
- [x] 3. 边缘：`lib/expose-edge.js`（Host→slug 分流、授权前不读 body、WS `/agent` 接入、逐次审计、节点离线 503/超时 504）
- [x] 4. 节点代理：`lib/expose-node-agent.js`（出站 WS、重连退避、心跳、本机 upstream 转发）
- [x] 5. 可插拔鉴权：`lib/auth-provider.js`（local/bootstrap/scrypt/会话 cookie；oidc discovery+PKCE+JWKS 验签；forward-auth；tailscale；none）
- [x] 6. 控制面：`facet/expose-routes.js`（`/api/expose/*` + `/api/expose/auth/*`）+ `facet/expose-capability.js`
- [x] 7. 接入 `facet/index.js`：`mountEdge`（json 前）/`registerRoutes`（json 后）/`attachUpgrade`（先于 chat WS）；`facet/chat-gateway-proxy.js` 兼容标记
- [x] 8. CLI：`facet/cli/expose-commands.mjs` + `facet/cli/facet.js` 早期拦截（status/machine/service/grant/revoke/audit/auth/node）
- [x] 9. 单测：`lib/auth-provider.test.mjs`、`lib/expose-catalog.test.mjs`、`lib/expose-authorize.test.mjs`、`facet/expose-routes.test.mjs`（真 loopback e2e）、`facet/expose-upgrade.test.mjs`
- [x] 10. 验收脚本 `acceptance/cross-machine-expose.mjs` + 真机 live 验收记录 `docs/verification/cross-machine-expose.md`
- [x] 11. 分发面收口：`facet expose` 登记进 CLI 命令目录（`facet help` / `facet help expose` / `facet expose --help` 可查）；`facet-guide` 包新增 `facet-expose` 技能（1.7.0）并在 `facet-connect` / `facet-core` 加跨机入口指引，manifest 内联正文同步；`facet skills sync` 落到各 harness 副本
- [x] 12. 节点常驻服务：`lib/expose-node-service.js`（macOS LaunchAgent / Linux systemd --user 计划与安装/状态/卸载；令牌只在 0600 `~/.facet/expose/node.json`，plist/unit 不含明文）+ `facet expose node install|status|uninstall [--purge]` + `lib/expose-node-service.test.mjs`；本机真 launchd 冒烟（安装→运行→mock /agent 连接→kill -9 后自拉起→卸载）
- [x] 14. 能力端点目录投影：service.ability（同账号唯一）+ `lib/expose-ability-projection.js`（`projectAbilityEndpoints` / `machineFromRequest` / `buildNodeAbilityEndpointsFile`）+ `GET /api/expose/ability-endpoints`（只认节点凭据，响应只有 url）+ 边缘 machine 授权分支（同账号放行 `machine:<名>`、跨账号 403、越界 404、凭据不透传上游）+ `facet expose service --ability` / `facet expose endpoints sync`（写 0600 `~/.facet/ability-endpoints.json`）/ `facet expose node` 周期自动同步 + `lib/expose-ability-projection.test.mjs` + acceptance 第 5 段；facet-expose 技能 1.9.0
- [x] 16. 枢纽直连机器调用面：`parseHubDirectUrl`/`HUB_DIRECT_PREFIX=/api/expose/x`/`normalizeHubBaseUrl`；边缘识别 `<hub>/api/expose/x/<slug><rest>`（只放 ability 服务、同账号节点凭据、重写 rest 保留 query、不透传凭据、审计 `via`）；投影 `url` 改枢纽直连（基址取 `FACET_EXPOSE_HUB_URL` 或请求 x-forwarded-proto/host），附 `publicUrl`；单测 8 pass + acceptance 增直连断言；facet-expose 1.10.0
- [x] 17. 枢纽直连人类访问面：`HUB_WEB_PREFIX=/api/expose/b`/`parseHubWebUrl`；边缘识别 `<hub>/api/expose/b/<slug><rest>`（按原 mode 裁决，不要求 ability/机器凭据；private HTML 未登录 302 到登录页；审计 `via=hub-direct-web`）；`GET /api/expose/auth/login` 内置登录页（local 邮箱+口令+bootstrap）；grant 响应增 `hubGrantUrl`（body `hubBaseUrl` 可覆盖，仅 http/https）；CLI `grant add --public-hub` 输出枢纽直连链接；单测/acceptance 第 6 段（grant、private 跳转/登录 cookie、public、审计）；facet-expose 1.11.0
- [x] 18. 控制台网页「对外入口」：`facet/web/src/ExposeView.tsx`（`#/expose`，导航 consoleNav 入口；总览/机器/服务/授权/最近审计；登记机器→一次性 nodeToken+安装命令、登记/停用/移除服务、签发/撤销 grant、枢纽地址输入与每个服务的枢纽直连机器/浏览器地址、未登录登录门）+ `expose-model.ts` 纯模型 5 单测 + 五语导航标签 `facetShell.entries.expose` + 英文运营面文案 + `scripts/test-facet-shell-labels.mjs` 补 expose/home 条目；facet-guide 1.12.0
- [ ] 15. 后续（本轮之外）：P0 收口迁移三个历史特例（tailnet 裸 3155 / 直播二维码 / launchd 反隧道）、多边缘与令牌轮换
