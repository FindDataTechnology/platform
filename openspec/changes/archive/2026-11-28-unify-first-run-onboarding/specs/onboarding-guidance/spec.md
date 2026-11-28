# Spec Delta

## REMOVED Requirements

### Requirement: First-run tour walks the three work-surface steps

**Reason**: 首启进度改由 `first-run-onboarding` 的服务端阶段机统管；"指着导航教三步"的 coach-mark 被"装首选班组、看它跑一轮"的首个成果引导取代（同能力的新 requirement 承载）。

### Requirement: The tour is re-openable from the help center

**Reason**: 重放对象随三步 tour 一起替换为首个成果引导；由同能力的新 requirement「The guidance is re-openable from the help center」承载同样的重放契约。

## ADDED Requirements

### Requirement: First-run guidance produces a first real result

When a user's first-run stage is `provisioned` (per `first-run-onboarding`), the UI SHALL present a single guided step that leads the user to do one concrete thing with a real outcome — install the preferred official starter team (the `preferred` entry of the official starter sequence) and land on that team's first result surface (its agents become selectable, or its board opens) — rather than a multi-step tour that only points at navigation locations. The step SHALL name the concrete action and where its result will appear, SHALL offer a skip affordance and a finish affordance, SHALL not block interaction with the underlying surface beyond the step card, and SHALL dismiss on Escape. Finishing or skipping the step SHALL advance the first-run stage to `done` on the server (no browser-local marker). When the starter material cannot be reached (market unreachable and no bundled fallback), the step SHALL present an honest unavailable state and still allow dismissal — it MUST NOT trap the user at `provisioned`.

This capability no longer defines a three-step navigation walkthrough; first-run progress lives in `first-run-onboarding` and the guidance is its `provisioned`-stage surface.

#### Scenario: provisioned user sees the single guidance step

- **WHEN** a user reaches stage `provisioned` and the welcome state renders
- **THEN** a single first-result guidance step SHALL appear, naming the starter team to install and where the result appears
- **AND** no questionnaire or configuration confirmation is visible at the same time

#### Scenario: completing advances the stage

- **WHEN** the user finishes the guidance step
- **THEN** the first-run stage becomes `done`
- **AND** reloading SHALL NOT re-present the guidance

#### Scenario: the guidance yields a first result surface

- **WHEN** the user completes the install the guidance leads to
- **THEN** the preferred team's agents SHALL become selectable, or its board SHALL open
- **AND** the step SHALL name where the result appears

#### Scenario: skipping advances the stage

- **WHEN** the user dismisses the guidance step via skip or Escape
- **THEN** the first-run stage becomes `done` and the surface stays fully interactive

#### Scenario: unreachable starter material is honest, not trapping

- **WHEN** the starter team's market content is unreachable and no bundled fallback exists
- **THEN** the step names the content as currently unavailable and offers guidance
- **AND** dismissing it still advances the stage to `done`

### Requirement: The guidance is re-openable from the help center

The help center's quick-start tab SHALL offer a replay affordance for the first-result guidance. Activating it SHALL present the guidance again regardless of the current stage; finishing or skipping the replayed guidance SHALL return the user to their current stage without regressing it (a user already at `done` stays `done`).

#### Scenario: replay from help

- **WHEN** the user activates the replay affordance in the help center quick-start tab
- **THEN** the help center SHALL close (or move behind) and the first-result guidance SHALL be presented again
- **AND** finishing or skipping it SHALL leave the server stage unchanged

## MODIFIED Requirements

### Requirement: 桌面首启的本地舰队上线步

Electron 桌面壳内（以 preload bridge 存在为准）且本机无任何舰队时，首个成果引导这步之后 SHALL 追加一步「跑起第一支舰队」，把「装官方入门样例 → 用模板向导实例化 → 跑一轮 → 产出进 boards」串珠成一条可执行路径。该步 SHALL 可跳过、可从帮助中心重开，SHALL NOT 阻塞底层界面（沿用引导的交互契约：卡片不挡操作、Escape 关闭）。该步的完成标记 SHALL 独立于首启阶段，不影响 `first-run-onboarding` 的阶段推进。纯浏览器（无 preload bridge）SHALL NOT 出现该步——本机集群概念只对桌面进程成立。每一步的失败 SHALL 逐项降级呈现（市场不可达时不阻断离线 bundle 路径；两者皆不可用时给出明确引导而非卡死），SHALL NOT 阻塞应用启动。样例安装 SHALL 仍是一次显式确认，不静默物化任何 pack。

#### Scenario: 桌面空舰队首启出现该步

- **WHEN** 桌面壳内、本机部署与舰队均为空
- **THEN** 首个成果引导之后追加「跑起第一支舰队」，提供开始与跳过

#### Scenario: 浏览器不出现该步

- **WHEN** 纯浏览器访客走首个成果引导
- **THEN** 不出现本地舰队步

#### Scenario: 离线也能走通

- **WHEN** 桌面断网且安装包含预置入门 bundle
- **THEN** 该步经预置 bundle 完成安装与实例化，段末可见 boards 产出或待确认启动提示

#### Scenario: 样例安装仍是一次显式确认

- **WHEN** 用户在该步内推进到安装动作
- **THEN** 安装经一次明确的确认（沿用既有安装 consent/确认口径），不静默物化任何 pack
