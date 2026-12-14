# pack-skill-provenance — Tasks

## 1. 清单

- [x] 1.1 `pack-manifest.js` 接受 `skills[].provenance`，校验 `kind ∈ inline|vendor|external`、origin URL、revision 不可变、license 存在。
  > 判据：合规 vendor 绿；缺 license / `revision=main` / `kind=remote` 三红例，错误点名技能与字段。
  > 落地：`lib/pack-manifest.js:307` `skillProvenanceErrors`（唯一实现），`:422` `validateSkillProvenance` 接入 `validatePackManifest` 的 skills 循环（`:2399`）。`kind` 缺省 inline（D1）；未知键拒收；inline 带 origin 自相矛盾判红；缩写 sha 判 `revision_short`（D7）。
  > `node --test scripts/test-skill-provenance.mjs` → 27/27（含三红例，逐条断言 `entry` 字段名）。

- [x] 1.2 `validate_manifest.py` 同步校验；与 paas 规则 lockstep。
  > 判据：同一份非法 manifest 在两个校验器点名同一字段。
  > 落地：`~/.claude/skills/facet-pack-builder/scripts/validate_manifest.py:859` `validate_skill_provenance`（镜像 D7/D8/NOASSERTION），`:1087` 接入 `validate_mirrored` 的 skills 循环；`:108` 补 `LICENSE_FILE_NAMES`（否则离线打包会在 `files['LICENSE']` 与真校验器分叉，实测确认过这条分叉）。
  > `python3 openspec/changes/pack-skill-provenance/notes/lockstep-check.py` → 11/11 同名同字段，`lockstep: PASS`。

## 2. 发布门

- [x] 2.1 pack 发布 preflight：`kind=vendor` 缺 provenance 判红，`kind=inline` 不阻塞。
  > 判据：vendor 缺 origin 退出码非 0；inline 无 provenance 退出码不变。
  > 落地：`lib/pack-manifest.js:433` `preflightSkillProvenance`（`{skill, error, entry, code}`）＋ `:2399` 已进 `validatePackManifest`，而发布闸 `gateway/pack-publish-gates.js:218` 就是调它（`structural` → 400）。
  > CLI 实测：vendor 缺 origin → `EXIT=1` 且点名 `[skills[0].provenance.origin]`；inline 无 provenance → `✓ (skills 1 / mcp 0 / agents 0)` `EXIT=0`。

- [x] 2.2 license header 保留检查：vendor 文件含 SPDX/上游 LICENSE 头时，preflight 比对 `license_text`/`license_file`；剥头判红。
  > 判据：原样落地通过；删 header 的负例点名文件。
  > 落地：四条离线可判规则（design D8）在 `lib/pack-manifest.js:388` 起（改写）+ `:405` 起（缺失）；比对原语 `lib/skill-files.js:105` `licenseHeaderIds` / `:123` `licenseAnchorLine`（2048 字符头窗，一处定义）。
  > 附带修的真缺陷：`LICENSE`/`NOTICE`/`COPYING` 无扩展名，原先被判非文本、物化静默 skip → `lib/skill-files.js:28` `LICENSE_FILE_NAMES`；`skill-materialize.js:164` 走 `planSkillAuxFiles`，`:187` 明确「字节原样、不剥头」。
  > 真盘验证：`scripts/test-skill-provenance.mjs` 用 `writeSkillTree` 落到 tmpdir 再读回，脚本与 LICENSE 逐字节相等；`ok` 例绿、`hdr_stripped` 例点名 `skills[0].files`、`hdr_mismatch` 例点名 `skills[0].files['a.py']`。

## 3. 读面与运行

- [x] 3.1（2026-12-11 落实：`gateway/packs.js::projectManifestForDetail` 为每条 skill 归一化 `provenance{kind,origin,revision,license}`，缺省 `kind=inline`；route surface 5/5 绿，含 vendor kind 校验正例）pack 读面返回 `kind/origin/revision/license`；inline 标 `kind=inline`，不显示空白。
  > 判据：vendor 与 inline 各一读面断言；缺 provenance 的 inline 不出现 `origin` 字段。
  > **部分完成**：投影纯函数已落地并有断言 —— `lib/pack-manifest.js:452` `skillProvenanceView`（inline 只返回 `{kind:"inline"}`，无 `origin`/`license` 键；`NOASSERTION` 给 `licenseDisclosed:false`）、`:470` `packSkillProvenanceViews`；`node --test scripts/test-skill-provenance.mjs` 四条读面断言全绿。
  > **BLOCKED**：`gateway/packs.js:111 projectManifestForDetail`（详情读面）与 `web/src/lib/packs-api.ts:188 PackManifestSkill`（前端类型）都在本次可写文件清单之外——把 `kind` 写进路由响应必须改这两个文件。解除条件：放开 `gateway/packs.js` + `web/src/lib/packs-api.ts`（或让 tide 把该子项另起一个 change）。

- [x] 3.2 回归：同一技能 inline 与 vendor 两版装台后工具面/触发一致，仅 provenance 不同。
  > 判据：两版 `effectiveMcpTools` 与技能发现结果逐项相等。
  > 落地：`scripts/test-skill-provenance.mjs` 两条 —— `effectiveMcpTools(inline)` 与 `vendor` 深等；两版 `writeSkillTree` 落到两个真目录后 `SKILL.md` 逐字节相等（真盘，非 mock）。

## 4. tide 选包

- [ ] 4.1 按 `notes/open-source-skill-packs.md` 为每个 vendor 技能补 `origin` + commit + license；`superpowers` 只挑文本技能，`webapp-testing` 等带脚本技能等整树物化后进。
  > 判据：tide pack 内所有 `kind=vendor` 技能在 preflight 零红；每个有来源 commit 与 license 文本。
  > **BLOCKED**，两个独立原因：
  > (a) `notes/open-source-skill-packs.md` 在本树不存在（`find . -name "open-source-skill-packs*"` 无结果），选包清单没有可依据的源文件；
  > (b) 落地位置是 `packs/*/manifest.json`，不在本次可写文件清单内；且要填真 commit/真 license 文本，需要网络取上游（本机 8GB 不出片，规则也只许 CI 判）。
  > 解除条件：提供 `notes/open-source-skill-packs.md`（含每个技能的 repo + 40 位 commit + SPDX id）并放开 `packs/*/manifest.json`。
