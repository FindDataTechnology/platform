# 设计：gate-snapshot-pin-discipline

## Context

tide gate 的四检里，`ci` 是唯一一条把外部世界的结论搬进判定的检查。它今天的三条路径（判据文件、
GitHub slug 直查、gitee→公开镜像快照映射）都只解决「去哪问」，没有解决「问到的是不是这一笔」。
`--ci-snapshot` 把结算钉到一张快照上（peer 并行推 main 不再把批量结算肢解成 unknown，
`41395cdd3`），这一层是对的；缺的是**这张快照与被判提交的关系必须被证明**。

已实测的反例（2026-12-12，本仓对象库）：公开镜像最新快照基线 `2440f93fa` 是 HEAD
`d764789bf` 的祖先（`is-ancestor 2440f93fa d764789bf` rc=0），反向 rc=1。也就是说那张快照绿
的是**更旧**的树，而 `settle-collected.mjs:95` 会把它当作今天每一张 ready 卡的 CI 判据。

## Goals

1. 任何一条被 gate 采用的 CI 结论，都能说出「绿的是哪棵树、被判的是哪一笔、关系是什么」。
2. 关系不成立或读不出时，结论是 `unknown`（或 regate exit 2），绝不当 pass。
3. 关系证明是纯函数 + 一次真实 git 祖先查询，可在 8GB 机器上跑，不新增常规网络路径。

## Decisions

### D1 关系方向：`J ≤ B` 才是覆盖

树 `B` 含 `J` 的改动 ⇔ `J` 是 `B` 的祖先。所以 `covers` 的判据是
`git merge-base --is-ancestor <judged> <snapshotBase>` 返回 0；`equal` 是它的特例。
反向成立的 `base_of` 只说明「被判提交比快照新」——恰恰是今天这个反例的形状，必须拒绝。

被否方案：「快照更晚必然覆盖」假设。实测反例直接证伪。

### D2 证明源：真实 git 对象，不用提交消息前缀

`server/tide-gate-probes.js:361-373` 的 `mapThroughSnapshot` 按「提交消息里含 7/9 位前缀」
找快照提交。它只能回答「有没有一条消息提到过这个 sha」，不能回答祖先关系；7 位前缀还可能撞上
另一笔。新判据 MUST NOT 复用它的匹配结果作为覆盖证明。

### D3 快照基线从哪来

- 默认：`gh api repos/<slug>/commits/<snapshotSha> --jq .commit.message`，取首行
  `snapshot: paas <ref> <sha>` 的 `<sha>`（ref 槽不参与判定，`gitee/main`/`origin/main` 等价）。
  契约在 `docs/opensource-release.md:69`，形状由 `scripts/test-snapshot-message-map.mjs` 钉住。
- 显式：`--ci-snapshot-base <sha>` 覆盖自动读取，供离线/镜像不可达时使用。
- 读不到 / 解析不出：`unproven`，regate exit 2。MUST NOT 猜一个基线。

### D4 退出码：拒绝用 2，不用 1

与 `scripts/check-snapshot-base-lineage.mjs` 的约定一致：0 判过、1 判不过、2 判不出。
覆盖证明失败属于「判不出」——不能写成「判过且失败」，否则下游会把一次工具能力缺失读成代码缺陷。

### D5 证据形状：`snapshotPin` 四字段

```js
{ snapshotSha, snapshotBaseSha, judgedSha, relation }   // relation ∈ equal|covers|branch_point|base_of|unrelated|unproven
```

写进 ci 检查的 `evidence`；`gateEventDetail` 的 `compactEvidence` 对字符串截 400 字，四字段
都是短 sha，原样存活。gate 的 `gateEvidenceComplete` 语义不动——`snapshotPin` 是审计证据，
不是第五道检查。

### D6 词表不动

`ci` status 仍然只有 `pass | fail | unknown | not_applicable`。覆盖不成立 = `unknown`，
不新增第五个词，避免 dashboard / ledger 的读者按旧词表漏读。

## 纯判据契约（`server/tide-snapshot-pin.js`）

```js
// isAncestor(ancestorSha, descendantSha) -> true|false|null   // null = 读不出
snapshotRelation({ judgedSha, snapshotBaseSha, isAncestor })
// -> { relation, ok, reason }
//    equal      judged === base
//    covers     isAncestor(judged, base) === true
//    base_of    isAncestor(base, judged) === true
//    unrelated  两者都 false
//    unproven   任一 sha 缺失/非法，或 isAncestor 返回 null

parseSnapshotBaseFromMessage(message) // -> sha|null（取首行 snapshot: paas <ref> <sha>）
ciVerdictForRelation(relation, run)   // -> { status, reason, snapshotPin }
//    equal|covers            -> run.status（pass|fail），带 snapshotPin
//    base_of|unrelated       -> unknown，reason 点名两 sha，带 snapshotPin
//    unproven                -> unknown，reason 说明缺哪一项
```

## Risks

- **批处理从 pass 变 unknown**：这是本变更的预期收紧。迁移路径见下。
- **`gh api` 在 regate 里多一跳**：只在带 `--ci-snapshot` 时发生，且已解析过的 40 位 sha 一次
  调用；失败即 unproven，不重试。
- **branch_point 关系依赖 `gitee/main` 新鲜度**：本地 ref 落后时 `isAncestor` 会误判 unrelated。
  reason 里点名 `gitee/main` 的 sha，操作者一眼能看出是 ref 旧。

## Migration

1. 落地后第一次 `settle-collected`：若快照早于本批收集，整批 exit 2（reason 含两个 sha）。
2. 正确操作：合并后重切一张快照再结算；或显式
   `node scripts/settle-collected.mjs --snapshot <sha> --ci-snapshot-base <mergedSha>`（同一笔时）。
3. 已结算卡不回溯重判；需要重判时 `tide-regate` 单卡执行，关系不成立会如实 exit 2。
