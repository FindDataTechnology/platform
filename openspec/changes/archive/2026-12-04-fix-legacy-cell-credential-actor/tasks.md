# Tasks

## 1. 证伪（红）

- [x] 1.1 在 `scripts/test-onboarding-hosted.mjs` 写网关级用例：`CELL_CREDENTIAL_LEGACY=1` 下，带共享 master + `{"email":"victim@cell.test","roles":["stock"]}` 打 `/api/roles/self`，断言 401 且受害者角色不变。
- [x] 1.2 写 `writeSelfAssignment` 单元用例：即使 `CELL_CREDENTIAL_LEGACY=1`，请求体也只有 `{roles}`；缺 `CELL_ID` 时本地 fail-closed。
- [x] 1.3 在未修复代码上跑红：网关用例收到 200（受害者被打成 `stock`），写路径用例看到 `email` 上行。证据：`node --test --test-name-pattern "legacy" scripts/test-onboarding-hosted.mjs` → 2 fail。

## 2. 修复（绿）

- [x] 2.1 `gateway/index.js` `/api/roles/self`：删除 legacy body-email 分支；共享 master 一律 401（`the legacy shared credential cannot write roles; a per-cell credential is required`）。
- [x] 2.2 `server/onboarding.js` `writeSelfAssignment`：移除 `CELL_CREDENTIAL_LEGACY` 分支，身份不上行；缺 `CELL_ID` 直接返回错误。
- [x] 2.3 复核调用方：仓内唯一调用方是 `server/routes/onboarding.js` 的 answers 路由；非 hosted 路径不受影响。`grep -rn "writeSelfAssignment\|/api/roles/self"` 无其它生产调用方。

## 3. 验收

- [x] 3.1 `node --test --test-name-pattern "legacy" scripts/test-onboarding-hosted.mjs` → 2/2 pass。
- [x] 3.2 `node --test scripts/test-onboarding-hosted.mjs scripts/test-cell-credential.mjs` → 7/7 pass（原有用例无回归）。
- [x] 3.3 `biome check gateway/index.js server/onboarding.js scripts/test-onboarding-hosted.mjs` → 无 error。
- [x] 3.4 `openspec validate fix-legacy-cell-credential-actor --strict` → valid。
