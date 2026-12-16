# Implementer evidence — bl-equip-operator-kubectl-surface--1.2

- card: `bl-equip-operator-kubectl-surface--1.2`（change `equip-operator-kubectl-surface`，task 1.2）
- verdict: **done（manifest-wired 绿）**
- at: 2026-12-16
- 跨仓形状（proposal §What Changes 2 / 「跨仓，env-gated」）：卡白名单的 `fleet-packs/tide/tide-coding-roles/{manifest,template}.json`
  是 workspace 根下 sibling 检出 `../fleet-packs` 的两份真源文件；验收命令 `node scripts/check-skill-pointer-validity.mjs`
  的默认 pack 也是 `../fleet-packs/tide/tide-coding-roles`（`scripts/check-skill-pointer-validity.mjs:42`）。
  本卡在 paas worktree 的可观测交付 = 本 notes 文件 + 卡的命令判据。

## 改面（sibling `../fleet-packs`，分支 `cast/tide-norm-injection`，工作树改动未提交——按卡规则 Do NOT git commit）

| 文件 | 行 | 改动 |
|---|---|---|
| `fleet-packs/tide/tide-coding-roles/template.json` | :182 | `agents[id=tide-operator].resources.skills` 末尾追加 `kubectl-ops` |
| `fleet-packs/tide/tide-coding-roles/template.json` | :280 | `skills[]` 追加 `kubectl-ops`（name/description/content；content 取自 1.1 交付的 `fleet-packs/tide/tide-coding-roles/skills/kubectl-ops/SKILL.md` 全文） |
| `fleet-packs/tide/tide-coding-roles/template.json` | :277 | 修既有红：`tide-norm-carrier` 正文指针 `paas-tide/CONTEXT.md` 改写成 `根 \`CONTEXT.md\` 及 paas-tide 仓 \`CONTEXT.md\``（见下「既有红」） |
| `fleet-packs/tide/tide-coding-roles/manifest.json` | :88 / :91 / :273 | 由 `cast_fleet_template.py tide/tide-coding-roles --no-registry-check` 逐字段派生（禁手改）：skills 14（含 kubectl-ops）、tide-operator.resources.skills 含 kubectl-ops、norm-carrier 指针同步 |

## 红 → 绿（真命令、真输出）

```
# 改前（base 6383f39 + sibling HEAD 7e82c7b）
$ node scripts/check-skill-pointer-validity.mjs
✘ tide-norm-carrier（2 处，1 失效）
    ✘ paas-tide/CONTEXT.md — 文件不存在（paas-tide/CONTEXT.md）
✘ 1 件技能有失效指针，共 1 处
rc=1

# template 改后、未重铸前
$ python3 tooling/cast_fleet_template.py tide/tide-coding-roles --check
CHECK FAIL: drifted keys = ['skills', 'agents']
rc=1

# 重铸（写 manifest.json）+ 两道校验
$ python3 tooling/cast_fleet_template.py tide/tide-coding-roles --no-registry-check
  skill redline scan: OK（无红线命中）
  validatePackManifest: OK (✓ manifest.json (skills 14 / mcp 2 / agents 7))
rc=0

# 改后：卡判据 + 同源对拍
$ node scripts/check-skill-pointer-validity.mjs
✓ tide-norm-carrier（1 处）
- kubectl-ops — 无可核验指针（n/a，不判红）
✔ 指针全部可解析（20 处 / 14 件技能）
rc=0

$ python3 tooling/cast_fleet_template.py tide/tide-coding-roles --check
CHECK OK: manifest.json 与铸造结果逐字段一致
rc=0
```

受影响单文件测试（与 1.1 同批闸，非本卡判据，供参考）：

```
$ node scripts/check-skill-pointer-validity.mjs --self-test
self-test: 15/15 OK

$ node --test scripts/test-skill-pointer-validity.mjs
tests 11 / pass 11 / fail 0
```

## 既有红（与本卡改动面无关，但卡判据是其闸；如实记录）

- 现象：base 上 `node scripts/check-skill-pointer-validity.mjs` rc=1，`tide-norm-carrier`（前序 change
  `add-tide-norm-injection` 注入）正文内联指针 `paas-tide/CONTEXT.md` 在闸的两个解析根
  （本仓根、pack 仓根）都不存在——`paas-tide/` 是 workspace 兄弟目录，不是任一解析根下的子路径。
- 处置：只改白名单内文件 `template.json` 里该句的指路写法（语义不变：根 CONTEXT.md 与 paas-tide 仓
  CONTEXT.md 两份源），再经 cast 同步到 `manifest.json`。未动 `tide-norm-carrier` 其他正文，未改任何闸代码。
- 备查：该项属 `add-tide-norm-injection` 遗留的红；若主理人要另立修复轮，可把此段文字改名即可回退本处语义调整。

## 未做 / 边界

- 未 `git commit`、未推远端、未合并 main（卡规则 + 岗位硬约束）。
- 未把 manifest/template 复制进 paas worktree 的 `fleet-packs/`：该目录是 repo 内只保留 `memory-scopes.json`
  与 1.1 的 `skills/kubectl-ops/SKILL.md` 的局部拷贝；复制 105KB 派生 manifest 会造第二真源并与 sibling 漂移。
- change 树只有 `tasks.yaml`（无 `tasks.md`），无勾选框可勾；tasks.yaml 未改。