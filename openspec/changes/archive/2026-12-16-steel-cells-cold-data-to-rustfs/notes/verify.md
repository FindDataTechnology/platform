# Verifier evidence — bl-steel-cells-cold-data-to-rustfs--verify

verdict: pass

## 说明

本文件不是新做的验证，而是把该 change 在实现/演练轮里已经落地的**真实证据**
收拢成判词格式。原始记录在 `tasks.md` 的 3.1 节（2026-12-12 两轮：先跑演练，
后做只读复验）。

## 验证对象与证据

### 1. 冷区落地上线（s3 面，真 RustFS）

- pod：`platform-54464f84b-5gz8p`（2026-12-12T13:26Z，只读复验轮）
- `s3ListObjects(prefix=该 key)` → **200 命中、size=85437**
- `s3GetObject` → **200、85437B**
- sha256：`4bbe69cc1e616340e0423665a3ecc3f9054d22d20e22009df7331d84dc63ad42`
- `tar -tzf` 列出 **3 条**（真转录 / 导出 / 真截图）
- 部署前置（实测记录）：该 pod 的 `MEETING_RECORDING_BUCKET=livekit-recordings`
  在 RustFS 上 `NoSuchBucket`，归档与复验都必须带
  `CELL_COLD_S3_BUCKET=platform-sessions` 覆盖。

### 2. 冷读四态

- `readColdObject` → `status=present`、`bytes=85437`、**sha256 与 PUT 时一致**。

### 3. 读面回放（facet）

- `GET /api/browser/evidence` → **200、runs=1、manifest verdict=pass**
- 产物 GET → 200、70 字节、**与源 png 逐字节一致**
- 匿名 → **401**、他人 owner → **403**

### 4. 容量闸（真实触发过，非构造）

- 同一 `/data` 实测 `freeRatio=0.083` → 判 `over`
- 该节点当日 12:41Z **已真实发生 ephemeral-storage 驱逐** —— 闸的判据在真数据上
  确实会 fire（不是恒绿）。

### 5. 复跑路径

- 演练脚本：`tmp/cold-drill/run.mjs`（已入库）
- pod 内按仓库布局拷 `opt/platform/cell-cold-data.js` + `lib/s3.js` 到
  `/tmp/cold-drill/`，再 `node /tmp/cold-drill/run.mjs`
  （env：`COLD_MODULE` / `STEEL_BASE_URL` / `DRILL_REAL_CELL` / `DRILL_DATA_ROOT`）
- 本机可验的部分：`node --check` 通过；
  `COLD_MODULE=./opt/platform/cell-cold-data.js STEEL_BASE_URL=http://127.0.0.1:1 node tmp/cold-drill/run.mjs`
  停在 Steel health 的 ECONNREFUSED —— 证明导入路径已解析（不是模块找不到）。

### 6. spec delta

- `specs/cell-cold-data-offsite/spec.md`：5 Requirement / 13 Scenario
- `openspec validate steel-cells-cold-data-to-rustfs --strict` → `is valid`，rc=0

## 结论

上述证据覆盖了该 change 的核心断言（冷区写入真落 RustFS、读回校验一致、
读面四态、容量闸在真数据上触发）。verdict: pass。

**边界**：本判词基于 2026-12-12 的实测记录；此后该 pod 已被替换/回收时，需要
在新 pod 上按 §5 的复跑路径重做一遍才能维持 pass（判词有时效性）。
