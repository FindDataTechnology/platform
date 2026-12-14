# 实施环境事实与坑位（2026-12-11）

## 1. `validate_manifest.py --paas` 必须指向**当前代码的检出**

finddata-40 实测（2026-12-11，equip-tide-proposer-recon 落库时）：`resources.toolFace` 维度是在 `acp-readonly-role-tool-face` 才进 JS 校验器的。把 `--paas` 指向陈旧检出（当次是 `~/finddata/paas` 停在 `21055fdfd`）会把六岗的 `resources.toolFace` 误报为「unknown dimension」。

**纪律**：validator 的 `--paas` 指向派发用的 worktree（如 `paas-tide-plugin-wt` 或本 change 的专用树），指向工作区主树前先 `git -C <主树> log --oneline -1` 确认它不落后。

## 2. fleet-packs 基线：main 已越过 pack-v2

本 change 立账时（b5，2026-12-11 17:0x）fleet-packs 状态：

- `tide/pack-v2` 2950430（40 落库的侦察三技能 + 六岗 toolFace）**不是** origin/main 的祖先；
- `origin/main` = ffa16fc，在其上另有 9953d3d（四语发布门）与 db90d78（reviewer 三维审 redesign）；
- origin/main 的 `tide-coding-roles/manifest.json` skills = `tide-openspec-workflow` / `ponytail-review` / `ocr-code-review-delegate`，**不含**侦察三技能。

**纪律**：本 change 的 manifest 追加（skills[] +1 `tide-product-blueprint`、proposer resources.skills +1、persona 前置句）SHALL 落在以 origin/main 为基线的分支上；若侦察三技能（2950430）尚未 rebase 到 main，先等 40 完成 rebase 再起 worktree，否则追加条目会落在孤儿分支。

## 3. 与在途 change 的 files 级冲突矩阵

| change | fleet-packs 改面 | paas-tide 改面 | 冲突策略 |
|---|---|---|---|
| 本 change | `tide/tide-coding-roles/manifest.json`（skills[]/resources/persona） | 仅 openspec 工件 | — |
| equip-tide-proposer-recon（已落 pack-v2） | 同文件 skills[] | 无 | 先落者入库，本 change 在其 HEAD 追加（零重叠） |
| platform-blueprint-catalog（已归档；pack 侧 payload 记录非真源） | 同文件 skills[] | 无 | 同上；tide-platform-map 以 40 的 main 版本为准 |
| equip-tide-implementer-knowledge | 同文件 skills[]（+3 implementer 技能） | `scripts/check-skill-pointer-validity.mjs` | 与本 change 同文件——若两者同时派发，串行（建议本 change 先落，指针闸直接复用） |

## 4. 指针检查的可复用件

`equip-tide-implementer-knowledge` 的 tasks 2.1 定义了 `scripts/check-skill-pointer-validity.mjs`。若它先落，本 change 3.1 直接复用并把自己的技能纳入扫描；若本 change 先落，用独立 grep 兜底并在其 tasks 2.2 中登记替换。

**实际落地（2026-12-11）**：本 change 先落，已按同一文件名建 `scripts/check-skill-pointer-validity.mjs`（读 pack manifest 的技能正文，解析 `路径` / `路径::符号或章节` 指针；`--pack` / `--skill` / `--json` / `--self-test`）。`equip-tide-implementer-knowledge` 后落时**复用本脚本**，不另建第二套（tasks 3.2 的单一入口判据 `ls scripts/ | grep -c pointer` = 1）。

## 5. manifest `skills[]` 三方叠加的落库 sha（tasks 2.3）

同改 `tide/tide-coding-roles/manifest.json` 的三条 change，按「先落者入库、后到者在其 HEAD 追加、条目零重叠」叠加：

