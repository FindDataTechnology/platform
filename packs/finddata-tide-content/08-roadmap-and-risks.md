# 08 · 路线图与风险台账

> 槽位：⑧ 路线图与风险台账 ｜ rev: 1 ｜ 更新：2026-12-28
> 依据：`marketing/brand-packs/finddata-tide/brand-pack.json`（finddata-tide@0.1.0）· `marketing/content-production-fleet/manifest.json`（v9）· `marketing/content-production-roles/manifest.json`（v8）· `SNAPSHOT_CONTRACT.md` / `ROLLUP_AND_TRIAGE.md` / `ONTOLOGY_CONSUMPTION.md`

## 路线图（以「可验收的里程碑」而不是日期承诺组织）

### M0 · 品牌包与契约基线（现状 v0.1.0，已达成但有缺口）
- 已完成：Brand Pack `finddata-tide@0.1.0` 落盘（JSON `status: approved`，用户 2026-12-27 确认开工）；色板 7 色 + 语气/禁用表述/CTA/免责 + 口播默认 101001 智瑜、备选 101013 智辉；13 条模板 4 条 `derived_from_user_confirmed_v4_style` 可用。
- 未完成：官方 Logo 源文件/安全区、FACET 正式对外定义、9 条 `to_build` 模板；`BRAND_PACK.md` / `brand-packs/README.md` 状态与 JSON 漂移（见 R-01 / R-02 / R-05）。

### M1 · 首条视频样板走通确认门与审片闸（下一步最近的里程碑）
- 交付：1 条 `video-promo` 方案包（定位卡 + 3 个 3 秒钩子候选经去品牌名测试 + 方案包 + 证据台账）+ 2–3 张风格样板帧 + ≥2 个口播试听（复杂产品再加 ≥15 秒 animatic 或 6 帧关键帧时间轴），停用户确认门；确认后制作 → 闸位 8 维打分 → `decide_event` → 用户拍板 → `distribution[]` 回写。
- 验收：07 的 H1 / H2 / H3 / H4 + 8 维闸逐项可解释。

### M2 · 补齐 9 个 `to_build` 模板并逐项确认
- 片头、片尾、Logo 动效、lower-third、数据卡、PPT 母版、landing hero、doc style、image template、article style（按 Brand Pack 模板清单实际状态推进），完成一项建一项并升 Brand Pack 版本、写 changelog。
- 验收：Brand Pack 模板状态从 4 derived / 9 to_build 向全可用推进；每次升版重新确认。

### M3 · 六类物料 playbook 全跑通 + 32 臂验收实测
- `video-promo / deck / landing-page / doc / visual-design / article` 各至少 1 条完整走完「选题 → 方案/样板 → 确认门 → 生产 → 审片 → 分发」；用 fleet 真实 `acceptance` 32 条（a1–a32）逐条对账，不用旧文档的 29 臂数字。
- 验收：07 G1–G8 全过 + manifest 恢复 registry 访问后跑 `--strict-allowtools` 把 degraded 关掉。

### M4 · 指标闭环与复盘常态化
- 归因位每个物料 24h 内落 `metrics_snapshots`（先校验再 rollup）；互动位全量 `reply_log` + 六类分类 + 审核队列；归因位出日报/复盘（`lessons` 30 天过期）。效果层只用 `platform_backend` 或 `authorized_export` 数据；缺失保持 null 不补零。
- 验收：任抽一条分发能从 `distribution[]` 追到快照与复盘；A1/A2/A5/A6/A7/A8/A9/A10 机器告警；A3/A4/A11 人工台账。

### M5 · 品牌治理与文档同步
- 统一 `BRAND_PACK.md`、`brand-packs/README.md` 与 JSON 真源（status / CTA / approval）；统一 `SNAPSHOT_CONTRACT.md` 的 29 臂为 32 臂；把 08 风险台账逐条关闭。

## 风险台账

