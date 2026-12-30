// 验证脚手架 · 标签与签名（D4）
// 分发不受约束、只受标注：platform / verified@L2 / unverified 三档标签可签可验；
// 未验件允许进入组合，但组合必须打 weakest。
import crypto from "node:crypto";

export const GRADES = Object.freeze(["unverified", "verified@L2", "platform"]);

function gradeRank(grade) {
  const i = GRADES.indexOf(String(grade ?? ""));
  return i < 0 ? -1 : i;
}

/** 键排序的确定性 JSON（签名对象）*/
export function canonicalJson(value) {
  if (value === null || typeof value !== "object") return JSON.stringify(value ?? null);
  if (Array.isArray(value)) return `[${value.map((v) => canonicalJson(v)).join(",")}]`;
  const keys = Object.keys(value)
    .filter((k) => value[k] !== undefined)
    .sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${canonicalJson(value[k])}`).join(",")}}`;
}

export function keyFingerprint(publicKeyPem) {
  const der = crypto.createPublicKey(publicKeyPem).export({ type: "spki", format: "der" });
  return `ed25519:${crypto.createHash("sha256").update(der).digest("hex").slice(0, 32)}`;
}

function payload(label) {
  const { signature, ...rest } = label ?? {};
  return canonicalJson(rest);
}

/**
 * 签名：覆盖除 signature 外全部字段，写回 signer 指纹。
 * @returns ability-label/1（新对象，不改入参）
 */
export function signLabel(label, privateKeyPem) {
  const key = crypto.createPrivateKey(privateKeyPem);
  const publicKeyPem = crypto.createPublicKey(key).export({ type: "spki", format: "pem" });
  const withSigner = { ...(label ?? {}), signer: keyFingerprint(publicKeyPem) };
  const signature = crypto.sign(null, Buffer.from(payload(withSigner), "utf8"), key).toString("base64");
  return { ...withSigner, signature: `base64:${signature}` };
}

/**
 * 验签。
 * @returns {{ok:true, signer}} | {{ok:false, code}}
 */
export function verifyLabel(label, publicKeyPem) {
  if (!label || typeof label.signature !== "string") return { ok: false, code: "LABEL_SIGNATURE_INVALID" };
  const expectedSigner = keyFingerprint(publicKeyPem);
  if (label.signer !== expectedSigner) return { ok: false, code: "LABEL_SIGNATURE_INVALID" };
  const raw = label.signature.replace(/^base64:/, "");
  const ok = crypto.verify(
    null,
    Buffer.from(payload(label), "utf8"),
    crypto.createPublicKey(publicKeyPem),
    Buffer.from(raw, "base64"),
  );
  return ok ? { ok: true, signer: label.signer } : { ok: false, code: "LABEL_SIGNATURE_INVALID" };
}

/**
 * 组合标签：grade 取最弱、bound 取最大、weakest 列出全部低于 platform 的件 id。
 * 不拒绝组合（分发自由、最弱环可见）。
 */
export function combineLabels(labels) {
  const list = Array.isArray(labels) ? labels : [];
  const grades = list.map((l) => String(l?.grade ?? "unverified"));
  const weakestGrade = grades.reduce((worst, g) => (gradeRank(g) < gradeRank(worst) ? g : worst), "platform");
  const bound = list.reduce((max, l) => Math.max(max, Number(l?.bound) || 0), 0);
  const weakest = list.filter((l) => String(l?.grade ?? "unverified") !== "platform").map((l) => l?.ability ?? null);
  return { ok: true, grade: weakestGrade, bound, weakest };
}

/** 四件套：标签 + 误差界 + 依赖清单 + 契约原文；缺项只告警，不阻断分发。 */
export function checkQuartet(label) {
  const missing = [];
  if (typeof label?.bound !== "number") missing.push("bound");
  if (!Array.isArray(label?.deps) || label.deps.length === 0) missing.push("deps");
  if (!label?.contract_digest) missing.push("contract_digest");
  if (missing.length) return { ok: true, code: "LABEL_QUARTET_INCOMPLETE", missing };
  return { ok: true, missing: [] };
}
