# 介绍库版本记录

## live v1.0.0 — 2026-12-31
- 首版：40 条问答，22 条标记 core（重要问题走固定话术，不现场生成）
- 每条自带 hook / body / cta 三段，或按 recipes.json 自动补齐
- 覆盖：公司定位、五条产品线、能力类 12 条、商务 5 条、竞品 1 条、闲聊 3 条

## hall v1.0.0 — 2026-12-31
- 首版：6 条，扫码入场的一对一场景，语气与直播完全区分

## 规则
- 改语料必须升版本号，旧版本文件保留不删，可随时把 active.json 指回旧版本
- 只改错字/措辞 → patch 位 +1；加条目 → minor +1；改结构 → major +1

## live v1.0.1 — 2026-12-31
- lines / overview 去掉与 hook 同义的重复前缀（原来开头连说两遍"三层支柱加一个旗舰"）

## live v1.0.2 / hall v1.0.1 / recipes v1.1.0 — 2026-12-31
- 配方开场/收尾改为多变体（同一对象哈希定序取同一条，保证语音缓存命中），开场自动避让正文开头
- 修 lint / pregen 与运行时对齐变体取值

## live v1.1.0 / recipes v1.2.0 — 2026-12-31
- 新增 video 配方：直接放一段宣传片 / 录屏（demo.kind = video，id 指向 videos.json 里的片库条目）
- 新增条目 promo-video（core，问宣传片/视频 → 放 tide-v5）、demo-reel（core，问长版 → 放 tide-v4）
- 条目级 demo 优先于配方 demo，intro 的 intent 由 demo.id 生成 `video:<id>`

## live v1.3.0 — 2027-01-01
- 修改条目 product-tour（minor）

## live v1.4.0 — 2027-01-01
- 修改条目 lines（minor）
