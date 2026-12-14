# audit-ledger-plugin 验证补记（2026-12-11 18:13 CST）——收编后的复验

承接 `verify-20261211-180132.md`（原 `paas-tide-auditverify-wt` 工作树已被 tide 收编，证据随归档进来）。
本文件只补两件事：①基线 CI 的最终结论；②R1/R2 修复后在新树/新快照上的复验。

## 1. 基线 CI（72d9c458a / snapshot 5cdd36c1）最终结论

`gh run view 48757105116 --repo FindDataTechnology/platform` → **conclusion = failure**（18:09 CST 完成）。
14 个 job：gates / unit 1,3,4,5,7,8 / e2e 1,2,3,4 / dsh 全绿；**unit (shard 2/8) 与 unit (shard 6/8) 红**。
归因见主记录 §1.2：R1 = 本 change 缺 `i18n.en`（真缺陷）；R2/R3 = 基线既存（snapshot 不推 `openspec/changes`、探针未随船）。

## 2. 修复复验（收编后）

### R1 —— `7644b4a7e` 补 `i18n.en`

```bash
$ node --test scripts/test-official-locale-gate.mjs
ℹ tests 5  ℹ pass 5  ℹ fail 0        # EXIT=0
```

（修复前同命令 exit 1：`packs/audit-ledger/manifest.json: i18n.en overlay missing`。）

### R2 —— `27d9ee0b2` 分类清单迁入蓝图（测试不再读 `openspec/changes/**`）

在 `64a3d6476` 的隔离 worktree 里**删掉 `openspec/changes`**（模拟公开快照内容）后复跑：

```bash
$ git worktree add --detach /tmp/verify-fix 64a3d6476 && cd /tmp/verify-fix
$ rm -rf openspec/changes
$ node --test test/facet-plugin-host.test.mjs      # ℹ tests 29  ℹ pass 29  ℹ fail 0  (EXIT=0)
$ node --test test/audit-ledger-plugin.test.mjs    # ℹ tests 8   ℹ pass 8   ℹ fail 0  (EXIT=0)
```

（修复前同一模拟：27/29，2 条 ENOENT —— 见主记录 §1.2 R2。）

### 新快照内容核验（不是看本地，是看 GitHub 树）

对 snapshot `8fc0837e1`（源自 gitee `7644b4a7e`）：

```bash
$ gh api "repos/FindDataTechnology/platform/contents/packs/audit-ledger/manifest.json?ref=8fc0837e1" --jq .content | base64 -d
  "i18n": { "en": { "name": "Audit ledger plugin", … } }        # 在
$ gh api "repos/FindDataTechnology/platform/contents/product-blueprints/facet-core.yaml?ref=8fc0837e1" --jq .content | base64 -d | grep -c allowlist
2                                                                 # 在
```

## 3. 新快照的 CI（判完成以这个为准）

| run id | workflow | 18:13 CST 状态 |
|---|---|---|
| **48760287053** | `CI` | **in_progress**（待结论；这是 8fc0837e1 的裁决 run） |
| 48760287218 | `image-build-check` | completed / **success** |
| 48760287096 | `image` | in_progress |

复跑：`gh run view 48760287053 --repo FindDataTechnology/platform --json status,conclusion,jobs`

## 4. 仍未修（文档，task 1.3）

- `packs/audit-ledger/README.md:7`：`curl -s localhost:3100/audit/events` —— 端口不对（facet 默认 8080，board 3210）。
- `packs/audit-ledger/README.md:19-20`：「卸载（remove）后……会落到 SPA 兜底」—— 与墓碑实现相反，实测卸载后 404。

## 5. 本补记的判决

- 机制验收（ac-pad-1/2 的真实判点、墓碑跨重启、核心零写入增量 0）：**PASS**（主记录 §4）。
- CI：基线 run 48757105116 = **failure**；收编后修复已进快照 8fc0837e1，**待 run 48760287053 结论**。
  在它绿之前，本 change 按硬判据**不能记「CI 绿」**。
- task 1.3（README 与实测一致）：**FAIL**，两处见上。
