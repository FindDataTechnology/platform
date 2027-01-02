# 01 · 项目一页纸

> 槽位：① 项目一页纸 ｜ rev: 1 ｜ 更新：2026-12-28 ｜ 状态：draft
> 领域 `commitment-market`（承诺市场（求职/招聘 · 双边可裁） · 千面（FACET） Facet）｜ 项目 `facet-commitment-market` ｜ canonical domain `commitment-market`
> 产品蓝图 `sources/product-blueprints/commitment-market.yaml`（v2, 2026-12-15）｜ 目录快照 `sources/domains.json#commitment-market`（2026-12-26T21:35:20+00:00）

## 一句话定位
**承诺市场 · 双边可裁招聘**：承诺市场是「可裁承诺」的交易基础设施：需求方把岗位立成承诺（交付/拒收、判据及版本、期限、在险额）， 供给方带可复跑证据竞契，非执行者按冻结判据裁决；竞价有证据门槛、组合有风险预算、裁决有异议通道， 每一环都留下可复核的凭证，而不是口头自述和一次终局。

- 目录定位：把岗位打包变成可裁承诺：边界、判据、期限与在险额写进一份可复跑的凭证
- 差异化：把岗位打包变成可裁承诺：判据冻结、执行者不自证、通过会过期——卖的是可复跑的凭证，不是招聘软件。

## 为什么做（Problem）
承诺市场把招聘从「不可复核的判断」变成「可复跑的凭证」，但市场层还缺三块： 竞价没有证据门槛（简历自述可以冒充证据，需求方无法按同一判据横向比较）； 需求方没有组合层面的在险额预算（同时立多份承诺时，叠加的赔付风险不可见）； 裁决没有异议通道（一次裁决即终局，错误结论无法纠正）。 缺了这三块，凭证只能证明「有人这么判过」，撑不起真实交易。

- 目录口径：招聘把岗位打包、简历自述和面试口头证明拼成一次不可复核的判断：没有冻结判据，没有期限与在险额，执行者自己给自己作证，就算通过了也无法复跑。

## 给谁做（Roles）
| 角色 | 想要什么 |
|---|---|
| 需求方（立契人：招聘方/发包方） | 把岗位立成可裁承诺，在组合层面看清在险额与期限，按同一判据比较竞价并拍板 |
| 供给方（竞契人：个人或团队） | 用可复跑的证据竞一份承诺，让能力被按判据衡量，而不是被简历关键词筛掉 |
| 裁决者（非执行者） | 按冻结判据裁决与复跑，遇到异议时由另一位裁决者复核，结论可追溯、可纠正 |

- 适合：需要可核履约凭证的招聘方与候选人；要按判据复跑裁定的第三方或仲裁者
- 不适合：想要岗位列表、简历筛选或 ATS 一体机的人；期待平台代赔、兜底或保证录用的人

## 做成什么样（Outcomes）

### 产品蓝图判据

- **O1** 承诺四件齐备（交付/拒收、判据及版本、期限、在险额），裁决由非执行者按冻结判据给出三态（pass/fail/undecidable），判据升版或到期即标陈旧
- **O2** 竞价有证据门槛：竞价书与承诺 id、判据版本绑定，每条判据至少一条可复跑证据；引用陈旧裁决的证据不被计入
- **O3** 需求方的承诺组合有在险额预算与期限视图，超预算发布必须显式追加授权并留痕；未裁决承诺不得抵扣预算
- **O4** 对裁决的异议走二次裁决（未参与首次裁决的裁决者、同一冻结判据），结论不一致时进入三人合议，最终结论与分歧全部留痕

### 目录口径

- 一份承诺写清交付与拒收、判据及其版本、期限与在险额
- 裁决由非执行者按冻结判据给出，分通过/失败/无法判定三态，且会标陈旧
- 雇主事实按主体检索：争议文书按标题/案由检索并标注语料缺口，零命中不等于无争议；社平工资两口径（城镇单位 / 在岗职工）分列

## 边界（Out of scope）

- 不做岗位列表站，也不做简历解析、简历匹配或 ATS 内嵌
- 平台不代赔、不做无限责任，也不保证录用
- 试作必须写清范围、付费与同意三件套
- 不做岗位列表站、简历解析/匹配或 ATS 一体机——求职者工具（投递/跟进/简历）归 career.yaml 的用户层产品
- 不代赔、不做无限责任、不保证录用；在险额只做风险可见与凭证约束，不等于平台兜底
- 不替需求方定判据或在险额，不替供给方编造证据；拍板与举证都必须由人作答

## 关键假设与数字

| 项 | 值 |
|---|---|
| canonical 领域 / 条线 | `commitment-market` · 千面 Facet（`facet`） |
| 可见性 / 状态 / 访问 | public / surface-only / public |
| 入口 | 承诺市场 · 需求方（facet_pack · https://facet.finddatatech.cloud/#/packs/sZCzVC4Jg6NOdg5JfdPFdQ） |
| 蓝图版本 / 更新 | v2 / 2026-12-15（product-blueprint/v1） |
| 蓝图 outcomes / roles / 用户故事 | 4 / 3 / 3 |
| 目录能力面 / included | faces 0（—） · packs 5 / MCP 7 |
| 目录 solves 证据 | 3 条（stale 0 条） |
| status.last_verified | 未记录 |
| demo 输入 | 目录未提供 demo.prompt（须如实标注） |

**关键假设**：本素材包冻结 `sources/domains.json`（快照）与产品蓝图快照，用于人机同读的规划与验收依据；线上实时状态、凭据与入口可用性以源服务实测为准，不把本包当作线上回执。

## 人机同读约定

- **Agent 读**：`index.yaml` → 01/02/03/04/05/06/07/08 的 canonical 文本；路由只看 `index.yaml` 的 `summary/readIf`。
- **人读**：`00-pack-review.html`（单页评审页，含可缩放交付图/能力图）；图/HTML 均由源重建，不可当唯一真源。
- **变更**：改源 → 槽位 rev+1 并登记 `revHistory` → `render-views.mjs` → `check-pack.mjs` → `build-review.mjs`。

## 真源与复跑

```bash
python3 tools/extract_domain_sources.py --check
python3 packs/facet-commitment-market/06-golden-samples/verify-golden.py
node render-views.mjs packs/facet-commitment-market
node build-review.mjs packs/facet-commitment-market
node check-pack.mjs packs/facet-commitment-market
```

来源：`sources/domains.json#commitment-market` · `sources/product-blueprints/commitment-market.yaml`（v2）· sha256 见 `06-golden-samples/source-index.json`。
