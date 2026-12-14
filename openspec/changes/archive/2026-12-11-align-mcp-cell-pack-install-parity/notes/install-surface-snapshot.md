# 安装面快照契约（snapshot `cellmcp-install-layers/1`）

采集与判定分开：`tmp/probe-install-layers.mjs` 在 cell 容器里**只读**采集，
`scripts/verify-cellmcp-rollout.mjs` 只吃快照做判定。判据（parity / 缺层点名）不依赖
better-sqlite3 与 js-yaml——本机 `node_modules` 为空时也能跑。

采集端 NDJSON：一行一个 cell，逐行喂给判定端
`node --input-type=module < tmp/probe-install-layers.mjs | node scripts/verify-cellmcp-rollout.mjs -`。

## 字段

| 字段 | 含义 |
|---|---|
| `schema` | 固定 `cellmcp-install-layers/1` |
| `cell` | cell id（目录名） |
| `ownerEmail` | 该 cell 的 registry 凭据邮箱；无凭据行时 `null`（不猜） |
| `extensionConfigs[]` | `{name,type,enabled,source,origin,requiredGroups,url,credentialRef,configKeys}`——只抽 url / credentialRef / 键名，**不含 headers 值** |
| `installedPacks[]` | `{packId,name,version,source,manifest:{name,mcpServers:[{registryName,allowTools,fullSurface}]}}`——manifest 剪到 mcpServers |
| `userPresets[]` | `{id,name,mcpServers:[name]}` |
| `registryCredentials[]` | `{email,expiresAt,stale,source}`——**token 永不出现在快照里** |
| `toolFilter` | `{path,readable,mcpTools,byPreset}`，原样保留 `tool-filter.json` 的映射 |
| `patch` | `{path,exists,readable,servers[]}`；读不了 ⇒ `readable:false`（**不等于 0 个 server**） |
| `runtime` | 可选，`{byServer:{server:count},connectState:{server:{state,toolCount,lastError}}}`——child 注册表事实，**只作传输轴** |

## 判定口径

- 五个安装层：`pack` / `config` / `credential` / `exposure` / `patch`。
  `status ∈ present | missing | n/a | unknown`；`unknown`（读不到）不计为 `missing`，但压住 `ok`。
- `parity`：跨 cell 比对目标 server 在 `installed_packs.manifest.mcpServers[].allowTools`
  的名称集合与数量；缺包的 cell 记 `absent`（点名），不算"集合不同"。
- `runtime` / `connectState` / `lastError` 只进 `transport` 段，**永不计入** `gaps`，
  也永不影响 `installComplete`（spec: 安装面与运行时注册分开判定）。
- `gaps` 是扁平的具名串（`<cell> <layer>: <server>[/<tool>]`），不输出"缺 N 个工具"这种汇总数。

## 复跑

判定端零依赖（本机 `node_modules` 为空时也跑得动）：

```
node --test scripts/verify-cellmcp-rollout.mjs                 # 14 条 selftest
node scripts/verify-cellmcp-rollout.mjs \
  --snapshot openspec/changes/align-mcp-cell-pack-install-parity/notes/fixtures/reconstructed-slice10-3cell.ndjson \
  --pack sZCzVC4Jg6NOdg5JfdPFdQ \
  --expect-tools create_commitment,get_commitment,get_verdict,mark_stale_verdicts,record_verdict,register_criterion
```

采集端（cell 容器内，或有 better-sqlite3 的机器加 `--lib-dir`）：

```
node --input-type=module < tmp/probe-install-layers.mjs        # 容器里：默认扫 /data/cells
node tmp/probe-install-layers.mjs --root /data/cells --out /tmp/layers.ndjson
node tmp/probe-install-layers.mjs --runtime <child-registry.json>   # 传输轴另喂
```

`notes/fixtures/reconstructed-slice10-3cell.ndjson` 是按
`notes/2026-12-08-slice10-install-layers.txt` 对照表**复刻**的三 cell 快照（不是线上 dump：
线上 dump 留在 pod 上；这里复刻是为了让正/负对照可离线复跑）。复刻用的 sqlite 行由
`sqlite3` 按 `db.js` 的 `CREATE TABLE` 建表后灌入，再经探针真实读库产出，不是手写的 JSON。

