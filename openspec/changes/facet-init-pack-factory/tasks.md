# Tasks

## 1. init 子命令

- [x]1.1 `facet/cli/facet.js` 加 `init` 子命令：`--repo <dir>`（默认当前目录）、`--goal "..."`、`--out <dir>`、`--factory tide|default`。
- [x] 1.2 扫仓前取远端 main 基线（`git -C <repo> fetch && rev-parse origin/main`），缺口判定基于远端。

## 2. 会话产出

- [ ] 2.1 用 C1 内核会话运行层起构造师/提案岗会话，喂"扫这个仓、按 tide proposer 纪律立草稿"。
- [ ] 2.2 收集产出：蓝图 draft（v2 方言）+ 一批 change 草案（proposal/specs/tasks）。
- [x] 2.3 依赖缺失（构造师 pack 未装）时明确报错，不静默降级。

## 3. 校验与交付

- [ ] 3.1 每个 change 草案跑 `openspec validate --strict`；蓝图草案跑既有蓝图校验链；未过不交付。
- [ ] 3.2 只写草稿（`--out` 目录或既有草稿池），不直接批准/铸造/上架/实例化。

## 4. 验收

- [ ] 4.1 对一个真实仓跑 `facet init`，产出过 `--strict` 的 change 草案 + 被蓝图校验接受的 draft，且市场/实例化路径无新对象。
- [ ] 4.2 对本地落后树跑，仍以远端 main 判定（负例验证）。
- [x]4.3 `openspec validate facet-init-pack-factory --strict` 通过。
