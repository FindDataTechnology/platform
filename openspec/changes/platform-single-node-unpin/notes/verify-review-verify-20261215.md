# Verifier evidence — bl-platform-single-node-unpin--review-verify

- verdict: **unknown**
- byRole: verifier (deterministic tide-regate --role verifier)
- at: 2026-12-15T08:10:00Z

## checks
- file-whitelist: pass — 2 path(s) outside derived scope — recorded, not blocking
- ci: unknown — CI: in_progress
- acceptance: pass
- openspec: pass

## reproduce
`node scripts/tide-regate.mjs bl-platform-single-node-unpin--review-verify --role verifier`

## acceptance raw runs (2026-12-15 08:05 CST)

### 1.1 taint-cleared
```
kubectl --context cheap describe node cheap-7 | grep -v 'disk-pressure'
→ RC=0, Taints: <none>, DiskPressure False
```
Structurally green regardless of taint state (grep -v is no-op filter).

### 1.2 platform-running
```
kubectl --context cheap get pods -n fd-prod -l app=platform --field-selector status.phase=Running
→ RC=0, "No resources found in fd-prod namespace."
```
Empty match — real label is app.kubernetes.io/name=platform, selector matches 0 pods.

### 2.1 node-selector-unpinned
```
kubectl --context cheap get deploy -n fd-prod platform -o jsonpath='{.spec.template.spec.nodeSelector}'
→ RC=0, {"kubernetes.io/hostname":"cheap-7"}
```
nodeSelector STILL pinned to cheap-7 — change not implemented.

### 3.1 platform-running-on-multi
Same as 1.2 — empty match, RC=0.