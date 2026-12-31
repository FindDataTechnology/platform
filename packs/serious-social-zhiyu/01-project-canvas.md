# 01 · 项目一页纸

> 槽位：① 项目一页纸 ｜ rev: 1 ｜ 更新：2026-12-28 ｜ 状态：draft
> 领域 `serious-social`（严肃社交（智语） · 识律 Lex）｜ 项目 `serious-social-zhiyu` ｜ canonical domain `serious-social`
> 产品蓝图 `sources/product-blueprints/serious-social.yaml`（v9, 2026-12-16）｜ 目录快照 `sources/domains.json#serious-social`（2026-12-26T21:35:20+00:00）

## 一句话定位
**严肃社交 · 智语（同场分身）**：严肃场合里，人和自己的智能体分身坐在同一张桌子边说话：语音会议、IM 群、网站 接待都是同一场对话的不同入口；分身带着你的授权与上下文在场，谁说的、对谁说的、 有没重复，全程可判。

- 目录定位：和你的智能体分身同场开会说话
- 差异化：唯一把「人与自己的智能体分身同场」做成产品形态的空间：语音会议、四平台 IM 桥、网站嵌入访客席位都是同一场对话的入口。

## 为什么做（Problem）
智能体要么在封闭的聊天框里，要么只能替人跑腿——「和我一起在场」这件事没有产品 形态。会议要它旁听记要、群聊要它替你接话、网站接待要它先应门，可这些场景各用 一套系统，分身的话在不同渠道重复、丢失或串台；更没有一处能判定「此刻它是否在 场、以谁的授权说话」。

- 目录口径：智能体要么关在聊天框里，要么只能替人跑腿——「和我一起在场」没有产品形态：会议要它旁听、群聊要它接话、网站接待要它应门，各用一套系统，分身的话重复、丢失或串台。

## 给谁做（Roles）
| 角色 | 想要什么 |
|---|---|
| 场主（发起人或组织者） | 让我的分身和我一起在场做事，不用切来切去 |
| 访客（经 embed/join 链接进门，无平台账号） | 不注册就能先和对方的分身说上话 |
| 智能体分身（场主授权、以其身份在场） | 我以场主的授权在场，说话有据、发言可溯 |

- 适合：需要人与智能体同场开会的团队；需要在 IM 群或网站接待里让分身代为在场的人；需要该领域结果而非通用聊天的人
- 不适合：只需要通用聊天的人；要求平台替代专业判断的人

## 做成什么样（Outcomes）

### 产品蓝图判据

- **oc-zhiyu-coattend** 人和自己的智能体分身能同处一个语音/会议空间，双方发言可分、可回溯
- **oc-zhiyu-im-bridge** 同一场对话可延伸到四平台 IM 群（WeCom/Feishu/Telegram/微信公众号），消息去重不串台
- **oc-zhiyu-guest-lane** 网站嵌入的访客席位不登录也能进门，权限止于该场的声明范围
- **oc-zhiyu-presence** 「分身此刻是否在场、以谁的授权说话」有单一读面可判

### 目录口径

- 人和自己的智能体分身同处一个语音/会议空间，双方发言可分、可回溯
- 同一场对话可延伸到四平台 IM 群，消息去重不串台
- 网站嵌入访客席位不登录也能进门，权限止于本场

## 边界（Out of scope）

- 智能体分身的话由模型生成，不是本人事实陈述；重要决定需本人确认
- 能力边界以实际返回与凭据为准
- 在线情感打分服务与评分页面（sentiment-analysis 域）
- 永忆的记忆持久化与检索（yongyi-memory 域）
- WhatsApp/Slack 等未实现渠道的桥（当前只有 WeCom/Feishu/Telegram/微信公众号）
- 不做「批量情感评分」——那是 sentiment-analysis 域（fd-sentiment MCP），本域不承接

## 关键假设与数字

| 项 | 值 |
|---|---|
| canonical 领域 / 条线 | `serious-social` · 识律 Lex（`lex`） |
| 可见性 / 状态 / 访问 | public / surface-only / public |
| 入口 | 智语（web · https://zhiyu.finddatatech.cloud/） |
| 蓝图版本 / 更新 | v9 / 2026-12-16（product-blueprint/v1） |
| 蓝图 outcomes / roles / 用户故事 | 4 / 3 / 7 |
| 目录能力面 / included | faces 1（web） · 目录未登记 packs/skills/MCP（能力面以蓝图与入口为准） |
| 目录 solves 证据 | 1 条（stale 0 条） |
| status.last_verified | 2026-12-26 |
| demo 输入 | 有 prompt |

**关键假设**：本素材包冻结 `sources/domains.json`（快照）与产品蓝图快照，用于人机同读的规划与验收依据；线上实时状态、凭据与入口可用性以源服务实测为准，不把本包当作线上回执。

## 人机同读约定

- **Agent 读**：`index.yaml` → 01/02/03/04/05/06/07/08 的 canonical 文本；路由只看 `index.yaml` 的 `summary/readIf`。
- **人读**：`00-pack-review.html`（单页评审页，含可缩放交付图/能力图）；图/HTML 均由源重建，不可当唯一真源。
- **变更**：改源 → 槽位 rev+1 并登记 `revHistory` → `render-views.mjs` → `check-pack.mjs` → `build-review.mjs`。

## 真源与复跑

```bash
python3 tools/extract_domain_sources.py --check
python3 packs/serious-social-zhiyu/06-golden-samples/verify-golden.py
node render-views.mjs packs/serious-social-zhiyu
node build-review.mjs packs/serious-social-zhiyu
node check-pack.mjs packs/serious-social-zhiyu
```

来源：`sources/domains.json#serious-social` · `sources/product-blueprints/serious-social.yaml`（v9）· sha256 见 `06-golden-samples/source-index.json`。
