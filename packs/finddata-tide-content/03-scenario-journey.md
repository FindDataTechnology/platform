# 03 · 场景旅程（Scenario Journey）

> 槽位：③ 场景旅程 ｜ rev: 1 ｜ 更新：2026-12-28
> 依据：`marketing/brand-packs/finddata-tide/brand-pack.json`、`content-production-fleet/{cast,manifest}.json` v9、`content-production-roles/{cast,manifest}.json` v8、`SNAPSHOT_CONTRACT.md`、`ROLLUP_AND_TRIAGE.md`

## 角色速记

| 角色 | 在链路里做什么 | 错峰（Asia/Shanghai） |
|---|---|---|
| 用户 / 业务方 | 过确认门（内容 / 品牌资产与风格 / 物料样板）；最终分发拍板；接收交付 | 人工节点（不按 cron） |
| 归因位 `content-analyst` | 拉数据快照 → 按 22 项指标本体写 `metrics_snapshots` → 校验/汇总 → 复盘 lessons（30 天过期） | 07:00 |
| 选题位 `content-scout` | 带 `source_evidence` 立选题卡，标建议物料 playbook | 08:30 |
| 编导位 `content-writer` | 绑定 Brand Pack、写定位卡 + 3 个钩子候选 + 方案包与对应样板，停在确认门 | 09:15 |
| 制作位 `content-producer` | 确认门通过后按 playbook 生产，记 `brandPack` + `assetManifest` + QC，不自审自放 | 10:00 |
| 闸位 `content-reviewer` | 唯一放行门：方案/品牌资产门 → 定位闸 → 红线/事实/质量/适配/证据链 → 8 维审美创意；`decide_event` 裁决 | 10:45 |
| 分发位 `content-publisher` | 只对 `review.passed` 且用户拍板的成品出交付清单并分发，回写 `distribution[]` | 11:30 |
| 互动位 `content-engager` | 评论/反馈六类分类；咨询/纠错出草稿进审核队列；全量写 `reply_log` | 13:00、19:00 |

## 主场景 S1：一条 Tide 视频从信号到分发（happy path）

**触发**：选题位读到一条真实客户反馈（附评论 id、时间、原文），决定立项「Tide 企业级 Multi-Harness × BDD」竖屏宣传片（video-promo）。

