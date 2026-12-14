# Design

## Context

生产 e2e（2026-11-28）发现：用「柏讯 · 投研交易舱」建队，提示「1 个岗位因目标缺位降生为空岗」，那个岗是风控官，target 为 `{"kind":"existing-persona","id":"{{RISK_PERSONA}}"}`。

排查后发现有**两套占位符语法**，只有一套有解析器：

| 语法 | 解析器 | 用在哪 |
|---|---|---|
| `${name}` | `server/fleet-template.js` 的 `PLACEHOLDER_RE`，经 `resolveFleetTemplateParams` 在建队期替换 | 各模板的 cron 参数 |
| `{{NAME}}` | **无** | 4 个模板的 7 处 persona/cluster 引用 |

## Decisions

### 1. 不把 existing-persona 判成「必须是本包 agents」

最初的实现是「所有 target kind 都核对本包 `agents[]`」，一跑就抓出 `company-fleet` 的 4 个占位符报红。查 `fleet-provisioner.js` 才发现：`existing-persona` 解析的是 `resolveExisting({kind:"persona"})`，**指向运行时 catalog**，不是包内角色。

`company-fleet` 的模板描述自己也写明：「pack 自带 agents 上限 3，故助理为 existing-persona 引用岗」。要求它命中本包 agents 等于禁止一种被文档化的用法。

所以规则收窄到**只查占位符有没有解析器**。

### 2. 双花括号一律改用 `${param}` + 声明 params

`resolveFleetTemplateParams` 已经接在建队路径上（`fleet-provisioner.js:48`），只是没有任何模板声明 `params`，所以它一直在空转。把 `{{X}}` 改写成 `${x}` 并补 `fleet.params` 之后，参数系统立刻生效——这是**接线**，不是新功能。

`required: false`：这些岗的语义是「可以不填，装出来是空岗等后补」，与模板描述一致。

### 3. 两个模板的 cron 参数是**既有缺陷**，顺手补上

改写后暴露：`company-fleet` 与 `content-factory-fleet` 里有 6 个 `${xxxCron}` 引用，但 `fleet.params` 里一个都没声明。也就是说**这两个模板的建队路径本来就是坏的**（`parseFleetTemplate` 直接拒收）。补了带 `default` 的声明，取值沿用模板原本的 cron 字面值。

## Risks

- `company-fleet` / `content-factory-fleet` 的 cron 默认值是我按「同类模板的常见时段」填的（`0 9 * * 1-5`），不是从原模板恢复的——那两个模板原本就没有值。若运营有既定时段，需要覆盖。
- `service-desk-fleet` 仍有 `fleet.orchestration: edges[1].from must be an external source name` 的解析错误，基线复现确认**与本改动无关**，未修。

## Open Questions

- 建队 UI 是否需要展示 `fleet.params` 让买家填？后端已支持传参，但前端没有表单。本期不做。
