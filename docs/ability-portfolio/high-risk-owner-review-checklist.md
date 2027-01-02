# 高风险 ability 复核记录（2027-01-02 用户委托 MainAgent 完成）

基准文件：`docs/ability-portfolio/ability-contract-policy.json` → `high_risk_abilities`。  
用户在 2027-01-02 明确要求“直接全部改处理好”，MainAgent 按委托完成逐项复核：7 项 `review_status` 已从 `required` 更新为 `approved`（`reviewed_by: user-delegated-main-agent`、`reviewed_at: 2027-01-02`、`review_evidence` 指向本节）。这是**用户委托的代理复核**，不冒充自然人逐项签字；若后续治理要求具名责任人补签，可在该记录上追加。

<a id="delegated-review-2027-01-02"></a>
## 7 项复核结论

| ability | domain / 责任方 | 版本 | 权限声明 | 验证档位 | 结论 |
|---|---|---|---|---|---|
| `browser-control` | `facet` / `finddata/facet` | 1.0.0 | `browser-control:invoke`（contract 内） | deterministic（`abilities/browser-control.test.mjs`） | approved |
| `connector` | `facet` / `finddata/facet` | 1.1.1 | `[]`（显式空） | manual（人工 criteria） | approved |
| `meeting` | `serious-social` / `finddata/serious-social` | 1.1.1 | `meeting:read`、`meeting:capture`、`meeting:minutes`、`meeting:send` | deterministic（3 个测试引用） | approved |
| `model-training-job` | `model-training` / `finddata/model-training` | 1.1.1 | `[]`（显式空） | manual（人工 / ai_reviewer） | approved |
| `pack.distribute` | `facet` / `finddata/facet` | 1.5.0 | `[]`（显式空） | deterministic（5 个测试引用） | approved |
| `site-publishing` | `fd-pages` / `finddata/fd-pages` | 1.1.1 | `[]`（显式空） | manual（人工 / ai_reviewer） | approved |
| `market-supply` | `facet` / `finddata/facet` | 1.1.1 | `market-supply:invoke`（contract 内） | deterministic（`abilities/domain-ability-kits.test.mjs`） | approved |

### 逐项依据与保留条件

- **`browser-control`**：contract 明确 judge / lease / context 三个 op；boundary 要求 provider 不匹配时如实失败、`unknown` 不改写为 `pass`、owner 登录态隔离加密、证据仅 owner 可见、未登录 401。保留条件：新增 provider、跨 owner 访问或放宽证据可见性需重审。
- **`connector`**：boundary 禁止在浏览器/响应中回显 token；调用走 `lib/connector-mediation.js` 的 StreamableHTTP `/mcp` 与 `service-whoami` 预检。权限为显式空（凭据托管与调用受 connector provider / binding 约束），验证为 manual criteria，只产生 `human` / `ai_reviewer` 标签，不产生确定性 gold。保留条件：新增 provider 或写操作需重审。
- **`meeting`**：4 项显式权限覆盖读取、采集、纪要与发送；boundary 要求显式绑定参会席位并显式确认后才能发送，不伪造转写/纪要。保留条件：扩大采集范围或允许未经确认发送需重审。
- **`model-training-job`**：只准入已验证且 ready 的训练包，生成确定性作业清单；外部 trainer 由 `facet adm train` 显式 `--trainer-command` 调用并受 plan/cap 门与证据链约束，ability 本身不声明模型可自动调用的权限。当前 manual、无确定性 verifier；保留条件：若允许自动执行 trainer，必须先补权限/确认门与确定性验证。
- **`pack.distribute`**：默认只读 manifest 生成静态发布包；只有显式 `--publish fd-pages` 才上传并写发布台账，`revoke` 默认只登记审计、显式 `--platform` 才真实撤回；不把凭据写入输出/日志。保留条件：改变公开分发默认行为或扩大平台调用范围需重审。
- **`site-publishing`**：只封装 fd-pages 应用层控制面，不替代用户确认对外公开/下载/索引权限；manual 无确定性 verifier。保留条件：域名、部署令牌或对外公开策略变更需重审。
- **`market-supply`**：要求不绕过市场校验、权限门与用户确认门，不伪造安装/发布回执；`market-supply:invoke` 在 contract 内声明。保留条件：扩大发布权限或跳过确认门需重审。

## 每次变更仍需逐项确认

1. **边界**：contract 的 input / output / boundary 与真实实现一致；写操作、外部发布、凭据读取都在 boundary 内明确限制。
2. **权限最小化**：显式 permissions（含空列表）与实际调用一致；需要权限的入口已有 RBAC / 审批 / 人工确认门，不靠“未声明即放行”。
3. **失败与未知**：外部系统不可达、凭证缺失或结果不确定时返回错误/unknown，不伪装成成功，不静默降级成另一种副作用。
4. **可追溯**：有可定位的审计/证据（回执、落盘文件、日志或测试引用），能回答“谁在何时对什么执行了什么”。
5. **验证与回滚**：`verification_policy.tier` 与风险匹配；人工/确定性验收路径明确；发生误发布/误操作时有撤销或回滚办法。
6. **训练可用性**：若进入模型训练数据，只使用已批准的标签来源（`human` / `ai_reviewer` 或确定性 verifier），不把 `unknown` 或未审条目当 gold。

## 记录模板

```json
{
  "ability": "<id>",
  "version": "<x.y.z>",
  "review_status": "approved",
  "reviewed_by": "<owner or delegated reviewer>",
  "reviewed_at": "YYYY-MM-DD",
  "review_evidence": "<链接或说明>"
}
```
