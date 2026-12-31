// ── 宣传模板实例化（openspec: content-template-instantiation / S-cp-template-instantiation）
//
// 「换一个主题只改槽位数据，就能套出五个模板 + 两档封面」：
//   · validateTemplateManifest —— 校验 promo-template/1 模板库清单（templates[].id/duration/aspectRatios）；
//   · validateTopicSlots —— 按槽位（hook / body / proof / cta / voiceover / captions / cover / endcard）
//     检查新主题槽位数据，缺必填字段逐条点名 slot + field；
//   · instantiatePromoTopic —— 校验通过才产出 promo-instantiation/1 计划：
//     T01–T05 五个模板（时长与比例逐项取自清单）＋ 3:4 / 16:9 两档封面；
//     任一槽位缺失即抛 TEMPLATE_SLOT_MISSING，不返回任何半成品计划；
//   · assertPlanMatchesManifest —— 计划里的时长/比例必须与模板清单逐项一致，否则 TEMPLATE_PLAN_MISMATCH。
//
// 模板库真源：tide-video-preproduction/output/content/PROMO-TEMPLATES/template-manifest.json。

export const PROMO_INSTANTIATION_SCHEMA = "promo-instantiation/1";
export const TEMPLATE_MANIFEST_SCHEMA = "promo-template/1";

export class TemplateInstantiateError extends Error {
  constructor(code, message, status = 400, details = null) {
    super(message);
    this.name = "TemplateInstantiateError";
    this.code = code;
    this.status = status;
    if (details) this.details = details;
  }
}

const isNonEmptyString = (v) => typeof v === "string" && v.trim() !== "";
const nonEmptyArray = (v) => Array.isArray(v) && v.length > 0;

/** 校验模板库清单：schema、templates[].id / duration / aspectRatios。 */
export function validateTemplateManifest(manifest) {
  if (!manifest || typeof manifest !== "object") {
    throw new TemplateInstantiateError("TEMPLATE_MANIFEST_INVALID", "模板库清单不是对象", 400);
  }
  if (manifest.schema !== TEMPLATE_MANIFEST_SCHEMA) {
    throw new TemplateInstantiateError(
      "TEMPLATE_MANIFEST_INVALID",
      `模板库 schema 必须是 ${TEMPLATE_MANIFEST_SCHEMA}，实际是 ${String(manifest.schema)}`,
      400,
      { schema: manifest.schema ?? null },
    );
  }
  if (!Array.isArray(manifest.templates) || manifest.templates.length === 0) {
    throw new TemplateInstantiateError("TEMPLATE_MANIFEST_INVALID", "模板库 templates 为空", 400);
  }
  for (const t of manifest.templates) {
    if (!t || !isNonEmptyString(t.id) || typeof t.duration !== "number" || !nonEmptyArray(t.aspectRatios)) {
      throw new TemplateInstantiateError(
        "TEMPLATE_MANIFEST_INVALID",
        `模板条目缺 id/duration/aspectRatios：${JSON.stringify(t?.id ?? null)}`,
        400,
        { template: t?.id ?? null },
      );
    }
  }
  return { templates: manifest.templates.length };
}

function pushMissing(missing, slot, field, message) {
  missing.push({ slot, field, message });
}

/**
 * 校验新主题的槽位数据。返回 missing[]（空数组 = 通过）；
 * 每条 { slot, field, message } 点名是哪个槽位、哪个字段。
 */
