# Tasks

## 1. 基线

- [x] 1.1 在基于 `gitee/main` 的 worktree 动手。验证：HEAD 等于当前 `gitee/main`。
- [~] 1.2 复现：用一个含缺位成员的模板实例化，确认响应 `missing` 带 `{ref,title,kind}`，而向导只显示计数。把响应 JSON 与向导截图/输出写进 `evidence.md`。
      —— 需真机实例化复现旧读面；修后读面已由 `scripts/test-fleet-vacant-seats.mjs` 6/6 覆盖（@ `750a322a9`）。

## 2. 读面改造

- [x] 2.1 `FleetTemplateWizard.tsx`：把 `res.body.missing.length` 的单一计数改为逐项渲染——每项显示 `title`（岗位名）+ 按 `kind` 的成因/动作文案；计数保留为汇总行。
- [x] 2.2 `conflicts` 单独成组渲染，显示岗位名与占用方（服务端 `conflicts` 项已带占用信息）。
- [x] 2.3 `missing`/`conflicts` 都为空时不渲染空块。
- [x] 2.4 五语补键：`web/src/locales/{zh-CN,en,es,fr,ja}/common.json` 按 kind 加成因/动作；未知 kind 回退通用文案。验证：locale parity 闸。

## 3. 测试

- [x] 3.1 组件测：`missing:[{title:"行情岗",kind:"tool"},{title:"策略岗",kind:"pack-preset"}]` → 两条岗位名与各自动作出现；`conflicts` 成组。
- [x] 3.2 负例：两者为空 → 无空块。
- [x] 3.3 本机只跑受影响单文件；全量交 GitHub CI。

## 4. 验收

- [~] 4.1 真机：用一个含缺位成员的模板实例化，向导逐项列出空岗与动作；补上一个后重建，该项不再出现。写进 `evidence.md`。
      —— 需真机模板实例化；读面+动作文案由单测 6/6 覆盖（@ `750a322a9`），交 CI/真机。
- [~] 4.2 等一次含本变更的公开 CI run 报绿后再归档。
      —— 代码+单测绿 @ `750a322a9`；CI 全绿由后续公开 run 判。
