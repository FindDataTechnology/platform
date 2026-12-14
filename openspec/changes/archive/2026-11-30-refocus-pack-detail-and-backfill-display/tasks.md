# Tasks

## 1. 读面：首屏目标 / 能力域 / 智能体

- [x] 1.1 `PackDetailPage` 首屏 hero：名称 + 一句话目标（`promise` → `description` 首句）+ 你会得到（`outcomes`）+ 领域 chips（`domain`，标签取 `/api/packs/facets`，不可得则省略）+ 可数信号
- [x] 1.2 新增智能体段：透传 `agents[].description`（无则 `persona` 首句）+ A2A 标记 + 技能数；无 agents 整段不渲染
- [x] 1.3 `sectionsFor()` 增加 `agents` 与 `capabilities` 章节，保持导航↔锚点双向一致
- [x] 1.4 长 description 与 tags 下移到 hero 之后
- [x] 1.5 五语 locale 新增键（目标 / 你会得到 / 能力域 / 智能体简介 / 技术细节），`scripts/check-locales.js` parity 通过

## 2. 读面：能力分组

- [x] 2.1 新增 `CapabilityOverview`：按 kind 分组，技能行渲染 `detail.description` 截断一句；opaque 行保留「由提供方维护」
- [x] 2.2 `origin/visibility/scope` 三轴移入 `<details>` 技术细节；保留 testid 与 `capabilities` 锚点
- [x] 2.3 删除原 `CapabilitySection` 的直接使用（或改为内部实现），全站只剩一份能力视图

## 3. 发布告警

- [x] 3.1 抽取 `display-gaps` 判定到 lib，供 `/api/packs/curation/display-gaps` 与发布响应共用
- [x] 3.2 `POST /api/packs` 响应追加非阻断 `displayGaps`（不改 `verdict` 次序、不新增拒绝分支）
- [x] 3.3 用例：缺 `promise` 的发布成功且响应列出缺口；不生成任何文本

## 4. 回填工具与内容

- [x] 4.1 `scripts/backfill-pack-display.mjs`：plan（dry-run）/ apply / 幂等（已存在版本跳过）/ 输出精确 id+version 清单
- [x] 4.2 校验使用 `lib/pack-manifest.js` 同一校验器；缺审阅文件的包不进 apply
- [x] 4.3 `scripts/pack-display.json` 逐包审阅数据填写（`identity/promise/audience/outcomes/examples/domain`），逐条人工审阅
- [x] 4.4 `packs.domains` 列回填复用 `domainsForCategory`（仅 NULL/空行），不产生版本
- [x] 4.5 在合成 packs.db 上对全部 26 个缺字段包跑通 plan → apply → 读回（生产库待节点恢复）

## 5. 生产回填与验收

- [x] 5.1 生产 `packs.db`：in-pod exec 直写（26 包，事务写入，WAL 持久化；先备份 packs.db.bak-display-20261130）
- [x] 5.2 全目录重扫：146/146 公开包六个显示字段齐全；21 个非自有作者包由离线写入保留原作者身份
- [x] 5.3 详情页 e2e：4/4 分片 success；另在真机浏览器复核首屏顺序、承诺/领域/智能体、锚点、无重复 testid
- [x] 5.4 降级链回归：promise 缺失取 description 首句（与卡片同一函数）；领域词表不可得则省略 chips
- [x] 5.5 单文件测试本地红绿（pack-sections / design-lint / display-gaps）；全量 CI 仅并行会话的 ZhiyuRoom/fleet-room 与 e2e 抖动超预算红，本变更相关均绿
