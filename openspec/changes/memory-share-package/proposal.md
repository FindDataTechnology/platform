---
stories: [S-ms-share-package, S-ms-receipt, S-ms-expiry-revoke, S-ms-external-marking, S-ms-share-audit]
---

# memory-share-package — 可寻址的分享包：送达、期限、撤回、外发标记、单一审计

## Stories

- `S-ms-share-package` — 选一段记忆或知识，连同来源一起打成一个可寻址的分享包（本 change 的主故事）
- `S-ms-receipt` — 每个分享包都有送达与查看回执，未打开不得默认为已读
- `S-ms-expiry-revoke` — 分享设期限，期限前可随时撤回，撤回后立即失效
- `S-ms-external-marking` — 只有被标记为可外发的结论才能进入对外分享包
- `S-ms-share-audit` — 创建/送达/查看/过期/撤回只有一份只增不改的可回放记录

## 为什么

体系里「记得住」已经成形：永忆有分区与 `share_grants`（reader_root 粒度的读授权）、
知库有审核与发布、跨 harness 有传递。智语也有在场与访客链接（`/zhiyu/join/:token`）。
但**「把一段结论主动交给具体的人并知道对方收到了」**这一步还是真空：

- 永忆的 grant 只回答「某个 reader 根能不能读」，不产出一个**可寻址的包**
  （没有包 id、没有内含来源、没有生成时间快照）。原页更新后，读者看到的是新内容，
  无法区分「当时发给他的那一版」与「现在这一版」。
- 智语的访客令牌有 `revoked_at` 但**没有 `expires_at`**（`zy_widget_tokens` 表无该列）：
  发出去的入场链接只能手动吊销，不能设期限自然失效。也没有「谁打开了」的回执 ——
  直播间实测里线索只落本地 `hall-leads.jsonl`，发送方永远不知道对方看没看。
- 对外材料靠人工把关哪句能说（`promotion-narrative-master-v0.4.md` 的引用全靠人读），
  没有「这段结论被标记为可外发」的机器判定。

`product-blueprints/memory-sharing.yaml` 的六条故事就是这个真空；本 change 落地其中五条
（`S-ms-scene-projection` 依赖按身份投影，留给后续 change，见下）。

## 做什么

1. **分享包**（`S-ms-share-package`）：新增 `lib/share-package.js`，把一页永忆/知库内容
   连同来源、生成时间、分享者身份冻结成一个不可变快照，分配 `share_<id>` 可寻址 id。
   包体只读：原页后续更新不改变已发出的包（双时态在包里体现为「发出时版本 + 现行版本」两栏，
   而不是覆盖）。存储只新增一张 `share_packages` 表，读写仍走永忆既有分区，不新造第二套存储。
2. **回执**（`S-ms-receipt`）：新增 `share_receipts` 表与两个端点（接收者打开时记 view、
   发送方读状态）。状态机 `sent → viewed`，**未打开时读状态返回 `sent`，绝不返回 `viewed`**。
3. **期限与撤回**（`S-ms-expiry-revoke`）：包上 `expires_at`（可空=不过期）与 `revoked_at`。
   打开时先判 `revoked_at` 再判 `expires_at`，任一命中返回 410 且**不返回包正文**。
   同时给 `zy_widget_tokens` 补 `expires_at`（智语访客令牌共用同一期限语义）。
4. **外发标记**（`S-ms-external-marking`）：包上 `audience: internal|external`。
   `external` 包只能收录被标记 `external_ok` 的页；未标记页被收录时返回错误并点名缺哪个标记。
   标记撤销后，已发出的 external 包再次打开按撤销后状态处理并留审计，不静默继续供外部阅读。
5. **单一审计**（`S-ms-share-audit`）：`share_events` 只追加（`created/viewed/expired/revoked/marking_revoked`），
   无 UPDATE/DELETE 路径；`shareTrace(id)` 按时间返回全链。审计缺失时任何「分享已完成」的声明判红。

**不做**（明确出界）：不新造记忆存储或分区模型；不新造在场会话；不做按身份投影的场景卡
（`S-ms-scene-projection` 归下一个 change，需要先有包才有投影对象）；不做公网社交分享按钮。

## 验收怎么判

五条故事各两条 acceptance，全部落成可执行命令（`node --test lib/test/share-package.test.mjs`
的具名子测试 + 一条负例），由 `openspec/changes/memory-share-package/acceptance.yaml` 绑定到
story/scenario。关键负例三条，缺一不可：

- 未打开的包读状态必须是 `sent`（防止「发出去就算已读」）；
- 过期包打开必须 410 且响应体不含正文（防止过期后仍能读）；
- 未标记 `external_ok` 的页进 external 包必须报错并点名标记（防止外发靠人记）。
