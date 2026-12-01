# Design

## Context

- `lib/agent-serving.js::setAgentPaused`（第 530 行）：`GET /api/agents{agentPath}` → 改 `metadata.paused` → `upsert(doFetch, PUT path, POST /api/agents/register, entry)`。
- `upsert`（第 128 行）：`PUT`；**仅当 `put.status === 404` 才** `POST register`；其它任何失败直接抛 `registry PUT ... failed (status)`。
- registry 的 PUT 校验比它自己的 GET 返回**更窄**（GET 展开的 entry 带 proxy 字段，PUT 拒收）——已记录的 live finding（`gateway/packs.js` ~3662："GET-expanded entry carries proxy fields PUT rejects, 422 model_attributes_type"）。
- **对照**：config-update 路径（`gateway/packs.js` ~3660）对 PUT **任何 `!put.ok`** 都回退到 `/api/agents/register`（注释明示"the exact ladder setAgentPaused 本就该走"）。⇒ `setAgentPaused` 的 `upsert` 缺这条 ladder，是它与 config 路径的不对称。
- registry PUT 是**整份替换**语义（故 setAgentPaused/config 都 GET-merge-PUT，不能窄写否则丢字段）——因此**不能**用"只 PUT metadata.paused 窄载荷"绕过，正解是补 fallback。
- `upsert` 也被 `deployToRegistry`（~947）用——改它需保证对该调用者同样安全（它在新建/更新部署入口，422 回退 register 同样是正确恢复）。

## Goals / Non-Goals

**Goals:**
- `setAgentPaused` 在 PUT 因形状（422）被拒时仍能成功（回退 register），pause/resume 真可用。
- 与 config 路径的写时阶梯对齐（同一失败模式同一恢复）。

**Non-Goals:**
- 不改 registry 服务本身（PUT 校验规则）；不做窄载荷 PUT（会丢字段）；不改鉴权/租户语义；不做批量。

## Decisions

### D1. `upsert` 对 PUT 的 422 也回退到 register（主修）

把 `if (put.status === 404) return registryCall(...register...)` 扩为 `if (put.status === 404 || put.status === 422)`（或统一 `put.status >= 400 && put.status < 500 && put.status !== 401 && put.status !== 403`，但最小且明确取 404|422）。理由：422 是「这份 PUT 载荷形状 registry 不收」，register 是 create-side 的宽松孪生；与 config 路径行为一致。备选（否决）：narrow payload——registry PUT 整份替换，窄写丢字段。

### D2. 不改 config 路径（它已对 !ok 全回退）

config 路径行为不动；本变更只补齐 `setAgentPaused/upsert` 的对称。

### D3. 失败分类保持

若 register 也失败，仍抛 `registry write failed (put.status/reg.status)` + 502（既有），不吞。401/403（鉴权）不误回退——按 D1 只对 404/422 回退，鉴权失败原样透传。

## Risks / Trade-offs

- [把真 422（载荷语义错）也当形状问题掩盖] → 限 404|422 两档、且 register 也失败时仍抛原名；可观测（日志）。可接受：config 路径已是同姿态，且这是既有记录的真实模式。
- [改共享 upsert 影响 deployToRegistry] → 同一恢复对新建/更新部署入口同样正确（422→register 本就是要走的路）；单测覆盖两调用者。

## Migration Plan

- 纯逻辑改动，无 schema/无数据。回滚=还原 upsert 一行。

## Open Questions

- 无（窄载荷已否决、回退条件明确、config 路径不动）。