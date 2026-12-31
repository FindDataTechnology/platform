// ── 场景卡按身份投影（openspec: memory-scene-projection / S-ms-scene-projection）
//
// 把「在某个场景里被推送的那份材料」变成按身份与授权范围选取的投影，而不是
// 写死在代码里的 PLANS 表：
//   · 输入是一份显式的场景卡清单（scene-card-manifest/1）：每个身份一张卡，
//     卡上的条目只引用页 id（永忆 harness_memory_entries / 知库 knowledge_pages），
//     并可选声明 visible_to（哪些身份可见）与 audience（internal/external）；
//   · 未选择身份 MUST 拒绝并明确要求先选身份（不猜、不回落）；显式请求通用版本
//     （generic=true）时返回标注「通用」的通用卡；未知身份 MUST 拒绝并列可选身份；
//   · 每个条目逐页复核：页不存在 / 正文为空 / visible_to 不含该身份 /
//     external 受众未标记 external_ok 或标记已撤 → 一律排除，排除项只留 page_id 与
//     reason，绝不带出标题或正文；收录项必须注明来源与生成时间。
//
// 不新造存储：页内容读永忆/知库既有表（resolveSharePageFromDb），外发标记读
// share_page_marks（SharePackageStore.getPageMark，1.4 的同一份标记）。

import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { resolveSharePageFromDb, SharePackageError, SharePackageStore, normalizeShareAudience } from "./share-package.js";

export const SCENE_PROJECTION_SCHEMA = "scene-projection/1";
export const SCENE_CARD_MANIFEST_SCHEMA = "scene-card-manifest/1";

export class SceneProjectionError extends SharePackageError {
  constructor(code, message, status = 400, details = null) {
    super(code, message, status, details);
    this.name = "SceneProjectionError";
  }
}

function text(value, max = 500) {
  if (typeof value === "string") return value.trim().slice(0, max);
  if (typeof value === "number" && Number.isFinite(value)) return String(value).slice(0, max);
  return "";
}

function excerptOf(body, max = 160) {
  const flat = String(body ?? "").replace(/\s+/g, " ").trim();
  if (flat.length <= max) return flat;
  return flat.slice(0, max) + "…";
}

function ensureGenericLabel(label) {
  const l = text(label, 120) || "通用";
  return l.includes("通用") ? l : `通用 · ${l}`;
}

function validateCard(card, where, problems) {
  if (!card || typeof card !== "object" || Array.isArray(card)) {
    problems.push(`${where} 必须为对象`);
    return;
  }
  if (card.label !== undefined && typeof card.label !== "string") problems.push(`${where}.label 必须为字符串`);
  if (card.title !== undefined && card.title !== null && typeof card.title !== "string") {
    problems.push(`${where}.title 必须为字符串`);
  }
  if (card.pct !== undefined && card.pct !== null && (typeof card.pct !== "number" || !Number.isFinite(card.pct))) {
    problems.push(`${where}.pct 必须为有限数字`);
  }
  if (card.generic !== undefined && typeof card.generic !== "boolean") problems.push(`${where}.generic 必须为布尔`);
  if (!Array.isArray(card.items)) {
    problems.push(`${where}.items 必须为数组`);
    return;
  }
  card.items.forEach((item, i) => {
    const iw = `${where}.items[${i}]`;
    if (!item || typeof item !== "object" || Array.isArray(item)) {
      problems.push(`${iw} 必须为对象`);
      return;
    }
    if (!text(item.page_id ?? item.pageId, 300)) problems.push(`${iw}.page_id 必填`);
    if (item.visible_to !== undefined) {
      if (!Array.isArray(item.visible_to) || item.visible_to.some((v) => !text(v, 300))) {
        problems.push(`${iw}.visible_to 必须为非空字符串数组`);
      }
    }
  });
}

