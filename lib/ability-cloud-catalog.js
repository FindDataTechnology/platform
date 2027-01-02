// ── 云端能力目录（ability-cloud-catalog/1）────────────────────────────────────
//
// 本地要能"发现"云端有哪些能力可调，而不是靠人抄一份清单。目录只列**云端真的能承担**
// 的那部分：manifest 里声明了驻留档（hostProfile）的能力；没声明的不上目录——因为
// "云端跑得起来"是一句承诺，不能拿没有声明的东西凑数。
//
// 重件（device/data/batch 服务面）与可本地装的能力分开标注：客户在本机看到的是
// "这个能力在我这儿装不下、但云端能调"，而不是一个包治百病的列表。

import { validateAbilityService } from "../packages/facet-kernel/src/ability-service.js";

export const ABILITY_CLOUD_CATALOG_SCHEMA = "ability-cloud-catalog/1";

function isObj(v) {
  return Boolean(v) && typeof v === "object" && !Array.isArray(v);
}

function toolsOf(manifest) {
  const contract = isObj(manifest?.contract) ? manifest.contract : null;
  const list = Array.isArray(contract?.tools) ? contract.tools : Array.isArray(manifest?.tools) ? manifest.tools : [];
  return list.map((t) => (typeof t === "string" ? t : String(t?.name ?? ""))).filter(Boolean).sort();
}

/**
 * 组装目录。`abilities` 的每一项形如 `{ id, version, digest, manifest }`
 * （即 ability-store 的 getVersion 结果 + abilityId）。
 *
 * 跳过不是静默的：每一条被跳过的都进 `skipped[]` 并带原因，客户/运维能看出"为什么它不在"。
 */
export function buildCloudCatalog({ abilities = [], now = Date.now(), hostProfileId = null } = {}) {
  const entries = [];
  const skipped = [];

  for (const row of Array.isArray(abilities) ? abilities : []) {
    const id = String(row?.abilityId ?? row?.id ?? "").trim();
    const version = String(row?.version ?? "").trim();
    const digest = String(row?.digest ?? "").trim();
    if (!id || !version) {
      skipped.push({ id: id || null, version: version || null, code: "ability_identity_missing", reason: "缺 id 或 version" });
      continue;
    }

    const manifest = isObj(row?.manifest) ? row.manifest : null;
    const profile = isObj(manifest?.hostProfile) ? manifest.hostProfile : null;
    if (!profile) {
      skipped.push({ id, version, code: "ability_residency_undeclared", reason: "manifest 未声明 hostProfile：云端不承诺承担" });
      continue;
    }

    const residency = typeof profile.residency === "string" ? profile.residency : null;
    if (!residency) {
      skipped.push({ id, version, code: "ability_residency_undeclared", reason: "hostProfile.residency 缺失" });
      continue;
    }

    // 服务面（重件）可选；声明了就必须自洽，不自洽的不上目录（fail-closed，不静默放行）。
    let serviceFace = null;
    let authMode = typeof manifest?.auth === "string" ? manifest.auth : "login";
    let dataBoundary = null;
    let tools = toolsOf(manifest);
    let effectiveResidency = residency;
    if (manifest?.service !== undefined && manifest.service !== null) {
      const verdict = validateAbilityService(manifest.service);
      if (!verdict.ok) {
        const reason = (verdict.errors ?? []).map((e) => `${e.code}: ${e.error}`).join("; ") || "服务面声明不自洽";
        skipped.push({ id, version, code: "ability_service_invalid", reason });
        continue;
      }
      const service = manifest.service;
      serviceFace = service.resourceProfile ?? null;
      authMode = service.auth ?? authMode;
      dataBoundary = isObj(service.dataBoundary) ? service.dataBoundary.exportMode ?? null : null;
      const svcTools = Array.isArray(service.tools) ? service.tools.filter(isObj).map((t) => String(t.name)).sort() : [];
      if (svcTools.length > 0) tools = svcTools;
      const mode = isObj(service.residency) ? service.residency.mode : null;
      if (typeof mode === "string" && mode) effectiveResidency = mode;
    }

    entries.push({
      ability: { id, version, digest },
      name: typeof manifest?.name === "string" ? manifest.name : null,
      description: typeof manifest?.description === "string" ? manifest.description : null,
      residency: effectiveResidency,
      residencyDeclared: residency,
      serviceFace,
      auth: authMode,
      dataBoundary,
      toolCount: tools.length,
      tools,
      // 重件能力：本机不装、只在云端跑。其余两种驻留档本地也能跑，云只是另一种跑法。
      heavy: serviceFace !== null,
      eval: {
        // 客户自己判断"要不要调云端"的两个事实：需不需要登录、能不能匿名。
        loginRequired: authMode !== "none",
        anonymousAllowed: authMode === "none",
      },
    });
  }

  entries.sort((a, b) => (a.ability.id < b.ability.id ? -1 : a.ability.id > b.ability.id ? 1 : a.ability.version.localeCompare(b.ability.version)));

  return {
    schema: ABILITY_CLOUD_CATALOG_SCHEMA,
    hostProfileId,
    generatedAt: now,
    count: entries.length,
    heavyCount: entries.filter((e) => e.heavy).length,
    abilities: entries,
    skipped,
  };
}

/**
 * 「客户上架的哪些能力真的能上云端目录」——注册表 → 目录条目的取数口径。
 *
 * 抽出来是因为这段口径以前写在 `facet/index.js` 的接线里，只能靠起整个服务才测得到；
 * 而"上架了但目录里没有"恰恰是最容易让客户困惑的一件事（上架成功 ≠ 云端承担）。
 * 现在它是纯函数：publish 一份 manifest，就能断言它在不在目录、不在的话原因是什么。
 *
 * 口径：只用**稳定版**（`stableVersion ?? latestVersion`）——云端承担的是承诺版，不是
 * 最新实验版；已弃用的不列。取不到版本行的能力直接丢掉（注册表里没有 manifest 就谈不上承担）。
 */
export function hostedVersionsFrom(store) {
  if (!store || typeof store.listAbilities !== "function" || typeof store.getVersion !== "function") return null;
  return () =>
    store
      .listAbilities()
      .filter((a) => !a.deprecated)
      .map((a) => {
        const version = a.stableVersion ?? a.latestVersion;
        const row = version ? store.getVersion(a.id, version) : null;
        return row ? { abilityId: row.abilityId, version: row.version, digest: row.digest, manifest: row.manifest } : null;
      })
      .filter(Boolean);
}