| change | fleet-packs 落库 sha | 追加的 `skills[]` 条目 | 说明 |
|---|---|---|---|
| `equip-tide-proposer-recon` | `0640f54`（现 origin/main HEAD） | `tide-recon-web` / `tide-recon-github` / `tide-blueprint-map` | 同笔收编 `platform-blueprint-catalog` 的 `tide-platform-map`（此前只在 `tide/pack-v2` 的 `2950430` payload 里，非 origin/main 祖先） |
| `platform-blueprint-catalog` | 同上 `0640f54`（收编） | `tide-platform-map` | pack 侧 payload 记录非真源，以 origin/main 版本为准 |
| 本 change | `05925fd`（分支 `tide/product-blueprint`，base = origin/main `0640f54`） | `tide-product-blueprint` | `skills[]` 7→8；proposer `resources.skills` 5→6；persona 固定动作 ④ 后追加 ⑤ |

叠加后 `skills[]` = 8 条，七条旧条目逐字节未动（`git diff` 仅 `+` 一段新条目与 `+` 一处挂载、`+` 一处 persona）。

## 6. 4.1 真跑验收为什么本回合没跑（env_gated_pending）

缺的三件，逐条可查：

1. **调度权**：真跑通道是 `tide dispatch --changes <id> --runner acp --harness doubao --pack <fleet-packs>/tide/tide-coding-roles --agent tide-proposer --note "..."`（`tide --help` 实测列出 `dispatch` 的 `--pack/--agent/--harness` 参数）。派发一个自主提案回合属调度岗动作，实施岗自行点火会绕过簇锁与 WIP 闸。
2. **运行时**：ACP 提案回合需要 fleet 运行时（facet/cell + ACP worker）。本回合执行面是 coding harness（实施岗），`tide` CLI 可读库，但本机没有为该 pack/agent 起过 ACP 会话。
3. **凭证与 prompt 等价副本**：doubao ACP 凭证 + 与 2026-12-11 狗粮同等的 prompt。狗粮 prompt 只以「产出 `facet-core.yaml` v2 / 9 处 strict 错」的形式留档，原文不在本 change 目录。

解除条件 = 上述三件齐备后由调度岗派发，判据不变：产出蓝图落**仓内** `product-blueprints/`，`node scripts/check-product-blueprint.mjs --strict <file>` 退出 0（对照基线 9 错）。

## 7. 实施环境发现（派发时需知）

- `~/finddata/fleet-packs` 主工作树**不在干净 main**：停在分支 `tide/pack-v2`（`2950430`），且 `git status` 显示一个 `cherry-pick 2950430` 的未收尾状态（`CHERRY_PICK_HEAD` 存在、无冲突、无暂存改动）。这是别的会话留下的在途状态，本回合**没有动它**（未 `--abort`、未 `--continue`）。
- 因此本 change 的 fleet-packs 侧改动落在**独立 worktree**：`~/finddata/fleet-packs-product-blueprint-wt`，分支 `tide/product-blueprint`，base = `origin/main` `0640f54`。合并仍只走主理人。
- 铸造：`cast_fleet_template.py` 的离线铸造要 `--no-registry-check`（无 `MARKET_REGISTRY_TOKEN` / `FD_REGISTRY_SERVERS_JSON`），且 `PAAS_ROOT` / `PAAS_REPO` 必须指**当前代码的检出**，否则 stale 检出会把 `resources.toolFace` 误报为 unknown dimension（本回合实测：`~/finddata/paas` 仍停在 `21055fdfd`）。
- 四语发布门（`--require-locales en,ja,es,fr`）在 base 上**已经是红的**：`tide-recon-web` / `tide-recon-github` / `tide-blueprint-map` / `tide-platform-map` 四条各缺 en/ja/es/fr 四份 `skills[].description`（16 条）。本 change 只加技能正文，未扩 i18n 副轨（tasks 未列）；新技能若不补四语描述，会让该门的缺项从 16 变 20。补法是 cast.json + manifest 的 `i18n.<locale>.skills['tide-product-blueprint'].description`，属发布前动作，不在本 change 面内。