| ID | 风险 | 级别 | 证据 / 现状 | 缓解与下一步 | 责任 / 复查 |
|---|---|---|---|---|---|
| R-01 | 官方 Logo 源文件/安全区、FACET 正式对外定义未取得 → 物料可能越界或编造 | 高 | Brand Pack 中 Logo 为 `未取得`；FACET 层级标 `status: 未取得`；BRAND_PACK.md §6 写官方 Logo 未取得 | 一律写「未取得：原因」+ 用已声明占位（Tide 文字字标 + 三波纹）并请用户确认；禁止伪装官方资产；向用户取官方文件 | 用户/品牌负责人；每次新物料前复核 |
| R-02 | Brand Pack 文档与 JSON 真源漂移 | 高 | JSON `status: approved`、`approval: 2026-12-27 确认开工`、`disclaimers.cta_status: approved`；`BRAND_PACK.md` 与 `brand-packs/README.md` 仍写「待用户确认」；`BRAND_PACK.md §6` 写 CTA 候选待确认 | 本包以 JSON 为机器真源并如实记风险；下一版同步两份文档并写 changelog；在同步前对外文案按已批准执行但注明以 JSON 为准 | 内容负责人；M5 |
| R-03 | acceptance 臂数文档滞后 | 中 | 真实 manifest `acceptance` 共 32 条（a1–a32）；`SNAPSHOT_CONTRACT.md` 写「共 29 臂」 | 验收以 manifest 32 条为准；更新 SNAPSHOT_CONTRACT 为 32 并标日期 | 工具/内容负责人；M3 |
| R-04 | manifest `allowTools` 未校验（registry pod 不可达） | 中 | 2026-12-28 实跑 fleet / roles 均 `degraded=true`：cheap-ts `ns=mcp-registry` pod 未取到；形状合法（skills 10 / mcp 2 / agents 7） | 如实记录 degraded，不宣称全部有效；恢复集群访问后跑 `--strict-allowtools`；期间用岗位 toolkits ∩ mcpTools ∩ allowTools 做运行时收窄复核 | 平台/运维；M3 |
| R-05 | 13 条模板仅 4 条可用，9 条 `to_build` 未建好被误当批准资产 | 中 | brand-pack.json `templates`：4 `derived_from_user_confirmed_v4_style` + 9 `to_build` | 按 M2 逐项建并确认；未建好前明确标 to_build；新物料只能复用 4 条 derived 或经确认的新增 | 设计/内容；M2 |
| R-06 | 泛化 AI 开场 / 定位跑偏 / 模板味 | 中 | 旧片钩子「AI 很会回答问题，但靠什么把事做完？」被列为禁用；Brand Pack 要求去品牌名测试 | 编导 3 个钩子候选全部过去品牌名测试后选 1；闸位定位闸 + 8 维审美闸；任一 <3 或均分 <3.5 打回；第 4 轮升级人工 | 编导/闸位；每条物料 |
| R-07 | 数据缺失被补 0 / 多口径混合 / 比例缺分母 | 高 | `SNAPSHOT_CONTRACT.md` 与 `ROLLUP_AND_TRIAGE.md` 已定 fail-closed：unavailable→null、incomplete→null、不混合汇总；v8 校验器前置拦截 | 跑 G1–G3 自测留证；真实快照入库前必过校验；违规整批退出 1 不产出 rollup；人工复核 incomplete 组 | 归因位/工具；M4 |
| R-08 | 尚无实盘投放快照与真实效果数字 | 中 | 本包 06 只有品牌包与 manifest 金样本；22 项指标自测全部是工具自测臂，不是真实投放表现 | 不编造数字；M1/M3 产生真实分发后 24h 内补快照；复盘只引用有来源的数据与 caliber | 归因位；M4 |
| R-09 | 岗位工具越权（如闸位拿到 submit_event）或消费令牌泄漏 | 高 | roles v8 toolkits 4 个（ledger-read / ledger-write / ledger-decide / vaas-produce）；令牌明文只允许 `~/.facet/secrets/`（700/600），manifest 用 sha256 | 运行时工具面取交集只收窄；闸位只有 query_events + decide_event；禁止明文写仓库/pack/日志；异常即记 gate_violations / 越闸 | 平台/岗位；每次岗位改动 |
| R-10 | 多物料多模板长期维护成本、版本回退困难 | 中 | 13 模板 / 六类 playbook / 七岗与 22 指标横跨多个源文件；只靠人工同步易漂移 | 所有真源文本化（YAML/LikeC4/Markdown/JSON），PNG/HTML 仅可重建视图；改内容走「改真源 → rev+1 + changeNote → render-views → check-pack → build-review」；Brand Pack 版本化 + changelog | 内容负责人；持续 |

## 明确不做 / 本期边界
- 不编造投放效果数字、不替用户拍板「用户确认门」与「最终分发」；不把占位资产生成「官方 Logo」；不擅自修改源仓库的 Brand Pack 文档与 manifest（只如实报风险）。
- 不把截图/PNG 当唯一真源：无视觉能力的模型、Git diff 与跨版本变更都必须读文本真源。

## 下一轮直接复跑命令（按顺序）
```bash
# 1) 指标契约与金样本（marketing 源仓库）
python3 tooling/validate_content_production_snapshots.py --self-test
python3 tooling/query_content_production_ontology.py --self-test
python3 tooling/rollup_content_production_snapshots.py --self-test
python3 tooling/check_content_production_ontology.py
python3 tooling/validate_manifest.py marketing/content-production-fleet/manifest.json
python3 tooling/validate_manifest.py marketing/content-production-roles/manifest.json
# 2) 金样本重提（planning-packs 工作区根）
python3 packs/finddata-tide-content/06-golden-samples/extract-content-golden.py
# 3) 视图与评审页
node render-views.mjs packs/finddata-tide-content
node build-review.mjs packs/finddata-tide-content
node check-pack.mjs packs/finddata-tide-content
```