| 步 | 动作 | 产出 | 异常分支 |
|---|---|---|---|
| 1 | 选题位立选题卡：受众（技术团队/研发组织）、单一主张、旧方案、差异点、为何是现在、建议 `video-promo`；`source_evidence` 至少 1 条一手来源 | 选题卡（含出处与时间） | 无证据 → 不立题，不计入 `topics_picked`（S2）；取不到写「未取得：原因」 |
| 2 | 编导位绑定 `brandPack: finddata-tide@0.1.0`，列 `reusedAssets[]` / `newAssets[]`，写领域定位卡（品牌/产品层级、受众、旧方案、单一主张、≤4 支柱+证据、禁用表述）与 3 个 3 秒钩子候选（去品牌名测试后选 1） | 方案包 + 定位卡 + 3 钩子候选 + 证据台账 + 资产清单 | 缺 Brand Pack → 先交最小 v0.1 给用户确认；官方 Logo/FACET 定义未取得 → 写「未取得：原因」用已声明字标占位（S3） |
| 3 | 编导交对应样板：2–3 张风格样板帧 + ≥2 个 `vaas-wanxing` 口播试听（`101001` 智瑜为默认，`101013` 智辉备选）；复杂产品另交 ≥15 秒 animatic 或 6 帧关键帧时间轴 | 样板包（视频） | 样板缺项/时长不足 → 停在编导位，不得送确认门（S5） |
| 4 | 编导停在确认门，向用户逐项展示：内容 / 品牌资产与风格 / 物料样板 | 待用户确认记录 | 用户未确认 → 制作位不得启动（S5：blocked） |
| 5 | 用户确认三件套 → 放行制作 | 确认记录 + 放行单（Brand Pack 版本/方案版本/样板版本） | 用户改意见 → 退回编导修订后重新确认 |
| 6 | 制作位核验确认门；按 `video-promo` playbook 用 `vaas-wanxing` 渲染，按实测配音时长倒排镜头；产出成品、`assetManifest` 与 QC（品牌一致/首 3 秒/手机可读/静音主线/animatic 一致） | 成品 + `brandPack` 版本 + `assetManifest` + QC | 渲染失败/超时 → 记异常，不自审通过，不带病送审（S6） |
| 7 | 闸位送审：先核方案/品牌资产门，再审定位闸 → 红线/事实/质量/适配/证据链 → 8 维审美/创意逐项 1–5 分；通过 `decide_event` 提交 `accepted` | 审片结论（accepted）+ 评分依据（时间码/页码/样张） | 任一维 <3 或均分 <3.5 / 缺 Brand Pack / 泛化开场 → `rejected` 打回（S4）；同一成品第 4 轮打回 → `escalated` 升级人工 |
| 8 | 用户最终拍板 → 分发位出交付/发布清单（注明 Brand Pack 版本与复用资产）并按渠道交付，回写 `distribution[]` 与链接 | 分发记录 + 链接 + 交付清单 | 未经用户拍板 → 不得发布；未回写 `distribution[]` → 触发外部审计项 A4，不计入闭环 |
| 9 | 归因位 24h 内拉取平台后台/授权导出数据，按 22 项指标本体写快照（效果层带 caliber 与分子分母，按本体舍入）→ v8 校验 → rollup → 日报/复盘；互动位拉评论做六类分类 | `metrics_snapshots` + rollup 报告 + `lessons` + `reply_log` | 数据取不到 → `availability: unavailable`、`value:null`、`missing_reason:"未取得：原因"`；部分可得 → rollup `incomplete` 且 `value:null`，不补零（S6） |

## 失败场景 S2：无证据选题 / 拿「未取得」凑数（blocked）

**触发**：选题位想追一个热点，但没有一手来源（评论/热榜/事件信号/业务反馈）。

- 正确：选题卡写「未取得：<原因分类>」，**不计入 `topics_picked`**；取不到就要说明原因，不能用「未取得」刷数量（manifest a14 反例）。
- 错误：缺 `source_evidence` 仍计入 `topics_picked` → 判不绿。
- 回退：等有真实来源再立项，或转内部草稿不进入对外流程。

## 失败场景 S3：品牌/资产越界（红线打回）

**触发**：编导写的开场钩子用了旧片句「AI 很会回答问题，但靠什么把事做完？」；或文案把 Tide 说成 FACET 全部；或引用「全球第一」、无来源客户案例/性能倍率；或无官方 Logo 却编造一个「官方 Logo」。

- 结果：**直接打回**（红线/定位闸不通过；缺 Brand Pack 或泛化 AI 开场即打回）。
- 正确做法：
  - 保留层级：寻数科技 / FindData → FACET（正式对外定义未取得，不得把 Tide 等同于 FACET 全部）→ Tide（企业级 Multi-Harness × BDD）；
  - 禁用表述清单逐条规避；「全球一流」不得升级为「全球第一」；
  - 官方 Logo 源文件与安全区未取得 → 用已声明占位（Tide 文字字标 + 三波纹/三条水平波形线）并请用户确认，不伪装成官方资产；
  - 9 个 `to_build` 模板（片头/片尾/lower-third/数据卡/PPT 母版/首屏/文档样式/图片模板/文章版式）未建好前不得当作已批准资产使用。

## 失败场景 S4：审美/创意闸不通过（打回 → 第 4 轮升级）

**触发**：视频送审后，8 维审美/创意评分中「钩子强度与前三秒信息密度」得 2 分（<3），或 8 维平均分 3.2（<3.5）；或画面/字幕出现孤字、超框、压主体、模板味重。

