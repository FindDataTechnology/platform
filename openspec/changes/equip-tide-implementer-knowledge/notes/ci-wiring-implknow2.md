# 2.3 / 3.3 实施记录（2026-12-11，implknow2 派发）

本文件只记这两条的**命令与真实输出**，供 review 对读。基线 `d520ee0`，分支 `tide/implknow2`，
**没有**动 fleet-packs 任何仓（pack 侧 2.1/2.2/3.1/3.2 已在 `58d657a` 那一轮落地）。

---

## 1. 2.3 指针闸进 CI

**判据选择**：闸默认 pack 在另一只仓（`<repo>/../fleet-packs/tide/tide-coding-roles`），GitHub runner
上没有这个检出，裸跑是 `✘ 找不到 pack manifest` **rc=2**（`implementation-facts.md` §4.3 实测）。
加一次跨仓检出要凭据、且 pack 的内容演进不归本仓 CI 管；所以落法是
**「有检出判真 pack / 无检出明说跳过」两段式**，逻辑面另由夹具兜（见 §2）。

落点：`.github/workflows/ci.yml:462`，`jobs.gates` 第 25 个 step（`steps[24]`，共 40 步），
紧跟「Built-in packs shipped into image」——同一片 pack/技能面：

```yaml
      - name: Skill pointer validity (real pack when checked out)
        env:
          TIDE_PACK_DIR: ${{ github.workspace }}/../fleet-packs/tide/tide-coding-roles
        run: |
          node scripts/check-skill-pointer-validity.mjs --self-test
          if [ -f "$TIDE_PACK_DIR/manifest.json" ]; then
            node scripts/check-skill-pointer-validity.mjs --pack "$TIDE_PACK_DIR"
          else
            echo "::warning title=Skill pointer gate skipped::no pack checkout at $TIDE_PACK_DIR (fleet-packs is a separate repo); the gate's fixtures run in the unit lane"
          fi
```

`--self-test` 放第一位是故意的：就算没有 pack 检出，这一步在 runner 上也有**真判据**（闸自身 15 例
红绿），不是一条恒绿的 `run: true`。

### 验证：把 step 的 `run:` 原文抽出来，跑三个分支

抽取（避免手抄漂移）：

```bash
python3 -c "
import yaml; d=yaml.safe_load(open('.github/workflows/ci.yml'))
s=[x for x in d['jobs']['gates']['steps'] if x.get('name','').startswith('Skill pointer validity')][0]
open('/tmp/spv-step.sh','w').write(s['run'])"
```

**A. 无 pack 检出（runner 的真实形态）**

```
$ TIDE_PACK_DIR=/tmp/no-such-pack-dir bash -e /tmp/spv-step.sh
✓ extract: 4 pointers, placeholders/commands/external skipped
…（15 行 ✓）…
self-test: 15/15 OK
::warning title=Skill pointer gate skipped::no pack checkout at /tmp/no-such-pack-dir (fleet-packs is a separate repo); the gate's fixtures run in the unit lane
rc=0
```

**B. 有 pack（夹具 pack，含一件孤儿技能）**

```
$ TIDE_PACK_DIR=/tmp/ci-pack/tide/pack bash -e /tmp/spv-step.sh | tail -4
self-test: 15/15 OK
✓ alpha（1 处）
✓ orphan（1 处）
! 孤儿技能「orphan」：skills[] 声明了，但没有任何岗位的 resources.skills 引用它（警告，不判红）
✔ 指针全部可解析（2 处 / 2 件技能，1 件孤儿（警告））
rc=0
```

**C. 有 pack 且有一处指针失效（CI 必须红）**

```
$ TIDE_PACK_DIR=/tmp/ci-pack/tide/pack bash -e /tmp/spv-step.sh | tail -3
self-test: 15/15 OK
✘ alpha（1 处，1 失效）
    ✘ missing/gone.js — 文件不存在（missing/gone.js）
✘ 1 件技能有失效指针，共 1 处
rc=1
```

YAML 结构（本机没有 `node_modules`，`scripts/test-workflow-definitions.mjs` 要 `yaml` 包跑不了，
用 pyyaml 做同形态结构核对；最终判据仍是 CI 的 gates + unit 车道）：