export function validateTopicSlots(topic) {
  const missing = [];
  const t = topic && typeof topic === "object" ? topic : {};

  // 钩子：3 条变体（T01 3×3s），每条都要有非空 lines。
  if (!Array.isArray(t.hooks) || t.hooks.length < 3) {
    pushMissing(missing, "hook", "topic.hooks", "钩子槽位需 3 条变体（3×3s）");
  } else {
    for (let i = 0; i < 3; i += 1) {
      const lines = t.hooks[i]?.lines;
      if (!nonEmptyArray(lines) || lines.some((x) => !isNonEmptyString(x))) {
        pushMissing(missing, "hook", `topic.hooks[${i}].lines`, `第 ${i + 1} 条钩子缺台词 lines`);
      }
    }
  }

  // 本体
  const teaser = t.teaser && typeof t.teaser === "object" ? t.teaser : {};
  if (!isNonEmptyString(teaser.body_headline)) {
    pushMissing(missing, "body", "topic.teaser.body_headline", "本体槽位缺主标题");
  }
  if (!isNonEmptyString(teaser.body_sub)) {
    pushMissing(missing, "body", "topic.teaser.body_sub", "本体槽位缺副标题");
  }

  // 证明画面：真实素材给 source；示意画面必须常驻「示意」角标。
  const proof = t.proof && typeof t.proof === "object" ? t.proof : null;
  if (!proof || !["real", "schematic"].includes(proof.kind)) {
    pushMissing(missing, "proof", "topic.proof.kind", "证明画面槽位需声明 kind=real|schematic");
  } else if (proof.kind === "real" && !isNonEmptyString(proof.source)) {
    pushMissing(missing, "proof", "topic.proof.source", "真实素材必须给出 source");
  } else if (proof.kind === "schematic" && !(isNonEmptyString(proof.badge) && proof.badge.includes("示意"))) {
    pushMissing(missing, "proof", "topic.proof.badge", "示意画面必须带「示意」角标");
  }

  // CTA（中性安全句）
  if (!isNonEmptyString(teaser.cta_line1)) {
    pushMissing(missing, "cta", "topic.teaser.cta_line1", "CTA 槽位缺第一行");
  }
  if (!isNonEmptyString(teaser.cta_line2)) {
    pushMissing(missing, "cta", "topic.teaser.cta_line2", "CTA 槽位缺第二行");
  }

  // 配音（4 句口播）
  if (!Array.isArray(teaser.voice) || teaser.voice.length < 4 || teaser.voice.some((v) => !isNonEmptyString(v))) {
    pushMissing(missing, "voiceover", "topic.teaser.voice", "配音槽位需 4 句非空台词");
  }

  // 字幕
  if (!nonEmptyArray(teaser.cues) || teaser.cues.some((c) => !isNonEmptyString(c))) {
    pushMissing(missing, "captions", "topic.teaser.cues", "字幕槽位缺 cue 列表");
  }

  // 两档封面
  const cover = t.cover && typeof t.cover === "object" ? t.cover : {};
  if (!isNonEmptyString(cover.title_3x4)) {
    pushMissing(missing, "cover", "topic.cover.title_3x4", "3:4 封面缺主标题");
  }
  if (!isNonEmptyString(cover.title_16x9)) {
    pushMissing(missing, "cover", "topic.cover.title_16x9", "16:9 封面缺主标题");
  }

  // 结尾卡
  const endcard = t.endcard && typeof t.endcard === "object" ? t.endcard : {};
  if (!isNonEmptyString(endcard.wordmark)) {
    pushMissing(missing, "endcard", "topic.endcard.wordmark", "结尾卡槽位缺字标");
  }
  if (!nonEmptyArray(endcard.hierarchy) || endcard.hierarchy.some((h) => !isNonEmptyString(h))) {
    pushMissing(missing, "endcard", "topic.endcard.hierarchy", "结尾卡槽位缺品牌层级");
  }
  if (!isNonEmptyString(endcard.positioning)) {
    pushMissing(missing, "endcard", "topic.endcard.positioning", "结尾卡槽位缺口径句");
  }
  if (!isNonEmptyString(endcard.cta1) || !isNonEmptyString(endcard.cta2)) {
    pushMissing(missing, "endcard", "topic.endcard.cta1/cta2", "结尾卡槽位缺中性 CTA 两行");
  }

  return missing;
}

function formatSlot(artifact) {
  if (artifact.kind === "audio") return artifact.aspect_ratios.join(" / ");
  return artifact.aspect_ratios.join(" / ");
}