- 闸位动作：必须逐项 1–5 分并给证据（时间码/位置 + 改法），走 `decide_event` 提交 `rejected`；**不得用文件/口头结论代替 `decide_event`**。
- 制作/编导动作：按打回意见修订，重新送审；同一成品第 4 轮打回或 `gate_escalations ≥ 1` → `escalated` 升级人工，不再循环。
- 失败模式（反例）：闸位没有 `decide_event` 放行，分发位却已出交付/发布记录 → 判不绿（manifest a12）。

## 失败场景 S5：确认门被绕过（blocked：生产前停住）

**触发**：制作位收到「先做一版看看」的口头指令，但方案包没有 Brand Pack 绑定或缺少对应样板，用户也没有确认三件套。

- 必须：停在确认门（`production_status=planned` 或退回），**不进入制作**；
- 若已开产：视为越闸，`gate_violations` 记录违规；制作位不得自审自放；
- 正确顺序：缺 Brand Pack 先交最小 Brand Pack v0.1 → 随方案/样板一起交用户确认 → 确认后放行。

## 失败场景 S6：指标数据不可得 / 口径混乱（fail-closed，不补零）

**触发**：归因位拿不到平台后台转化数据；或仅有两个渠道的混合转化率，却想直接平均；或快照缺少 `caliber` / 分母。

- 取不到：`availability: "unavailable"`、`value: null`、`missing_reason: "未取得：<原因>"`，且不带 `numerator` / `denominator` / `platform_raw`；**不得补 0**。
- 部分可得的组：rollup 输出 `status: "incomplete"`、`value: null`，不输出 partial 数值。
- 多口径混合：同组多个不同 `caliber` → `status: "incomplete"`、`value: null`，不混合汇总。
- 快照本身不合规（未知指标、来源被排除、比例算不平/舍入位数错、效果层缺 caliber、未取得带数字）：v8 校验器整批退出 1，**不产出任何 rollup**；先修数据，不改分母凑平。
- 效果层（`material_views` / `engagement_rate` / `conversion_rate`）只允许 `platform_backend` 或 `authorized_export`；`demo:*` / `seed:*` / `estimated:*` / `placeholder:*` 全层排除。

## 失败场景 S7：互动越权 / 工具面越界（审核队列拦截）

**触发**：互动位看到一条负面评论；或闸位试图调用 `submit_event` 自己写事件；或某岗想用未授权工具。

- 互动位：负面/垃圾只记录不回复；咨询/纠错出回复草稿进审核队列，**审核队列通过前不得发出**；高意向标 `lead`；全量写 `reply_log` 且可追溯到原评论 id 与六类分类（咨询/意向/纠错/负面/垃圾/其他）；不刷量、不引战、不索隐私。
- 工具面：每岗运行时可见工具面 = 岗位绑定 `toolkits` ∩ 本岗 `resources.mcpTools` ∩ 包级 `allowTools`，只收窄不扩张；**闸位只有 `query_events` + `decide_event`（没有 `submit_event`）**，制作位拿全量制作工具（`vaas-wanxing` 15 件 + 账本读写）。
- 失败模式：某岗出现声明外工具即可见/可调用 → 视为越闸（manifest a15）。

## 关键口径（写代码 / 写物料前先看 05）

- Brand Pack 版本绑定：方案包写 `brandPack: finddata-tide@0.1.0`，列 `reusedAssets[]` 与 `newAssets[]`；被引用后不得原地静默修改，改内容升版本并留 changelog。
- 状态机：`production_status` 4 阶段（`topic_grounded → planned → confirmed → produced`）；`material_status` 4 结果（`accepted / rejected / escalated / distributed`）。
- 闸位裁决只认 `decide_event` 的 `accepted` / `rejected`；`gate_escalations ≥ 1` 机器判 high。
- 六类物料 playbook 固定为：`video-promo` / `deck` / `landing-page` / `doc` / `visual-design` / `article`。