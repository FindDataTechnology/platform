# ac-oct-1 双宿主对拍证据 — 2026-12-11

判据（product-blueprints/facet-core.yaml ac-oct-1）：同一 git tag 打出的安装包，
两宿主部署后 `--version` 同版本、包 sha256 相同、`plugin list` 集合差 = 两份清单的差集。

## 装置

- 包：`npm pack` 自 `facet/cli`（含 `dist/board/index.js`，facet-core-package 成果），`finddatatechnology-facet-0.5.5.tgz`
- Host A：macOS（本机），`/tmp/facet-hostA-27301`，`npm install <tgz>`
- Host B：windows-admin（mesh 100.64.0.10），`C:\Users\chengsi\facet-hostB`，同一 tgz（scp 传输后装）

## 结果（逐项）

| 判据 | Host A (macOS) | Host B (windows) | 一致 |
|---|---|---|---|
| tgz sha256 | `ae45141ff98dabbb688e4e5f557668fa6c4f7ee3662b9f0b77ccbf33c0dfef1a` | 同值（PowerShell Get-FileHash） | ✅ |
| `facet version` | `0.5.5` | `0.5.5` | ✅ |
| `facet plugin list --json` | `{ok:true, core:null, plugins:[]}` | `{ok:true, core:null, plugins:[]}` | ✅（差集 = ∅ = 两份空清单的差集） |

## 复跑

```bash
cd facet/cli && FACET_ESBUILD=... FACET_JS_YAML=... FACET_RUN_CARD_SCHEMAS=... node ../../scripts/build-facet-cli.mjs
cd facet/cli && npm pack --pack-destination /tmp && shasum -a 256 /tmp/finddatatechnology-facet-0.5.5.tgz
scp /tmp/finddatatechnology-facet-0.5.5.tgz win:C:/Users/chengsi/
ssh win "powershell -Command \"(Get-FileHash C:\\Users\\chengsi\\facet-0.5.5.tgz -Algorithm SHA256).Hash.ToLower()\""
ssh win "powershell -Command \"Set-Location C:\\Users\\chengsi\\facet-hostB; & 'C:\\Program Files\\nodejs\\node.exe' node_modules\\@finddatatechnology\\facet\\dist\\facet.js plugin list --json\""
```

## 备注

- Host B 的 node 是 v24.15.0（Host A v26.13.0）——版本不同不影响判据（判的是同一包同一行为）。
- 两侧 plugins 均为空：未装插件时的初始态，符合「plugin list 的集合差恰好等于两份插件清单的差集（两份都空 ⇒ 差集空）」。