/** 校验场景卡清单；不合法即抛 SCENE_MANIFEST_INVALID（点名具体位置）。 */
export function validateSceneManifest(manifest) {
  const problems = [];
  if (!manifest || typeof manifest !== "object" || Array.isArray(manifest)) {
    throw new SceneProjectionError("SCENE_MANIFEST_INVALID", "场景卡清单无效：清单必须为对象", 500, { problems: ["manifest 必须为对象"] });
  }
  if (manifest.schema !== SCENE_CARD_MANIFEST_SCHEMA) {
    problems.push(`schema 必须为 ${SCENE_CARD_MANIFEST_SCHEMA}（实际：${JSON.stringify(manifest.schema ?? null)}）`);
  }
  if (!text(manifest.scene, 200)) problems.push("scene 必填（场景名）");
  if (!manifest.cards || typeof manifest.cards !== "object" || Array.isArray(manifest.cards)) {
    problems.push("cards 必须为以身份为键的对象");
  } else if (Object.keys(manifest.cards).length === 0) {
    problems.push("cards 至少声明一个身份");
  } else {
    for (const [key, card] of Object.entries(manifest.cards)) {
      if (!text(key, 300)) problems.push("cards 的身份键不能为空");
      validateCard(card, `cards.${key}`, problems);
    }
  }
  if (manifest.generic !== undefined) validateCard(manifest.generic, "generic", problems);
  if (manifest.identities !== undefined) {
    if (!Array.isArray(manifest.identities)) problems.push("identities 必须为数组");
    else {
      manifest.identities.forEach((entry, i) => {
        if (!entry || typeof entry !== "object" || !text(entry.key, 300)) {
          problems.push(`identities[${i}] 必须含 key`);
        }
      });
    }
  }
  if (problems.length > 0) {
    throw new SceneProjectionError("SCENE_MANIFEST_INVALID", `场景卡清单无效：${problems.join("；")}`, 500, { problems });
  }
  return manifest;
}

function availableIdentities(manifest) {
  const out = [];
  const push = (key, label) => {
    if (!key || out.some((e) => e.key === key)) return;
    out.push({ key, label: text(label, 120) || key });
  };
  if (Array.isArray(manifest.identities)) {
    for (const entry of manifest.identities) push(text(entry.key, 300), entry.label ?? entry.key);
  }
  for (const [key, card] of Object.entries(manifest.cards || {})) {
    push(text(key, 300), card?.label);
  }
  return out;
}

function listIdentities(available) {
  if (!available.length) return "（清单未声明任何身份）";
  return available.map((e) => `${e.key}（${e.label}）`).join("、");
}

function nowIsoOf(now) {
  let d;
  try {
    const v = typeof now === "function" ? now() : now;
    d = v instanceof Date ? v : new Date(v ?? Date.now());
  } catch {
    d = new Date();
  }
  return Number.isFinite(d.getTime()) ? d.toISOString() : new Date().toISOString();
}

/**
 * 按身份投影一张场景卡。
 *
 * input: { manifest, scene?, identity?, generic?, audience?, db?, store?, resolvePage?, now? }
 * 返回: { schema, scene, identity, label, generic, audience, title, pct, items, excluded, sources, projected_at }
 */
