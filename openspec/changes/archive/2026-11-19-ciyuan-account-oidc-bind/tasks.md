# Tasks — ciyuan-account-oidc-bind

> 这个 change 在实施中被实测推翻了两次（见 proposal「What Changes」）。
> 剩下的工作很小：一句文案 + 一份证据。已完成的实测项如实勾上。

## 1. 前置实测（已完成）

- [x] 1.1 实测 `/api/v1/auth/oauth/oidc/start` 的入参与 `redirect_uri` 约束。
      **结论**：302 到 `auth.finddatatech.cloud/oidc/auth`，
      `redirect_uri` 写死为 `token.finddatatech.cloud/api/v1/auth/oauth/oidc/callback`，
      `state` 由词元生成并校验。**平台无法取得授权码。**
- [x] 1.2 实测兑换端点：`/api/v1/auth/oauth/pending/exchange`，由词元自己的前端
      `OidcCallbackView` 消费（fragment 里带 code，会话落词元域名）。
      **结论**：即使拿到 code 也没有用——它在该页面的上下文里就被换掉了。
- [x] 1.3 `redirect_uri` 是否可自定义。**结论**：不可，需词元侧改配置。已登记为外部依赖。
- [x] 1.4 词元侧 OIDC 是否开启：`GET /api/v1/settings/public` →
      `oidc_oauth_enabled: true`，且它是这台词元上唯一开着的第三方登录。
- [x] 1.5 粘贴入口是否已存在：**已存在**（前端按钮 + `POST /api/lines/wanxing-caller/credential`
      + `source: "pasted-key"` 投影）。我重复实现的那条已删除（`c009acdfb`）。

## 2. 卡面来源可辨（本 change 唯一的代码改动）

- [x] 2.1 卡面按来源三分表述：粘贴 key「我们从未见过你的密码」/ 平台代铸
      「密码已立即丢弃，未落库未记日志」/ OIDC（未实现，不展示）。五语补全。
      **验证**：断言两种已实现来源渲染出**不同**文案；MUST NOT 都用「已绑定」一句。
      **已做**：`data-testid="ciyuan-account-source"` + `data-source` 属性区分；
      粘贴来源说「我们在整个过程中没有接触过你的密码」，代铸来源说「密码在绑定后
      立即丢弃，未落库、未记日志」。五语补全。
- [x] 2.2 「一键授权」MUST NOT 出现在产品面上（当前实现不支持，展示了就是假按钮）。
      **验证**：e2e/组件断言页面无该按钮。**已做**：产品面从未加过这个按钮——
      因为第一版实测就否定了它，不存在「先加了再删」。

## 3. 证据落点

- [x] 3.1 实测证据写进 design 的 Context 与 D2（含 302 URL 原文）。
- [x] 3.2 在 `server/routes/ciyuan-account.js` 的 connect 注释里加一句指针：
      「词元 OIDC 的 redirect_uri 写死，平台取不到授权码——详见
      openspec/changes/ciyuan-account-oidc-bind」。**验证**：注释存在且指向该 change。
      **已做**：文件头注释已含该指针。

## 4. 回到被阻塞的两条

- [x] 4.1 `single-tenant-model-lane` 的 6.1/6.2 现在可以走**粘贴 key** 完成：
      在词元控制台自建 key → 粘贴到设置页 → 发一次模型请求 → 词元侧对账计费主体。
      **验证**：账单归属客户账号；反证（不设 `SINGLE_TENANT`）归属部署 key。

  **已做（2026-11-19 真机闭环）**：粘贴路径端到端跑通。单租户栈 + 粘贴客户自建 key
  → 对话成功 → 词元账单 keyId 227 / erp-acc-1795061395142 / 14,031 tokens / $0.00212；
  反证（不设 SINGLE_TENANT）同样绑定但凭证库仍为空、key 不进车道。
  这条同时印证本 change 的判断：粘贴是当前唯一「平台永不接触密码」且真能用的路径，
  不是权宜之计。
