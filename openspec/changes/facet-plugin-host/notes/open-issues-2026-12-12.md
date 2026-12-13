# facet-plugin-host 的两个未决项（open issues）— 2026-12-12

> 这两条此前在 `tasks.md` 3.3 / 4.1 里写成「已记入蓝图 `open_issues`」——**事实不成立**：
> `product-blueprints/facet-core.yaml` 从来没有 `open_issues` 段
> （`git log -S open_issues -- product-blueprints/facet-core.yaml` 零提交）。
> 蓝图头部写着「agent 提议进提案箱，人确认后才写入。人确认是唯一写门」，所以实施岗不
> 自行往蓝图加段；未决项登记在本文件，评审者按此追。

## 1. ac-oct-2 判据是词面判据，会误伤同形异义

- **现状**：判据是 `git grep -nE 'hosted|isCloud|PAAS_MODE'` 的作用域版
  （`test/facet-plugin-host.test.mjs::scopedHostTokenHits`）。词面会把功能名
  （`hosted session`）、文案（`self-hosted`）、按声明值校验的字段（`stance === "hosted"`）
  一并算命中。
- **当前处理**：蓝图 `allowlist` 逐行分类（doc-comment / wire-field / error-message /
  declared-value-check），作用域内**新增**未分类命中即红；allowlist 每条的原文必须还在原处
  （防陈旧）。现有 22 条全部为 ③ 同形异义，0 条功能分支。
- **缺口**：判据没有语义层，只能靠人逐条分类。要让「功能级宿主分支」自动可判，需要
  结构化标注（分支点注释标记）而不是词面 grep——判据改法本身要新的 change。

## 2. exec-local 只接管宿主手里的 harness registry，接不到 hosted 车道

- **现状**：`facet/index.js` 把 `createHarnessRegistry` 交给插件宿主，exec 插件注册进的是
  这一个（`facet/plugin-host.js::activate` 的 `registerAdapter` 支路）。
- **缺口**：`facet/session-routes.js` **自己 new 了一个** harness registry（它收的是 harness
  名字），hosted 车道的适配器选择不走宿主那份。所以「装 exec-local 就让 hosted 车道用本机
  spawn」目前不成立——要改 `facet/session-routes.js` 才接通，该文件不在本 change 的改动面
  （跨簇，需另立任务）。
- **影响面**：本 change 的 4.1 只宣称「装进 kernel harness registry 并可跑一轮」，
  没有宣称接管 hosted 车道；spec 的「执行适配器即插件」在宿主自有的 registry 内成立。
