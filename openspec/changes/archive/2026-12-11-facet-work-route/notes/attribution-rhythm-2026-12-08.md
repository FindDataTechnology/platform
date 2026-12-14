# fd-infra-deploy attribution: lib/rhythm.js → kernel (scratch, not committed)

Status: **BLOCKED** in change `facet-work-route` (task 9.1). `fd-infra-deploy` is
another lane's tree and currently has unresolved merge conflicts (`git status`
shows `UU all-services/prod/*.yaml`, branch `lane-hi-reader-probes`). This lane
only commits its own worktree (`paas-facet-work`, branch `integrate/facet-work`)
and the root `openspec` repo (`ez1`), so the patch below is prepared for the
owner rather than applied in place.

## Patch (apply to fd-infra-deploy/tools/execution-module-attribution.json)

```diff
 {
   "module": "lib/rhythm.js",
-  "tier": "undecided",
-  "reason": "需人工判定：检查是否引用宿主私有概念",
-  "consumers": [],
+  "tier": "kernel",
+  "reason": "纯节奏/到期时间数学（every/daily 解析 + IANA 时区 DST 安全的下次到期），只 import node 内建，无宿主私有概念；work 路由的 cadence 语义在 paas 侧由它承接",
+  "consumers": ["cron.js", "server/cron-runner.js"],
   "precondition": null
 }
```

## Scratch verification

```
cp fd-infra-deploy/tools/{check_execution_module_attribution.py,execution-module-attribution.json} /tmp/attr-check/
# apply patch above to /tmp/attr-check/execution-module-attribution.json
cd /tmp/attr-check
PAAS_REPO=/Users/chengsishi/finddata/paas-facet-work python3 check_execution_module_attribution.py --ref gitee/main
→ FAIL
  - MISSING_IN_ATTRIBUTION: lib/subagent-metering.js (pure module not registered)
  - MISSING_IN_ATTRIBUTION: lib/zero-output-warn.js (pure module not registered)
exit=1
```

The two remaining failures are pre-existing baseline drift unrelated to
`lib/rhythm.js` (they are pure modules present at `gitee/main` but absent from
the attribution file). Unblock conditions: (a) `fd-infra-deploy` owner resolves
the merge and accepts this patch; (b) the attribution baseline adds the two
unrelated pure modules so the gate can return 0.
