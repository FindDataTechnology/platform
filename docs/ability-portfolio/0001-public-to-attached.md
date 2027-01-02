# 0001 · 从公有态到本地挂载：一次真实的五步

- 时间：2027-01-02
- 脚本：`scripts/ability-migration-drill.mjs`（schema `ability-migration-drill/1`）
- 对象：`artifact-building@1.1.1`（云端）与 `base-workspace-assembly@1.1.0`（本机 3155）
- 结论：五步全部符合预期；同一份 manifest 在本地重算的摘要与云端逐字节一致；远端读面在未带身份时 fail-closed（401）。

## 为什么记这一篇

"公有态 → 本地挂载"听着像一条流水线，但它中间有一次很容易被略过的判断：**你落盘的那份 manifest，跟云端对外承诺的那份，是不是同一份？** 如果不是，后面所有"同源同语义"的说法都是空的。所以这篇的重点不是"流程跑通了"，而是摘要对上了。

## 五步与真实返回

对着云端 `https://facet.finddatatech.cloud`、能力 `artifact-building`：

| 步骤 | 做了什么 | 真实结果 |
| --- | --- | --- |
| ① 公有态 | `GET /api/abilities/artifact-building` | `200`，带 manifest，摘要 `3920c16f…c141` |
| ② 本地 bundle | 落 `manifest.json` + 3 个内联 skill 正文 | `skills=3`，无引用缺失 |
| ③ 一致性 | 用内核 `abilityDigest` 从落盘 manifest 重算 | `3920c16f…c141` = 云端值，逐字节一致 |
| ④ attached | `planAbilitySet` + `applyAbilitySet` 生成 `ability-endpoints.json` | `mode=self`，`url=https://facet.finddatatech.cloud` |
| ⑤ 远端调用 | `GET /cloud-access/catalog` + `POST /cloud-access/decide`（不带身份） | 两个都 `401 ability_login_required` |

第 ⑤ 步的 401 不是失败，是**门口在正常工作**：云端读面本来就要求登录，未带身份时正确的行为就是被挡住，而不是"给个空目录"。这也是 `§13.24` 那条统一口径的现场证据。

## 本机实例的那一次，以及它暴露的两件事

同一个脚本对着本机 `http://127.0.0.1:3155`、能力 `base-workspace-assembly@1.1.0`：

- 摘要一致性同样通过：`c0576556eb8e…` 双向一致。
- `catalog` 返回 `200 count=0`（本机没有托管上架，只剩 `skipped` 明细），符合"本机不当云端用"的定位。
- `decide` 返回 **`503 token_secret_missing`**——本机没配 `FACET_ABILITY_TOKEN_SECRET`。报告原样记录，不当作通过：这是配置缺口，不是裁决结果。
- `bundle` 的 `skillRefs=["base-workspace-assembly"]` **解析不到**：该能力的技能是"引用"而非内联正文，而当前工作树是稀疏检出，`skills/` 没物化。报告里记成 `refsMissing`，而不是安静地落出 0 个文件。

这两条都是"演练本身发现的问题"，比"演练通过"更有用：前者说明本机实例要真做远端裁决，得先配 secret；后者说明 bundle 的完整性取决于引用能不能解析，而稀疏检出会让它静默变空——所以报告必须记 missing。

## 一步的失败意味着什么

| 哪一步红 | 含义 | 该去查什么 |
| --- | --- | --- |
| `public` | 拿不到公开条目/manifest | 能力 id 对不对；该能力是否只在登录后才可见 |
| `parity` | 落盘的 manifest 与注册表不是同一份 | 中间有没有被改写过（换行、字段序、trim）；`abilityDigest` 的规范化口径 |
| `attach` | 部署行生不出来 | `planAbilitySet` 的入参（name/mode/url 是否为空或非法） |
| `remote_catalog` | 既不是 200 也不是 401/403 | 服务是否 5xx；路由是否还在；网关是否拦在前面 |
| `remote_decide` | 脚本固定记"符合预期" | 只看 `code`：`login_required`＝门在工作；`token_secret_missing`＝本机缺配置；`ability_*`＝裁决逻辑在拒 |

## 复算

```bash
node scripts/ability-migration-drill.mjs \
  --base https://facet.finddatatech.cloud \
  --ability artifact-building \
  --out /tmp/ability-drill-prod
```

报告落在 `<out>/drill-report.json`，bundle 落在 `<out>/<id>@<version>/`。退出码 0/2 见 README。
