# Design

## Context

guide pack 的 SKILL.md 是 pack 物化到各 harness 的分发面（源 → `facet install` → 装机副本）。实测三处腐烂（见 proposal.md）：`facet chat --harness doubao` 示例直接失败、`tide dispatch` 三个已上线 flag 未覆盖、pack 无 README。约束：装机副本是正本物化的产物，只该改 pack 源；技能纪律要求「criterion 必须在真数据上触发」——文档对齐的验收就是拿示例命令真跑。

## Goals / Non-Goals

**Goals**
- 7 个 SKILL.md 的每条示例命令在当前 CLI（facet 0.5.3 / tide 同源）上真跑通过或明确标注前置配置。
- 覆盖已上线的 `--fleet` / `--repos` / `--runner`。
- guide pack 有落纸的源→副本同步链（README）。
- tide 循环补全四段：dispatch → status/ask → **merge**（新技能），与 openspec 五技能同构。

**Non-Goals**
- 不改任何 CLI 行为、flag、退出码（tide-cli-surface 等既有 spec 不动）。
- 不改技能的组织形式（仍是一 pack 一组动词技能、allowed-tools 收窄）；不按「旅程」重组已有技能（触发面已验证，代价大于收益），补空洞即可。

## Decisions

**D1：改 pack 源，不碰装机副本。** 装机副本（`~/.claude/skills/*`）是物化产物；直接改副本下次同步即被覆盖，且公开 pack 发布后副本会再同步。同步靠重装（README 写明）。代价：本机技能在发布前仍是旧版——可接受（测试环境，主动出片）。

实测补钉（实现时验证）：两个 guide pack 是 **CLI 内建第一方包**——不在市场、也不收本地路径，`facet install tide-guide` 与 `facet install ./packs/tide-guide` 都返回 `Agent not found`。所以真实同步链是「发版把 `packs/` 打进 `<facet>/dist/guides` → `facet connect` 重物化 → 副本」，README 按这条写；未发版前只能用临时目录做逐字节预览，不能真重装（见 tasks 7.2 的阻塞与解除条件）。

**D2：验收 = 真跑示例，不靠目测。** 每条被改动的示例命令必须在真实 CLI 上执行过（`--help` 冒烟或带 `--dry-run` 的只读面），「Unknown option」零容忍。这直接兑现工作区约束 criterion-must-fire-on-real-data。`facet chat --harness doubao --help` 实测 exit 2 就证明旧示例错——新示例照此法验。

**D3：版本 bump = 内容变更即 bump（1.1.0 → 1.2.0）。** pack manifest 的 version 是装机方判断「要不要重装」的唯一信号；改了正文不 bump 等于分发面撒谎。README 写死这条约定。

**D4：wave 术语对齐台账。** `tide --help` 与 waveId（`backlog-<ts>`）都叫 backlog，技能统一改称「backlog 波次」，减少 AI 对照台账时的困惑。

## Risks / Trade-offs

- [改 pack 源后忘记同步本机副本] → tasks 里显式一条「重装两个 pack + diff 装机副本与正本」。
- [README 写死本机路径 `~/.claude/skills`] → README 必须写成通用路径（各 harness 技能目录）+ 本机实例，pack 面向所有 harness 读者。
- [示例命令含 pack id 等占位符无法整条真跑] → 占位符场景验 flag 解析（`--help` / `--dry-run`），纯占位示例标注「示例需替换」。

## Migration Plan

1. 改 7 个 SKILL.md + 两份 manifest（版本 bump）。
2. 新建两份 pack README。
3. 真跑每条改动示例（对 CLI 冒烟）。
4. 本机重装两个 pack，diff 装机副本 = 正本。
5. 收口：validate → archive。

## Open Questions

无。