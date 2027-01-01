// Harness 声明式制品（harness/1）——openspec: ability-cloud-split / us-wxr-harness-ephemeral-artifact。
//
// 为什么把 harness 写成「制品」而不是「环境里的一个常驻进程」：
//   - 制品（harness/1）是不可变声明：id + 协议 + 镜像摘要 + 工具面 + 资源档；
//   - 实例是按会话以该协议（ACP）拉起来的进程，release 即销毁；
//   - warm 池只是缓存（可缩到 0，见 agent-runner/session-plane/pool.js 的 shrinkToTarget / reapIdle）。
// 三者分开记账，才不会回到「每个 harness 常驻占一个槽位」的形状。
//
// 本模块只有纯函数（零依赖），可不带 node_modules 跑：
//   node --test lib/harness-artifact.test.mjs
// 校验口径（validateHarnessArtifact，任何一条缺/错都拒绝并指向字段）：
//   schema: "harness/1"
//   id: ^[a-z0-9][a-z0-9._-]{0,63}$
//   protocol: 非空字符串（如 "acp"）
//   imageDigest: "sha256:<64hex>" 或 "<repo>@sha256:<64hex>"
//   toolSurface: 非空数组，元素为非空字符串（工具名）
//   resourceProfile: 对象，cpu 与 memoryMiB 为 >0 的数字

export const HARNESS_ARTIFACT_SCHEMA = "harness/1";

const ID_RE = /^[a-z0-9][a-z0-9._-]{0,63}$/;
const BARE_DIGEST_RE = /^sha256:[0-9a-f]{64}$/;
const REF_DIGEST_RE = /^[^\s@]+@sha256:[0-9a-f]{64}$/;

const isObj = (v) => v !== null && typeof v === "object" && !Array.isArray(v);
const nonEmpty = (v) => typeof v === "string" && v.trim().length > 0;

export function isValidImageDigest(value) {
  return typeof value === "string" && (BARE_DIGEST_RE.test(value) || REF_DIGEST_RE.test(value));
}

/** 校验一份 harness/1 制品；返回 { ok, errors: [{ field, code, message }] }。 */
export function validateHarnessArtifact(artifact) {
  const errors = [];
  const fail = (field, code, message) => errors.push({ field, code, message });
  if (!isObj(artifact)) {
    fail("$", "HARNESS_ARTIFACT_NOT_OBJECT", "harness/1 制品必须是对象");
    return { ok: false, errors };
  }
  if (artifact.schema !== HARNESS_ARTIFACT_SCHEMA) {
    fail("schema", "HARNESS_ARTIFACT_SCHEMA_INVALID", `schema 必须为 '${HARNESS_ARTIFACT_SCHEMA}'`);
  }
  if (!nonEmpty(artifact.id) || !ID_RE.test(String(artifact.id).trim())) {
    fail("id", "HARNESS_ARTIFACT_ID_INVALID", "id 必填，且匹配 ^[a-z0-9][a-z0-9._-]{0,63}$");
  }
  if (!nonEmpty(artifact.protocol)) {
    fail("protocol", "HARNESS_ARTIFACT_PROTOCOL_MISSING", "protocol 必填（如 acp）");
  }
  if (artifact.imageDigest === undefined || artifact.imageDigest === null || artifact.imageDigest === "") {
    fail("imageDigest", "HARNESS_ARTIFACT_IMAGE_DIGEST_MISSING", "imageDigest 必填（sha256:<64hex> 或 <repo>@sha256:<64hex>）");
  } else if (!isValidImageDigest(artifact.imageDigest)) {
    fail("imageDigest", "HARNESS_ARTIFACT_IMAGE_DIGEST_INVALID", "imageDigest 必须是 sha256:<64hex> 或 <repo>@sha256:<64hex>");
  }
  if (!Array.isArray(artifact.toolSurface) || artifact.toolSurface.length === 0) {
    fail("toolSurface", "HARNESS_ARTIFACT_TOOL_SURFACE_MISSING", "toolSurface 必填且非空（工具名数组）");
  } else if (artifact.toolSurface.some((t) => !nonEmpty(t))) {
    fail("toolSurface", "HARNESS_ARTIFACT_TOOL_SURFACE_INVALID", "toolSurface 元素必须是非空字符串");
  }
  if (!isObj(artifact.resourceProfile)) {
    fail("resourceProfile", "HARNESS_ARTIFACT_RESOURCE_PROFILE_MISSING", "resourceProfile 必填（{ cpu, memoryMiB }）");
  } else {
    if (!(typeof artifact.resourceProfile.cpu === "number" && artifact.resourceProfile.cpu > 0)) {
      fail("resourceProfile.cpu", "HARNESS_ARTIFACT_RESOURCE_PROFILE_INVALID", "resourceProfile.cpu 必须是 >0 的数字");
    }
    if (!(typeof artifact.resourceProfile.memoryMiB === "number" && artifact.resourceProfile.memoryMiB > 0)) {
      fail("resourceProfile.memoryMiB", "HARNESS_ARTIFACT_RESOURCE_PROFILE_INVALID", "resourceProfile.memoryMiB 必须是 >0 的数字");
    }
  }
  return { ok: errors.length === 0, errors };
}

/** 按 id 解析到唯一运行时来源；重复/缺失/不合法都如实拒绝（不挑第一个凑合）。 */
export function resolveHarnessArtifact(artifacts, id) {
  if (!Array.isArray(artifacts)) return { ok: false, reason: "artifacts-not-array" };
  const hits = artifacts.filter((a) => isObj(a) && a.id === id);
  if (hits.length === 0) return { ok: false, reason: "unknown-harness", id };
  if (hits.length > 1) return { ok: false, reason: "duplicate-harness-id", id, count: hits.length };
  const check = validateHarnessArtifact(hits[0]);
  if (!check.ok) return { ok: false, reason: "invalid-artifact", id, errors: check.errors };
  return { ok: true, artifact: hits[0] };
}
