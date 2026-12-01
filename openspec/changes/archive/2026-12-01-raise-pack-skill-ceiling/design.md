# Design

## 背景

`PACK_LIMITS.maxSkills = 10` 是 2026-09-29 `add-pack-marketplace` D11 与 agents ≤3 / MCP ≤5 / body ≤64KB / payload ≤1MB 一起拍下的 v1 默认值。后续只有 agents 被提到 50、MCP 被提到 6；skills 停在 10，且线上部署只设了 `PACK_MAX_AGENTS=40`，`PACK_MAX_SKILLS` 从未设置。

10 同时被当作两个东西用：**市场策略**（一个 pack 该有多聚焦）和**体积护栏**（`add-packaged-skills` 以「10 × 单技能 ≤2Mi 字符 ≈21MiB 天然封顶」为由拒绝加聚合上限）。一旦条数变成策略值，后者就失效了。本设计把两件事拆开。

## 决策

### D1. `maxSkills` 默认 10 → 200

理由：
- 技能是解耦的能力面，不设「一个团队该有几条技能」的先验。200 条的上限远高于任何现实 pack（仓内最大 pack 技能合计约 4k 字符），实际上等于「条数不再是瓶颈」；真正的护栏交给 D2 的体积聚合闸。
- 每轮上下文成本可接受：native skill 只把 name + description（≤300 字符）放进提示，正文按需加载。200 条按描述上限满载 ≈60k 字符 ≈ 15–20k token；现实中不会满编，且低于已接受的工具面成本量级（6 个 MCP 引用 × 每个 ≤64 个工具，工具 schema 通常数万 token）。真正的自保手段是运维用 `PACK_MAX_SKILLS` 调低，而不是默认卡死。
- 仍是策略值：`PACK_MAX_SKILLS` 逐次读取、非法值回落，运维可随时调低或调高，无需重启。

**备选被否：只改部署 env。** 那会让每个部署各自决定，默认形状仍然自相矛盾；而且结构护栏的缺口（无聚合上限）依旧存在。env 是逃生口，不是默认值。

### D2. 新增 pack 级技能内容聚合闸，作为发布侧具名判定

- 计数口径复用现有逐技能口径（`validateSkillFiles` 已在算 body + files + frontmatter；聚合同一口径求和），上限 **6 Mi 字符**（固定值，env 不可调 —— 与 body/aux 上限同类，是 abuse guard 而非策略）。
- 位置：`collectPublishVerdict`（发布与 `/api/packs/validate` 共用），错误码 `skills_aggregate_too_large`，报错点名「总字符数 / 上限」。纯函数，不引入 registry 往返。
- **只在发布侧**，不进入共享的 `validatePackManifest`。原因：安装路径也跑形状校验，把新上限塞进去会让**已发布**的旧 pack 在升级部署后装不上 —— 那是本 change 不该制造的回归。单元格直接 POST 篡改 manifest 的信任模型已被 `add-pack-marketplace` D8 接受为「自己的 cell、自担风险」，不在本闸的防守范围。
- 6 Mi 字符的取值依据：发布体上限是 24MB 字节；CJK 每字符 3 字节，6 Mi 字符最坏 ≈19MB，留出 JSON 结构开销后仍在该上限内，所以聚合闸能先于 express 的不具名 413 给出可定位报错。

### D3. 不加 per-role 技能上限

agent 的 `resources.skills` 保持「子集 / 缺省即继承 pack 全部」的现有语义（`lib/agent-serving.js::roleSkillReport`）。角色聚焦靠声明子集，不靠平台强制。新增 per-role 计数只会再制造一个同类问题。

### D4. 备选被否：技能改 registry 按引用分发

那是更彻底的解耦，但 pack 的自足分发（离线可装、版本与正文一起钉死、安装时不依赖 registry 在线）是刻意设计（`add-packaged-skills`、`offline-pack-supply`）。改成按引用会让 pack 失去不可变性保证，是独立的架构变更，不在本 change 的范围内。本 change 只把「条数」和「体积」的职责分开。

### D5. 规格与文档同步

- `agent-cluster-core` 的数字与定性更新（agents 默认值顺带更正为代码实际的 50）。
- `pack-marketplace` 的 `Manifest validation and limits` 增加聚合条件与场景，并明确安装侧只重跑逐条目形状规则、不对已发布版本追溯聚合闸。
- 仓外 `facet-pack-builder` 技能文档里两处「≤10」同步（`SKILL.md` 限制表、`references/suite-schema.md`）。

## 风险与回退

- **回归风险**：默认值提高只放宽；安装路径不新增判定。唯一收紧的是发布侧的聚合闸，且 6 Mi 字符远高于任何现实 pack（仓内最大 pack 技能合计约 4k 字符）。
- **回退**：把默认值改回 10、移除聚合判定即可；无数据迁移、无 schema 变更。
- **未验证假设**：线上存量 pack 是否有接近 6 Mi 字符的技能合计。发布体上限使单个 manifest 实际不可能超过 ~24 Mi 字符；若真有超过 6 Mi 的存量 pack，它在发布时未受阻，升级后仍可安装（安装不跑聚合闸），只是再次发布新版本时需要瘦身。上线前用发布接口对现网最大 pack 做一次只读预检确认。

## 验证

1. `node --test scripts/test-pack-validate.mjs`：默认 200 收 / 201 拒；`PACK_MAX_SKILLS` 覆盖仍生效；聚合超限拒且报错点名总量。
2. 用 200 条技能的 manifest 走 `/api/packs/validate` 与真实发布，确认接受并落库。
3. 在 cell 安装该 pack，部署一个不声明 `resources.skills` 的 agent，确认按 `descriptor.skills` 物化全部 200 条（ACP 布局下 200 个 `SKILL.md`；dsh 路径技能清单 200 条）。
4. 对现网最大的一个 pack 调一次 `/api/packs/validate`，确认聚合闸不误伤存量形状。
