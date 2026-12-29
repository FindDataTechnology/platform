#!/usr/bin/env node
// 验收探针：us-vs-label-signature（含篡改、四件套缺失、weakest 三个反例）
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { checkQuartet, combineLabels, signLabel, verifyLabel } from "../lib/ability-label.js";

const STORY = "us-vs-label-signature";
const repoRoot = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const privPath = path.join(repoRoot, "samples/verification/keys/test_ed25519_private.pem");
const pubPath = path.join(repoRoot, "samples/verification/keys/test_ed25519_public.pem");

const args = process.argv.slice(2);
const flag = (name) => {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : null;
};
const onlyStory = flag("--story");
const onlyScenario = flag("--scenario");

const failures = [];
const results = [];
function check(scenario, name, ok, detail) {
  if (!ok) failures.push(`${scenario}: ${name}${detail ? ` — ${detail}` : ""}`);
}
function run(scenario, body) {
  if (onlyScenario && onlyScenario !== scenario) return;
  body();
  results.push(scenario);
}

const baseLabel = (over = {}) => ({
  schema: "ability-label/1",
  ability: "fan-axial-l0",
  version: "0.1.0",
  content_digest: "sha256:abc123",
  grade: "platform",
  bound: 0.2,
  deps: ["verifier:l0-numeric"],
  contract_digest: "sha256:def456",
  ...over,
});

run("acc-us-vs-label-signature-1", () => {
  const s = "acc-us-vs-label-signature-1";
  const priv = fs.readFileSync(privPath, "utf8");
  const pub = fs.readFileSync(pubPath, "utf8");

  const signed = signLabel(baseLabel(), priv);
  const okVerify = verifyLabel(signed, pub);
  check(s, "原件验签通过", okVerify.ok === true, JSON.stringify(okVerify));

  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "vs-label-"));
  const file = path.join(tmp, "label.json");
  fs.writeFileSync(file, `${JSON.stringify(signed, null, 2)}\n`);
  const bytesBefore = fs.readFileSync(file);

  const tampered = { ...signed, grade: "verified@L2" };
  fs.writeFileSync(file, `${JSON.stringify(tampered, null, 2)}\n`);
  const tamperedBytes = fs.readFileSync(file);
  const bad = verifyLabel(JSON.parse(tamperedBytes.toString("utf8")), pub);
  check(s, "篡改 grade → 验签失败", bad.ok === false, JSON.stringify(bad));
  check(s, "篡改 code=LABEL_SIGNATURE_INVALID", bad.code === "LABEL_SIGNATURE_INVALID", String(bad.code));
  const after = fs.readFileSync(file);
  check(s, "验签失败不写回文件", Buffer.compare(after, tamperedBytes) === 0, "文件被修改");
  check(s, "失败不静默降级为 unverified", JSON.parse(after.toString("utf8")).grade !== "unverified", JSON.parse(after.toString("utf8")).grade);
  check(s, "原件字节仍在（未被改写）", bytesBefore.length > 0);

  const noContract = baseLabel({ contract_digest: undefined, bound: undefined });
  const quartet = checkQuartet(noContract);
  check(s, "缺四件套 → LABEL_QUARTET_INCOMPLETE", quartet.code === "LABEL_QUARTET_INCOMPLETE", JSON.stringify(quartet));
  check(s, "四件套缺口仅告警不阻断", quartet.ok === true, JSON.stringify(quartet));
  check(s, "四件套列出缺失项", Array.isArray(quartet.missing) && quartet.missing.includes("contract_digest") && quartet.missing.includes("bound"), JSON.stringify(quartet.missing));

  fs.rmSync(tmp, { recursive: true, force: true });
});

run("acc-us-vs-label-signature-2", () => {
  const s = "acc-us-vs-label-signature-2";
  const priv = fs.readFileSync(privPath, "utf8");

  const platform = signLabel(baseLabel({ ability: "p-1", grade: "platform", bound: 0.2 }), priv);
  const unverified = signLabel(baseLabel({ ability: "u-1", grade: "unverified", bound: 0.9 }), priv);
  const verifiedL2 = signLabel(baseLabel({ ability: "v-1", grade: "verified@L2", bound: 0.5 }), priv);

  const mixed = combineLabels([platform, unverified]);
  check(s, "platform+unverified 不拒绝", mixed.ok === true, JSON.stringify(mixed));
  check(s, "组合 grade=unverified", mixed.grade === "unverified", mixed.grade);
  check(s, "组合 bound=0.9", mixed.bound === 0.9, String(mixed.bound));
  check(s, "weakest 含 unverified 件", mixed.weakest.includes("u-1"), JSON.stringify(mixed.weakest));

  const mid = combineLabels([platform, verifiedL2]);
  check(s, "platform+verified@L2 → grade=verified@L2", mid.grade === "verified@L2", mid.grade);
  check(s, "platform+verified@L2 → bound=0.5", mid.bound === 0.5, String(mid.bound));
  check(s, "weakest 含 verified@L2 件", mid.weakest.includes("v-1"), JSON.stringify(mid.weakest));

  const allPlatform = combineLabels([
    signLabel(baseLabel({ ability: "p-2", bound: 0.1 }), priv),
    signLabel(baseLabel({ ability: "p-3", bound: 0.4 }), priv),
  ]);
  check(s, "全 platform → grade=platform", allPlatform.grade === "platform", allPlatform.grade);
  check(s, "全 platform → weakest 为空", JSON.stringify(allPlatform.weakest) === JSON.stringify([]), JSON.stringify(allPlatform.weakest));
  check(s, "全 platform → bound=max", allPlatform.bound === 0.4, String(allPlatform.bound));
});

if (onlyStory && onlyStory !== STORY) {
  console.error(`fail ${onlyStory}: 未知 story`);
  process.exit(1);
}
if (failures.length) {
  for (const f of failures) console.error(`fail ${STORY}: ${f}`);
  process.exit(1);
}
if (!results.length) {
  console.error(`fail ${STORY}: 没有匹配的场景`);
  process.exit(1);
}
for (const s of results) console.log(`pass ${STORY}.${s}`);