/** 计划与模板清单对账：每个模板的时长、比例必须一致；封面必须是 3:4 与 16:9 两档。 */
export function assertPlanMatchesManifest(plan, manifest) {
  const byId = new Map((plan?.artifacts ?? []).map((a) => [a.template_id, a]));
  for (const t of manifest.templates ?? []) {
    const a = byId.get(t.id);
    if (!a) {
      throw new TemplateInstantiateError("TEMPLATE_PLAN_MISMATCH", `实例化计划缺模板 ${t.id}`, 500, { template: t.id });
    }
    if (a.duration_sec !== t.duration) {
      throw new TemplateInstantiateError(
        "TEMPLATE_PLAN_MISMATCH",
        `${t.id} 时长 ${a.duration_sec}s 与清单 ${t.duration}s 不一致`,
        500,
        { template: t.id },
      );
    }
    const same =
      Array.isArray(a.aspect_ratios) &&
      a.aspect_ratios.length === t.aspectRatios.length &&
      a.aspect_ratios.every((r, i) => r === t.aspectRatios[i]);
    if (!same) {
      throw new TemplateInstantiateError(
        "TEMPLATE_PLAN_MISMATCH",
        `${t.id} 比例 ${JSON.stringify(a.aspect_ratios)} 与清单 ${JSON.stringify(t.aspectRatios)} 不一致`,
        500,
        { template: t.id },
      );
    }
  }
  const coverAspects = (plan?.covers ?? []).map((c) => c.aspect_ratio);
  if (!coverAspects.includes("3:4") || !coverAspects.includes("16:9")) {
    throw new TemplateInstantiateError(
      "TEMPLATE_PLAN_MISMATCH",
      `封面必须是 3:4 与 16:9 两档，实际 ${JSON.stringify(coverAspects)}`,
      500,
      { covers: coverAspects },
    );
  }
  return true;
}

/**
 * 执行一次实例化：校验通过才返回 promo-instantiation/1 计划；
 * 缺必填槽位抛 TEMPLATE_SLOT_MISSING（details.missing 逐条 slot/field），不产出任何半成品。
 */
export function instantiatePromoTopic({ manifest, topic, now = null } = {}) {
  validateTemplateManifest(manifest);
  if (!topic || typeof topic !== "object" || Array.isArray(topic)) {
    throw new TemplateInstantiateError("TOPIC_INVALID", "主题槽位数据必须是对象", 400);
  }
  const missing = validateTopicSlots(topic);
  if (missing.length > 0) {
    const where = [...new Set(missing.map((m) => m.slot))];
    const detail = missing.map((m) => `${m.slot}（${m.field}）`).join("、");
    throw new TemplateInstantiateError(
      "TEMPLATE_SLOT_MISSING",
      `缺少必填槽位：${where.join("、")} —— ${detail}；已中止，未产出任何半成品`,
      400,
      { missing },
    );
  }
  const topicId = isNonEmptyString(topic.id) ? topic.id : "topic";
  const artifacts = manifest.templates.map((t) => {
    const audioOnly = Array.isArray(t.aspectRatios) && t.aspectRatios.includes("audio-only");
    const requiredSlots = Array.isArray(t.slots)
      ? t.slots.filter((s) => s && s.required).map((s) => s.id)
      : [];
    return {
      template_id: t.id,
      name: t.name ?? null,
      kind: audioOnly ? "audio" : "video",
      duration_sec: t.duration,
      aspect_ratios: [...t.aspectRatios],
      required_slots: requiredSlots,
      status: "planned",
    };
  });
  const covers = [
    {
      id: "cover-3x4",
      kind: "cover",
      aspect_ratio: "3:4",
      pixels: "1080x1440",
      title: topic.cover.title_3x4,
      subtitle: isNonEmptyString(topic.cover.subtitle_3x4) ? topic.cover.subtitle_3x4 : null,
      compliance: "小红书独立合规版（无站外词、无二维码）",
    },
    {
      id: "cover-16x9",
      kind: "cover",
      aspect_ratio: "16:9",
      pixels: "1920x1080",
      title: topic.cover.title_16x9,
      subtitle: isNonEmptyString(topic.cover.subtitle_16x9) ? topic.cover.subtitle_16x9 : null,
      compliance: "B 站 / 横屏 / 文章头图",
    },
  ];
  const plan = {
    schema: PROMO_INSTANTIATION_SCHEMA,
    template_manifest: { schema: manifest.schema, version: manifest.version ?? null },
    topic: { id: topicId, title: isNonEmptyString(topic.title) ? topic.title : null },
    artifacts,
    covers,
    summary: {
      templates: artifacts.length,
      covers: covers.length,
      durations: artifacts.map((a) => `${a.template_id}=${a.duration_sec}s/${formatSlot(a)}`),
    },
    created_at: now ?? new Date().toISOString(),
  };
  assertPlanMatchesManifest(plan, manifest);
  return plan;
}
