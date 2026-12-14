# b7 产品验收：serious-text 蓝图试点（三轮对话闭环）

verdict: pass
来源：b7（产品/验收面）对 tide proposer lane 产出的 `product-blueprints/serious-text.yaml` 的三轮质量对话（R1 自审 → R2 修订 → R3 收口）与独立复跑机检。
本文件是 2.1（review 卡）/3.1（verify 卡）的证据输入；`2026-12-12-six-criteria-review.md` 仍由审核岗自己交卷。

## 一、机检（b7 本机复跑，非转述）

```
$ node scripts/check-product-blueprint.mjs --strict
product-blueprints/serious-text.yaml: OK — 6 story(ies), version 2
（全目录 6 份全 OK）  rc=0

$ node scripts/check-product-blueprint.mjs changes --strict
rc=0，grep -c "^ERROR" = 0
（此前 8 条 RELATION_ONE_SIDED 已随 4 个归档 proposal 的 stories: 声明收口）
```

## 二、六判据逐条

1. **strict 过**：✔（serious-text v2；version 1→2 有 history 记录）
2. **so_that 用户语言**：✔ 6/6（如「不为用不到的套件付费」「换个入口不用换心智模型」——用户视角价值，非功能复述）
3. **uses.domains 真实 id**：✔（`serious-text`，domains.json 真实条目）
4. **out_of_scope 诚实非空**：✔（含本轮补的跨 owner 代管边界）
5. **现状断言可复现**：✔ 最大增值点——首稿 10 条软断言经产方自审 + b7 抽验修正：
   - `article` 结构无条级 stable_id，顶层 provenance 是条所在 chunk 的（`fd-legal-search-mcp/.../tools_law.py:540-549`、`:235-247`）→ 已改 chunk 级语义
   - `ensure_provenance` 是整批 fail-fast 抛 AssertionError，非逐条过滤（`provenance.py:26-36`）→ 判据已改
   - web 面（fd-lex）无检索 UI 实现（README 自述不 host 检索）→ `us-st-three-faces` 降 draft
   - legal 垂域无「行政处罚法条款」等预设（fd-text-core presets 无 legal vertical）→ `us-st-presets` 降 draft
   - domains.json 的 solves evidence_status=stale（88 天）→ 未把登记时间当当前可用性证据
6. **先审后补**：✔ 产方自审 10 条 + 自纠 r-ops 角色矛盾（收单 owner，理由「不给不存在的能力写验收」），b7 抽验 3 条全部属实。

## 三、对话发现清单（技能素材，已入档 b758b456f / ee16b134d）

- 「出稿→自审一轮→修订→再机检」应固化为蓝图产出的标准回合结构（自审发现量 > 外部抽验）
- `links.changes` 是跨文件双写（蓝图挂指针 + change 侧写 stories:），白名单必须含对侧文件，否则 RELATION_ONE_SIDED
- 「workspace 绝对路径泄漏」族四实证（file_whitelist / 测试导入 / 测试数据×2）已另案收编

## 四、收编确认

试点交付物（serious-text v2 + 4 归档 stories 行）已经 0eee5de40 → 853efe50e 合入 main；本 verdict 针对该已合并版本，b7 在 main 树复跑双机检一致。
