# ADR-0040: 一份能力，双面呈现（单源事实，双投影）

日期: 2027-01-02
状态: 已接受（用户裁决：「AI 也能读，人也能读」「这应该就是我们软件设计的一种原则」；纳入 Tide 软件设计与领域范式的长期原则）

## 背景

`ability/1` 与 `docs/adr/0038` 解决了 Ability 作为「可装配能力包」的机器语义：contract / toolkit /
components / dashboards / host_mount / verifiers / abilityRefs 与版本 digest 让 AI 与构建者可以
准确理解、引用和装配能力。但产品展示面（`#/abilities`、`#/abilities/:id`）直接暴露这些机器字段，
普通用户看到的是一串技术名、契约条目与组件路径，无法快速回答「它能帮我做什么、我能在哪用、
我该怎么开始」。反过来，为了人可读另写一份独立文案/数据源，又会漂移、失真、无法被 AI 引用。

## 裁决

1. **同一份 manifest 是唯一事实源，机器视图与人类视图是它的两个投影。**
   - 机器语义（contract / toolkit / components / dashboards / host_mount / verifiers / abilityRefs /
     版本与 digest）保持完整、稳定、可校验，AI 与构建者继续直接读取，不因展示改造降级。
   - 人类投影是 manifest 的只读派生：`presentation?`（可选人类提示）+ 既有 `name` / `summary` /
     `description` / `explain` / 交付面声明，经 `buildAbilityHumanProjection` 统一派生；禁止在页面
     里另写一套与 manifest 不同步的能力介绍或能力清单。
   - 缺 `presentation` 的 Ability 仍必须能生成人类视图（从既有字段保守派生）；新 Ability 一旦有
     面向普通用户的展示面，应补齐 `presentation` 并随版本发布。
2. **人类视图默认回答四个问题：一句话能帮我做什么 / 典型场景 / 可用入口 / 可交互预览。**
   - `presentation.title?` 给人类显示名（如「对话」「会议记录」），`tagline` 一句话价值，
     `audience` 适合谁，`highlights` 亮点，`scenarios` 3 个可带入对话的典型场景，
     `preview.kind` 指定交互预览类型（`chat | meeting | generic`），`i18n` 覆盖五语。
   - 交互预览明确标注「界面示意，不会写入真实数据」，不调用后端、不伪造执行结果；CTA 把场景
     prompt 带入真实对话，由宿主决定跳转方式。
   - 技术规格不删除，而是折叠到「给开发者 / AI 读」，保留全部既有字段、testid 与版本信息。
3. **页面分工固定：能力广场（人优先，可切建设视角）/ 能力使用页（人优先 + 规格折叠）/
   能力建设看板（构建者与运营视图）。**
   - `#/abilities` 默认人类视角；`?view=builder` / 切换开关进入建设视角，原有版本化注册表管理、
     筛选与操作全部保留。
   - `#/abilities/:id` 顶部必须出现人类显示名、一句话、场景与预览；规格折叠区保留可供 AI/开发者
     读取的结构化内容。
4. **Kernel 对 `presentation` fail-closed 校验，遵循版本与耐久性规则。**
   - 未知字段、空字段、超长文案、非法 preview kind 拒绝发布；`presentation` 是规范的一部分，修改
     必须发新版本（`ability-change` / 版本不可变），不得原地改写同版本 digest。
5. **这是 Tide 软件设计与领域范式的长期原则，不是一次页面改版。**
   - 与 ADR-0038 同级：每轮领域范式重整、每个新增/修改的 Ability / pack / 公开页面都要审查
     「AI 可读 + 人可读」双面是否同时成立；先以 `chat`、`meeting` 为样板，再推广到全部能力。

## 直接后果

- 新增 `packages/core/src/shared/lib/ability-presentation.ts`（单源投影与缺省派生）、
  `packages/core/src/shared/components/domain/AbilityHumanPreview.tsx`（chat / meeting / generic 预览）。
- `packages/facet-kernel/src/ability.js` 增加 `ABILITY_PREVIEW_KINDS` 与 `validateAbilityPresentation`，
  并在 `validateAbilityManifest` 中 fail-closed 调用。
- `GET /api/abilities` 摘要透出 manifest 的 `presentation`（只读副本），列表页据此显示人类标题与
  tagline；`abilities/chat` 与 `abilities/meeting` 升至 `1.1.1` 并作为五语样板。
- AGENTS.md、`docs/tide/development-philosophy.md`、`docs/domain-patterns/ability-composition-requirement.md`
  登记本原则；后续 Ability 展示面按此审查。
