# Tasks: verification-scaffold-label

- [x] 新增 `lib/ability-label.js`：`signLabel`/`verifyLabel` 用 `node:crypto` ed25519 + 键排序 canonical-json（签名覆盖除 `signature` 外全部字段），篡改返回 `LABEL_SIGNATURE_INVALID` 且不写回文件
- [x] 同文件 `combineLabels(labels)`：`grade` 取最弱（`platform`>`verified@L2`>`unverified`）、`bound=max`、`weakest` 列出低于 `platform` 的件 id，返回 `ok=true`（不拒绝）；`checkQuartet` 缺项返回 `LABEL_QUARTET_INCOMPLETE` 且仅告警
- [x] 新增 `scripts/ability-label-sign.mjs`（`--sign`/`--verify`/`--json`）与 `samples/verification/keys/` test-only 密钥对 + README（标注不可用于生产）
- [x] 新增 `scripts/probe-ability-label.mjs`：`acc-us-vs-label-signature-1`（原件验签通过；改 `grade` 后 `LABEL_SIGNATURE_INVALID` 且文件字节不变、不降级；缺 `contract_digest`→`LABEL_QUARTET_INCOMPLETE` 仅告警）
- [x] 同探针补 `acc-us-vs-label-signature-2`（`platform`+`unverified` 组合→`ok=true`、`grade=unverified`、`bound=0.9`、`weakest` 含该件；`platform`+`verified@L2`→`grade=verified@L2`；全 `platform`→`grade=platform`、`weakest=[]`）

## 收口

- [x] 本 change 的探针两条场景全绿
- [x] `node scripts/check-product-blueprint.mjs --strict product-blueprints/verification-scaffold.yaml` 与 `node scripts/check-story-acceptance-decl.mjs verification-scaffold-label` 通过
