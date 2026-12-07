# kernel-status-2026-12-07

Change: `make-kernel-routes-host-consumed` (gitee/main `069a49dc`)

## 统计
- 总任务: 27 项（0.x: 3, 1.x: 2, 2.x: 2, 3.x: 2, 4.x: 1, 5.x: 2, 6.x: 2, 7.x: 1, 8.x: 2）
- 已勾: 12 项（1.1, 1.2, 2.1, 2.2, 3.1, 3.2, 5.2, 6.1）
- 未勾: 15 项（0.1, 0.2, 0.3, 4.1, 5.1, 6.2, 7.1, 8.1, 8.2 + 9.1 中的 6 条发布步骤）

## 分类
| 类别 | 项数 | 说明 |
|------|------|------|
| REAL_WORK | 5 | 0.1, 0.2, 0.3, 4.1, 5.1（需代码/决策/验证） |
| NOT_PUBLISHABLE | 1 | 6.2（版本 0.1.2→0.2.0 需 5.1+6.1 合入 + 4.1 落定） |
| BLOCKED_ENV | 3 | 7.1, 8.1, 8.2（需集群/上线） |
| DONE | 12 | 1.1, 1.2, 2.1, 2.2, 3.1, 3.2, 5.2, 6.1 + 9.1 中 1-5 步骤 |

## 5 项核实结果

### §4.1 option B 已合（paas gitee/main 有 `packages/facet-kernel/src/economic.js` 的 commit 1da8c4cc1）
**已实现** ✅
- `git log --oneline gitee/main | grep 1da8c4cc1` → `1da8c4cc1 kernel: option B - economic route is reference-only (from lane-en1/...)`
- `git show gitee/main:packages/facet-kernel/source-of-truth.json | grep -A 10 '"economic"'` → `form: "own-implementation"`（内核不再承担经济路由）

### §5.1 kernelCapabilities degraded+reason（grep `degraded` in `packages/facet-kernel/src/index.js`）
**已实现** ✅
- `ROUTE_MINIMA` 定义四路由最小可调用形状
- 每路由缺 exports 时：`ok: false, degraded: true, reason: "missing exports: ..."`
- economic 无 provider 时：`ok: false, degraded: true, reason: "no provider supplied (host must inject one)"`
- `kernelSummary()` 返回 `degraded` 映射（route → reason），`ok` 仅指真可用

### §6.1 对拍脚本存在（`scripts/check-facet-kernel-drift.mjs` + lane-ep28 已合入 70f461d10）
**已实现** ✅
- `git show gitee/main:scripts/check-facet-kernel-drift.mjs` 存在（三态退出码 0/1/2，版本漂移与文件漂移分开报）
- 提交 `69f4efea8 feat(facet-kernel): add §6.1 kernel drift check tool` 在 `70f461d10` 之前（lane-ep28 已合入历史）

### §6.2 package.json 版本（是否 0.2.0）
**缺** ❌
- `git show gitee/main:packages/facet-kernel/package.json` → `"version": "0.1.2"`
- 0.2.0 需：lane-ff（5.1+6.1）合入 gitee/main + 4.1 产品决策落定 + 对拍通过

### §7.1 chain-probes 内核条目（fd-infra github main）
**已实现但缺读者** ⚠️
- `git show github/main:tools/chain-probes.json` 有条目 `line: "谦面（底座内核）"`
- `state: "probe_only"`，`reader: { kind: "ci", repo: "fd-infra-deploy", workflow: "substrate-kernel-health.yml" }`
- `_note`: "仍记 probe_only：paas 侧 /api/ready 挂 kernel 出片后首轮绿再改 electrified"

## 结论
- 已落地核心代码：4.1(B选)、5.1、6.1、3.1、3.2、1.1、1.2、2.1、2.2、5.2
- 关键缺口：6.2 版本未 bump（依赖 5.1 合入 + 发布门）、7.1 仍 probe_only（需上线后 /api/ready 首轮绿）、8.1/8.2 受限部署
- 发布清单（§9.1）已完整列出，按序执行即可