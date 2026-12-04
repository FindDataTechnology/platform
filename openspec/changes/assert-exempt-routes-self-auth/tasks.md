# Tasks

## 1. 分类豁免前缀（公开资源 vs 自鉴权机器门）

- [ ] 1.1 把 `AUTH_EXEMPT_PREFIXES` 拆语义：**公开资源**（设计上匿名、无数据，如 `/chart-assets/`、`/api/knowledge/public/`）与**自鉴权机器门**（必须自带凭据，如 `/api/ops/`、`/api/bots/relay/`、`/api/trial-exec`、`/api/actions/mandate-verdict`…）。可用 `AUTH_EXEMPT_PUBLIC` 子集或表内 `public:true`。
- [ ] 1.2 spec 豁免表行加一列区分（凭据 | fail-posture | 公开/自鉴权）。

## 2. 行为/结构断言

- [ ] 2.1 对每个**自鉴权**前缀：在 `server/routes/**`（+ gateway 等价面）找到注册该路径的处理器，断言处理体含自带鉴权证据：`secretMatches(`，或 `x-facet-token`/`bearer` 校验收敛到 `secretMatches`，且含「无凭据 → 非 2xx」分支（`if (!token)`/`!secretMatches(...)` 前的 40x/503）。
- [ ] 2.2 前缀无任何注册路由 → 红（死豁免/路径错）；有注册但无鉴权证据 → 红，指名 file:line。
- [ ] 2.3 对每个**公开**前缀：断言路径存在且语义为只读/无数据（不强求鉴权，但要防它被塞进写面）。可选：运行时对 loopback 可打项发无凭据请求断言非 2xx。

## 3. spec 与代码绑定

- [ ] 3.1 test 2 从「有非空文本」升级为「有文本 **且** 该前缀在代码中被 2.1 的证据覆盖」。
- [ ] 3.2 保持 test 1（集合相等）、test 3（无 `===`/`!==` Bearer）不变。

## 4. 验收与负例

- [ ] 4.1 `node --test scripts/test-auth-trust-boundary.mjs` 绿：现存 14+ 前缀全被正确分类并找到证据/标 public。
- [ ] 4.2 负例：加一个无注册路由的自鉴权前缀 → 红；加一个注册但无 `secretMatches`/无 401 分支的路由 → 红指名 file:line；恢复后绿。
- [ ] 4.3 真机：`curl -X GET /api/ops/pack-usage`（无 Bearer）→ 401（现有行为，门禁应归其为「自鉴权」，不误报）；`/chart-assets/…` 匿名可取（归 public，不要求鉴权）。
- [ ] 4.4 回归：现有三条 test 全绿；未因分类改动而放宽其它断言。