export function projectSceneCard(input = {}) {
  const {
    manifest,
    scene = undefined,
    identity = undefined,
    generic = false,
    audience = "external",
    db = null,
    store = null,
    resolvePage = null,
    now = () => new Date(),
  } = input;
  validateSceneManifest(manifest);
  if (scene !== undefined && scene !== null && String(scene) !== manifest.scene) {
    throw new SceneProjectionError(
      "SCENE_MISMATCH",
      `场景不匹配：请求「${String(scene)}」，清单为「${manifest.scene}」`,
      400,
      { requested: String(scene), manifest_scene: manifest.scene },
    );
  }
  const aud = normalizeShareAudience(audience);
  if (!aud) {
    throw new SceneProjectionError(
      "SCENE_AUDIENCE_INVALID",
      `受众无效：${String(audience)}（可选：internal / external）`,
      400,
      { audience: String(audience) },
    );
  }

  const ident = text(identity, 300);
  let card;
  let isGeneric = false;
  if (!ident) {
    if (generic === true && manifest.generic) {
      card = manifest.generic;
      isGeneric = true;
    } else {
      const available = availableIdentities(manifest);
      throw new SceneProjectionError(
        "SCENE_IDENTITY_REQUIRED",
        `请先选择身份后再请求方案卡（可选：${listIdentities(available)}）`,
        400,
        {
          scene: manifest.scene,
          available,
          hint:
            generic === true
              ? "该场景清单未声明通用卡（generic），不能返回「通用」版本"
              : "未选择身份时不会猜测，也不会回落到任意默认身份；如清单声明了通用卡，请显式请求 generic=1",
        },
      );
    }
  } else if (!Object.prototype.hasOwnProperty.call(manifest.cards || {}, ident)) {
    const available = availableIdentities(manifest);
    throw new SceneProjectionError(
      "SCENE_IDENTITY_UNKNOWN",
      `未知身份「${ident}」：请从可选身份中选择（${listIdentities(available)}），不会按相近身份猜测`,
      400,
      { scene: manifest.scene, identity: ident, available },
    );
  } else {
    card = manifest.cards[ident];
    isGeneric = card.generic === true;
  }

  const markStore = store || (db ? new SharePackageStore({ db, ensureSchema: true, now: () => new Date(nowIsoOf(now)) }) : null);
  const database = db || markStore?.db || null;

  const items = [];
  const excluded = [];
  const sources = new Set();
  const seen = new Set();
  for (const raw of Array.isArray(card.items) ? card.items : []) {
    const pageId = text(raw.page_id ?? raw.pageId, 300);
    if (!pageId || seen.has(pageId)) continue;
    seen.add(pageId);

    const visibleTo = Array.isArray(raw.visible_to)
      ? raw.visible_to.map((v) => text(v, 300)).filter(Boolean)
      : null;
    if (visibleTo && visibleTo.length > 0) {
      if (!ident || !visibleTo.includes(ident)) {
        excluded.push({ page_id: pageId, reason: "identity_out_of_scope" });
        continue;
      }
    }

    let page = null;
    try {
      page = typeof resolvePage === "function" ? resolvePage(pageId) : resolveSharePageFromDb(database, pageId);
    } catch {
      page = null;
    }
    if (!page) {
      excluded.push({ page_id: pageId, reason: "page_not_found" });
      continue;
    }
    const body = typeof page.body === "string" ? page.body : "";
    if (!body.trim()) {
      excluded.push({ page_id: pageId, reason: "page_empty" });
      continue;
    }

    if (aud === "external") {
      let mark = null;
      try {
        mark = markStore ? markStore.getPageMark(pageId) : null;
      } catch {
        mark = null;
      }
      if (mark && mark.revoked_at) {
        excluded.push({ page_id: pageId, reason: "external_mark_revoked" });
        continue;
      }
      if (!mark || mark.external_ok !== true) {
        excluded.push({ page_id: pageId, reason: "external_not_marked" });
        continue;
      }
    }

    const source = text(page.source ?? "", 2000);
    if (source) sources.add(source);
    items.push({
      page_id: pageId,
      title: page.title ?? null,
      bullet: text(raw.bullet ?? raw.label ?? "", 300) || null,
      excerpt: excerptOf(body),
      source,
      generated_at: page.generatedAt ?? page.generated_at ?? null,
      updated_at: page.updatedAt ?? page.updated_at ?? null,
    });
  }

  const label = isGeneric ? ensureGenericLabel(card.label ?? "通用") : text(card.label, 120) || ident;
  return {
    schema: SCENE_PROJECTION_SCHEMA,
    scene: manifest.scene,
    identity: ident || null,
    label,
    generic: isGeneric,
    audience: aud,
    title: card.title ?? null,
    pct: Number.isFinite(card.pct) ? card.pct : null,
    items,
    excluded,
    sources: [...sources],
    projected_at: nowIsoOf(now),
  };
}

/**
 * 从目录加载场景卡清单（每个 *.json 一个场景，按 manifest.scene 建索引）。
 * 目录不存在 → 返回空对象；清单不合法 → 抛 SCENE_MANIFEST_INVALID 并点名文件。
 */
export function loadSceneManifests(dir) {
  const out = {};
  if (!dir) return out;
  let entries;
  try {
    entries = readdirSync(dir).filter((f) => f.endsWith(".json")).sort();
  } catch {
    return out;
  }
  for (const file of entries) {
    const full = path.join(dir, file);
    let parsed;
    try {
      parsed = JSON.parse(readFileSync(full, "utf8"));
    } catch (err) {
      throw new SceneProjectionError("SCENE_MANIFEST_INVALID", `场景卡清单无法解析：${file}：${err.message}`, 500, {
        file,
      });
    }
    try {
      validateSceneManifest(parsed);
    } catch (err) {
      throw new SceneProjectionError("SCENE_MANIFEST_INVALID", `场景卡清单无效（${file}）：${err.message}`, 500, {
        file,
        problems: err.details?.problems ?? undefined,
      });
    }
    if (Object.prototype.hasOwnProperty.call(out, parsed.scene)) {
      throw new SceneProjectionError(
        "SCENE_MANIFEST_INVALID",
        `场景卡清单重复声明场景「${parsed.scene}」：${file}`,
        500,
        { file, scene: parsed.scene },
      );
    }
    out[parsed.scene] = parsed;
  }
  return out;
}