```python
d = yaml.safe_load(open('.github/workflows/ci.yml'))
jobs = ['unit', 'unit-coverage', 'gates', 'e2e', 'e2e-budget', 'dsh-contracts']
step 24/40 = {'name': 'Skill pointer validity (real pack when checked out)', 'env': {...}, 'run': '…'}
```

## 2. 3.3 孤儿技能 warn + 夹具

判定早就在 `scripts/check-skill-pointer-validity.mjs:180`（`orphanSkills()`），本轮补的是
**一条能红的夹具**（原来只有嵌在文件里的 `--self-test`，不是 `node --test` 车道的一部分），
并补掉一处静默漏网：字符串形态的 `skills[]` 条目原来会被普查丢掉。

```
$ node --test scripts/test-skill-pointer-validity.mjs
✔ a skill declared in skills[] that no role references is an ORPHAN WARNING (rc=0)
✔ --strict-orphans upgrades the same fixture to rc=1 (the future hard gate)
✔ no orphan warning when every declared skill is referenced
✔ the orphan scan tolerates roles without resources / malformed skill lists
✔ a broken pointer is red and named (file missing)
✔ a renamed section is caught — pointer rot, not just a missing file
✔ a declared skill with no body is red even in pack mode
✔ a pack whose skills carry zero pointers refuses to pass (rc=2, no vacuous green)
✔ a missing pack manifest is rc=2 with the path, never a silent pass
✔ a bare file name in prose is skipped, but the same name WITH a section is checked
✔ pack-relative pointers resolve against the pack's own repo root
ℹ tests 11 / pass 11 / fail 0
```

**红绿对照（证明夹具咬得住）**：把 `orphanSkills` 的 return 改成恒 `return []`：

```
✖ a skill declared in skills[] that no role references is an ORPHAN WARNING (rc=0)
✖ --strict-orphans upgrades the same fixture to rc=1 (the future hard gate)
✖ the orphan scan tolerates roles without resources / malformed skill lists
ℹ tests 11 / pass 8 / fail 3
```

还原后 11/11 绿。夹具全部在 `mkdtemp` 里造 pack（`<root>/tide/pack` + `<root>/.git` 标记，模拟
真 pack 的两级目录与「pack 自己那只仓」第二根），**不碰真实仓**、不依赖 fleet-packs 检出。

进车道不用改任何清单：`scripts/unit-shard.mjs` 的 UNIT_DIRS 对 `scripts` 的谓词是
`test-*.mjs` 或 `*.test.mjs`，新文件自动被 8 片分走。

```
$ node --test scripts/test-unit-shard-coverage.mjs
ℹ tests 8 / pass 8 / fail 0
```

## 3. 已知限制（不遮掩）

- 本机无 `node_modules`：`scripts/test-workflow-definitions.mjs`（要 `yaml` 包）跑不了，ci.yml 的
  YAML 正确性由 pyyaml 结构核对 + CI 的 gates/unit 判。**格式面**用了钉版本的真 biome
  （`npx --yes @biomejs/biome@2.5.11 check scripts/test-skill-pointer-validity.mjs
  scripts/check-skill-pointer-validity.mjs` → `Checked 2 files in 20ms. No fixes applied.` rc=0），
  push 时 `lint-changed` 也是同一支 biome 判的（`Checked 2 files in 55ms`）。
- 坑位（下次省一轮）：worktree 没装依赖时 `pre-push` 的 `lint-changed` 会以「没有 biome」拒推。
  不用 `SKIP_LINT_HOOK=1`：把 npx 缓存里那支 biome 链进 `node_modules/.bin/biome`
  （`ln -sf ~/.npm/_npx/<hash>/node_modules/.bin/biome node_modules/.bin/biome`，`node_modules`
  已 gitignore）就能让钩子**真判**而不是跳过；推完删掉链接即可。
- CI 上这条 step 在**没有 pack 检出时是 warning + rc=0**：这是设计（环境事实），不是绿。
  真 pack 的指针判据在「有检出」时生效，逻辑判据在 unit 车道。
- 4.1（真跑一轮实施岗）与 4.2（archive）不在本轮范围，仍未勾。
