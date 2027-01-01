// ── Ability deploy stamp (ability-deploy-stamp/1) ───────────────────────────
//
// 部署到任何宿主之前，制品必须带一枚校验戳：能力@版本@digest + 内核版本 + 宿主
// 档案摘要。宿主拒跑的理由只有几种，都写在这里，且**都是阻断**：
//   戳里的内核版本与宿主不同 → ability_kernel_mismatch（双解析器漂移的唯一解药）
//   制品 digest 变了          → ability_digest_mismatch（打包途中的静默改写）
//   宿主档案对不上            → ability_host_profile_mismatch（换了选址却没人发现）
//
// 纯函数：不 IO、不取时钟。

import { createHash } from "node:crypto";
import { canonicalJson } from "../packages/facet-kernel/src/ability.js";
import { normalizeAbilityHostProfile } from "../packages/facet-kernel/src/ability-host-profile.js";

export const DEPLOY_STAMP_SCHEMA = "ability-deploy-stamp/1";

export const STAMP_CODES = Object.freeze({
  INVALID: "ability_stamp_invalid",
  KERNEL: "ability_kernel_mismatch",
  DIGEST: "ability_digest_mismatch",
  VERSION: "ability_version_mismatch",
  HOST_PROFILE: "ability_host_profile_mismatch",
});

/** 宿主档案摘要：只对规范化后的声明取哈希，避免键序造成假漂移。 */
export function hostProfileDigest(profile) {
  return `sha256:${createHash("sha256").update(canonicalJson(normalizeAbilityHostProfile(profile))).digest("hex")}`;
}

/** 打戳。`hostId` 只是可读线索，不参与校验（同一档案可服务多台宿主）。 */
export function buildDeployStamp({ ability = {}, kernelVersion, hostProfile = null, hostId = null } = {}) {
  const id = String(ability.id ?? "").trim();
  const version = String(ability.version ?? "").trim();
  const digest = String(ability.digest ?? "").trim();
  if (!id || !version || !digest) {
    return { ok: false, code: STAMP_CODES.INVALID, stamp: null, errors: ["ability.id/version/digest 三者必填"] };
  }
  if (!kernelVersion) {
    return { ok: false, code: STAMP_CODES.INVALID, stamp: null, errors: ["kernelVersion 必填：没有内核版本就无法阻断双解析器漂移"] };
  }
  return {
    ok: true,
    code: null,
    stamp: {
      schema: DEPLOY_STAMP_SCHEMA,
      abilityId: id,
      version,
      digest,
      kernelVersion: String(kernelVersion),
      hostProfileDigest: hostProfileDigest(hostProfile),
      hostId: hostId === null ? null : String(hostId),
    },
  };
}

/**
 * 验戳。返回 `{ ok, code, errors }`；任何一项不符都拒跑，不做「警告后继续」。
 */
export function verifyDeployStamp(stamp, { ability = {}, kernelVersion, hostProfile = null } = {}) {
  if (!stamp || stamp.schema !== DEPLOY_STAMP_SCHEMA) {
    return { ok: false, code: STAMP_CODES.INVALID, errors: [`stamp schema 必须是 ${DEPLOY_STAMP_SCHEMA}`] };
  }
  const errors = [];
  const add = (code, message) => errors.push({ code, message });

  if (String(stamp.kernelVersion ?? "") !== String(kernelVersion ?? "")) {
    add(STAMP_CODES.KERNEL, `内核版本不锁步：戳 ${stamp.kernelVersion ?? "(缺)"} / 宿主 ${kernelVersion ?? "(缺)"}`);
  }
  if (ability.id !== undefined && String(ability.id) !== stamp.abilityId) {
    add(STAMP_CODES.INVALID, `能力 id 不符：戳 ${stamp.abilityId} / 制品 ${ability.id}`);
  }
  if (ability.version !== undefined && String(ability.version) !== stamp.version) {
    add(STAMP_CODES.VERSION, `版本不符：戳 ${stamp.version} / 制品 ${ability.version}`);
  }
  if (ability.digest !== undefined && String(ability.digest) !== stamp.digest) {
    add(STAMP_CODES.DIGEST, `digest 不符：戳 ${stamp.digest} / 制品 ${ability.digest}`);
  }
  if (hostProfile !== null) {
    const got = hostProfileDigest(hostProfile);
    if (got !== stamp.hostProfileDigest) {
      add(STAMP_CODES.HOST_PROFILE, "宿主档案与戳里的声明不一致：能力被放到了没有声明的宿主上");
    }
  }
  return { ok: errors.length === 0, code: errors[0]?.code ?? null, errors };
}
