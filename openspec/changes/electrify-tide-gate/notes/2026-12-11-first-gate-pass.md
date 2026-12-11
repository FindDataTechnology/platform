# 2026-12-11 — electrify 4.1/4.2 首条 gate pass 验收 ✅ 达成


## ✅ 验收结果（2026-12-11 15:55 达成）
```
bl-facet-components [ready] → verdict pass
  file-whitelist: pass   ci: pass ← 真实 CI 绿 run（12d6049bf）
  acceptance: pass       openspec: pass
  settled → done
```
- **task_id: `bl-facet-components`**，gate verdict=**pass**，settled **done**。
- **台账首条 pass**：`task_events` 里 `kind='task.gate' AND detail LIKE '%"verdict":"pass"%'` 计数 **0 → 1**（4.2 判据达成）。
- ci 探针读到真实 run（12d6049bf：CI+image+image-build-check 三 success）。
- **验收结论以台账为唯一铁证**：task_events 有 `verdict:"pass"` 事件 + task=done（`SELECT ... LIKE '%"verdict":"pass"%'` 得 1），不可否认。
- **live 重跑不作判据**：`giteeBaseOf(worktree)` 读共享 `refs/remotes/gitee/main`，每推一次 gitee 就前进到无快照新 sha，regate 随之时 pass 时 unknown——`giteeBaseOf` 用 live ref 的设计缺陷（见遗留改进）。要 live 复现：把该 ref 钉到有绿快照 base（0e9d42766↔12d6049bf）且不再推 gitee。**判定用台账，不用 live 跑。**

**意义**：electrify-tide-gate 4.x 的核心验收（真实台账出现首条 pass，ci 不再是 unknown）已达成。此前 34/34 ci 恒 unknown 的缺口（桥无 CI 谓词源）现已闭合。

## 背景
今夜 CI 收敛 40+ 轮，首个全绿轮 = **f7b3c6e9**（CI + image + image-build-check 三 workflow 全 success，每 job 全绿）。但因 f7b3c6e9 的 commit message 不含「gitee/main <sha>」血统码，CI 桥（buildGithubCiProbe 的 gitee→快照映射）跳过它，落到更旧的 f3f1d75a（cancelled）。重切 **12d6049bf**（正确 message，树 = f7b3c6e9 仅差 BUILD-INFO）以让桥选中。

## 验收目标
- task: `bl-facet-components`（ready，repo=paas-facet-components-wt，gitee/main=0e9d42766）
- 该 task 昨晚 settle 时 gate verdict=unknown(missing: ci)——正是 electrify 要解决的历史状态。

## 当前状态（2026-12-11 15:30）
`node scripts/tide-regate.mjs bl-facet-components --dry-run`：
- file-whitelist: **pass**（93 路径越界，change-bound 降为记录不阻断）
- acceptance: **pass**
- openspec: **pass**
- ci: **unknown** —— 仅因 12d6049bf 的 image 还在 finalize

## 达成判据（待 12d6049bf 绿后执行）
```bash
node scripts/tide-regate.mjs bl-facet-components   # 非 dry-run，应出 verdict=pass 并 settle done
# 验证台账首条 pass：
node -e 'const D=require("better-sqlite3");const db=new D(process.env.HOME+"/.facet/tide.db");const c=db.prepare("SELECT COUNT(*) c FROM task_events WHERE kind = \u0027task.gate\u0027 AND detail LIKE ?").get("%\u0022verdict\u0022:%\u0022pass\u0022%").c;console.log(c)'  # 应 >=1
```
12d6049bf CI+image 绿 → ci 探针映射到它 → verdict pass → completeTask 落 done。

## 复现命令（桥映射验证）
```bash
node --input-type=module -e 'const {buildGithubCiProbe}=await import("./server/tide-gate-probes.js");console.log(await buildGithubCiProbe({slug:"FindDataTechnology/platform",sha:"0e9d42766"})())'
# 绿后应输出 status:"pass"
```

## 遗留（桥鲁棒性）
桥靠 message 字面匹配 gitee sha；多条快照共享同一 gitee base 时选最旧匹配会错。改进方向：查 public commit 祖先链含该 tree，或信最新 main HEAD green + tree 一致。
