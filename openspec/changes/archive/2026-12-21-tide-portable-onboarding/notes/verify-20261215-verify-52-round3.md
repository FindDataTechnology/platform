# Verifier evidence — bl-tide-portable-onboarding--5.2（round 3 / 新基线）

- card: 5.2 (kind=verify) — 「skill-sync(command-succeeds)」
- baseline: 08d4ed16d823b5c7ff104b368bb87f6f147f7f3b（本波新基线，HEAD 59327ec0a 的祖先）
- branch: drive/portable-onboarding
- role: tide-verifier
- at: 2026-12-15 round 3

## 1. CI — no-run（真实返回）

命令（原样）:
```
gh run list --repo FindDataTechnology/platform --commit 08d4ed16d823b5c7ff104b368bb87f6f147f7f3b --limit 5 --json headSha,conclusion,status,databaseId
```
真实输出:
```
[]
```
退出码 0；结论: **no-run**。基线提交在公开仓无 CI run（结构性 no-run，与前几轮同因）。regate 自证其已查过 pushed base e8d331630，同样无 run。

## 2. Acceptance — skill-sync 真绿（真实命令 + 真实输出）

命令（原样）:
```
node scripts/check-tide-skill-sync.mjs --fix
```
真实输出:
```
✓ tide-guide 安装副本与 pack 正本一致（7 技能 · version 1.7.0 · /Users/chengsishi/.claude/skills）
```
退出码: **0**。pack = packs/tide-guide（7 技能 / 14 文件，manifest 1.7.0）。

## 3. Spec 场景逐条打到真实判点（探针指向临时副本，未碰 ~/.claude/skills 之外的真机之外的树）

判定物: scripts/check-tide-skill-sync.mjs（sha256 逐文件 + frontmatter version 双判）。

### 场景「版本漂移被发现」— 红→修
```
sed -i '' 's/version: "1.7.0"/version: "1.5.0"/' <scratch>/tide-merge/SKILL.md
node scripts/check-tide-skill-sync.mjs --pack packs/tide-guide --installed <scratch>
```
真实输出（节选）:
```
✗ tide-guide 漂移 2 项（pack 1.7.0 → /tmp/...）
  tide-merge  content  tide-merge/SKILL.md 内容不同（src 787a26f9 / 装 9877a4b3）
  tide-merge  version  tide-merge 版本漂移：源 1.7.0 / 装 1.5.0
```
退出码 1（真红）。--fix 后 exit 0 收敛。诚实注记：输出里出现字面串 `facet install tide-guide`，但上下文为「它返回 Agent not found」的反例警示，非可执行修复命令；可执行修复行 `node scripts/check-tide-skill-sync.mjs --fix` 出现且执行有效。

### 场景「整棵技能树都参与比对」— missing/extra 两面真红
```
rm <scratch>/tide-dispatch/references/dispatch-internals.md  → missing 违例，exit 1；--fix 补回 exit 0
echo junk > <scratch>/tide-onboard/legacy-stale.md           → extra   违例，exit 1；--fix 删除 exit 0
```

### 场景「负例自证」— 逐字节真红
```
printf 'x' >> <scratch>/tide-status/SKILL.md
node scripts/check-tide-skill-sync.mjs --pack packs/tide-guide --installed <scratch>
```
真实输出:
```
✗ tide-guide 漂移 1 项（pack 1.7.0 → /tmp/...）
  tide-status  content  tide-status/SKILL.md 内容不同（src d876130b / 装 b6ee9863）
```
退出码 1（证明判据不是恒绿，随后 --fix 收敛 exit 0）。

### 场景「同步后一致」— 正例
```
node scripts/check-tide-skill-sync.mjs --pack packs/tide-guide --installed <scratch>   # exit 0
```
（首轮 --fix 物化 14 文件 exit 0，随后干净检查 exit 0。即验收命令原文命令。）

## 4. Regate（终判，真实输出）

命令:
```
node scripts/tide-regate.mjs bl-tide-portable-onboarding--5.2 --role verifier --db /Users/chengsishi/.facet/tide.db
```
真实输出:
```
bl-tide-portable-onboarding--5.2 [running] → verdict unknown (missing: ci)
  file-whitelist: pass — 1 path(s) outside derived scope — recorded, not blocking
  ci: unknown — no CI run for commit 08d4ed16d yet (nor for its pushed base e8d331630)
  acceptance: pass
  openspec: pass
  review row: already block (round 2) — no duplicate filed
```
退出码: **2**（unknown — 证据不足，绝不升级成 pass）。

落账核对（wave_reviews，wave=backlog-1797278907956-khbc75）:
- id 1308 / task bl-tide-portable-onboarding--5.2 / reviewer=tide-verifier / verdict=block / round=2
- 本轮结论与既有行一致，regate 按幂等设计不重复开 round（避免 round noise），verify 行保真于 1308。

## 5. Verdict

- **机械判据 skill-sync: PASS**（真实命令 + 真实输出，exit 0；四场景负例均真红、修复收敛）。
- **CI: no-run**（公开仓 08d4ed16d 结构性 no-run，基线未推公开仓）→ regate exit 2 unknown。
- change 完成判据（CI 绿 + acceptance 打到真实判点）不满足: CI 结构性 no-run，本卡 gate unknown，change 保持 ready，**不得进 merged**。
- tasks.md 5.2（`（环境门）在至少两类 harness 上真装一次…`）保持未勾：本机仅 claude-code 一类 harness，第二类 harness（聊天型）属真机轮，不假勾。

## 6. 未动 / 解除条件

- 未动: 无代码改动、未勾任何复选框、未 git 提交；仅新增本 notes 文件（notes 零权重）。
- 解除条件: ① 把交付提交推进公开出片仓 FindDataTechnology/platform（快照路径，非 force），拿到该 SHA 的 CI run 且 conclusion=success；② 真机轮跑第二类 harness 的 5.2 语义验收并勾 tasks.md 5.2。