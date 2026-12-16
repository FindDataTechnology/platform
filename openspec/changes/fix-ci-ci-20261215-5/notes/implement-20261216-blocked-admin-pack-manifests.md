# BLOCKED —— CI 新红根的修复面在白名单外（packs 两份 manifest）

## 本轮验收（卡 1.1 判据）

`gh run view 49550996593 -R FindDataTechnology/platform --log-failed >/dev/null` → **rc=0**（复跑）。

该 run 的三个失败 job 已全部结清：
- lint：`facet/dispatch-policy-routes.js:12` 未用 import —— 基线已修；
- shard1：`scripts/test-route-assembly.mjs` 未挂载 route family —— `facet/index.js:356` 已挂载，本地 3/3；
- shard5：`test/facet-plugin-host.test.mjs` ac-oct-2 分类 —— 本地 34/34。

## 但最新快照仍红（run 49584190291，headSha 06b1a040e2，已 completed）

失败 job 3 个：
1. `lint`：`busyAgedOut` 未用变量 —— 分支 `86969ec38` 已修；本地
   `npx @biomejs/biome check .` → **rc=0**（4126 files，53 warnings，0 error）。
2. `unit (shard 2/8)`：`scripts/test-official-locale-gate.mjs`
   `packs/knowledge/manifest.json: en.skills['knowledge-admin'].description missing`
3. `unit (shard 3/8)`：`scripts/test-pack-surfaces.mjs`
   `packs/memory/manifest.json` / `packs/knowledge/manifest.json`：
   `skill_content_invalid: skill content must be a non-empty string of at most 65536 characters`

## 本工作树可复现（不是快照差异）

```
node --test scripts/test-official-locale-gate.mjs   → rc=1  tests 5 / pass 4 / fail 1
node --test scripts/test-pack-surfaces.mjs          → rc=1  tests 27 / pass 25 / fail 2
```

全仓核过：11 个 pack 里只有这两包缺 `i18n.en.skills`；memory-admin / knowledge-admin
两条 `skills[]` 也都没有内联 `content`。

## 根因（已定位到行）

`c4d246619`（在 origin/main 上）给两份 manifest 加了 `skills[]` 声明，但没给：
- `packs/memory/manifest.json:32` skills[]、`:5` i18n —— 缺 `skills[0].content` 与
  `i18n.en.skills['memory-admin'].description`；
- `packs/knowledge/manifest.json:33` skills[]、`:5` i18n —— 同样缺
  `knowledge-admin` 的 content 与 en description。

校验器在 `lib/pack-manifest.js:2431`；同仓先例 `packs/crm-desk-suite/manifest.json`
（内联 content 与 `skills/<name>/SKILL.md` 并存）。

## 为什么这轮不能修

白名单四根 `.github/workflows/ / e2e/ / scripts/ / test/` 不含 `packs/`。
改闸（locale gate / pack-surfaces）等于绕过失败，proposal 明令禁止；且两条闸的判据是
仓库明写契约（locale gate 头注：英文访客不得回落到中文；pack-surfaces：
「bootstrap pack 自身必须过真校验器」）。

## 关联事实（给调度岗）

- 同一对文件已被在途 change `memory-knowledge-admin-surface` 的 1.1/1.2 卡点名
  （`openspec/changes/memory-knowledge-admin-surface/tasks.yaml`），修复面本就归它。
- 该 change 两张卡的验收 `node scripts/check-skill-structure.mjs --pack packs/memory|knowledge`
  当前 **rc=0**——它的判据在真实缺陷上触发不了（criterion-must-fire-on-real-data）。
- `node scripts/check-facet-image-modules.mjs` → rc=0（r3 遗留的 Dockerfile 缺口已不红）。

## 解除条件（二选一）

1. 把 `packs/memory/manifest.json`、`packs/knowledge/manifest.json` 加进本卡白名单；或
2. 派给 `memory-knowledge-admin-surface`（它的 1.1/1.2 已覆盖这两个文件），并把验收换成
   `node --test scripts/test-official-locale-gate.mjs && node --test scripts/test-pack-surfaces.mjs`。

修复内容即：`skills[0].content` 内联 SKILL.md 正文（≤65536 字符）+
`i18n.en.skills['<name>'].description` 英文一句。改完上两条测试应 rc=0（红→绿对照）。
