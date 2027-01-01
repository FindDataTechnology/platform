// product-blueprints 的只读故事索引（移动端控制面用）。
//
// 为什么需要它（product-blueprints/mobile-clients.yaml S-mobile-control-plane-read A1）：
// 手机上要能读到「产品蓝图故事跑到哪一步」，而桌面端的故事状态只存在于
// product-blueprints/*.yaml 里 —— 客户端读不到文件系统，所以必须有一个人人都能调的只读面。
// 这里只做「把 YAML 读成行」，不判断故事该不该 verified：结算在 Tide 看板，
// 手机端只显示 yaml 里写的 status 与验收条数。
//
// 三条不糊弄的规则：
//   • 读不懂的文件/故事进 errors，不静默丢弃 —— 少一行会读成「这条故事不存在」；
//   • 没写 status 的故事是 status=unknown，绝不默认成 ready（那是最贵的谎）；
//   • 目录不存在是 absent=true + 空数组，不是 0 条故事。
//
// 结果形状（schema product-blueprints/1）：
//   { schema, generatedAt, root, absent, blueprints: [...], stories: [...], summary, errors }

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import yaml from "js-yaml";

export const PRODUCT_BLUEPRINTS_SCHEMA = "product-blueprints/1";
export const PRODUCT_BLUEPRINT_DOC_SCHEMA = "product-blueprint/v1";

/** 蓝图 story.status 的既有取值；不在此列的词保留原文并标 known=false。 */
export const STORY_STATUSES = ["planned", "ready", "partial", "verified", "blocked", "deprecated"];

export const DEFAULT_BLUEPRINTS_ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "product-blueprints");

function readText(file) {
  return fs.readFileSync(file, "utf8");
}

function normalizeStatus(raw) {
  if (typeof raw !== "string" || !raw.trim()) {
    return { status: "unknown", known: false, declared: false };
  }
  const word = raw.trim().toLowerCase();
  return { status: word, known: STORY_STATUSES.includes(word), declared: true };
}

function listOf(value) {
  return Array.isArray(value) ? value.map((v) => String(v)).filter((v) => v.trim()) : [];
}

/**
 * Read every `product-blueprints/*.yaml` under `root` and flatten its stories.
 *
 * `blueprint` narrows the read to one blueprint id (file basename). `readFile`
 * and `readDir` are injectable so tests can run against fixtures without a repo.
 */
export function listBlueprintStories({ root = DEFAULT_BLUEPRINTS_ROOT, blueprint = null, generatedAt = new Date().toISOString(), readFile = readText, readDir = fs.readdirSync } = {}) {
  const out = {
    schema: PRODUCT_BLUEPRINTS_SCHEMA,
    generatedAt,
    root: String(root),
    absent: false,
    blueprints: [],
    stories: [],
    summary: null,
    errors: [],
  };

  let names;
  try {
    names = readDir(root).filter((n) => typeof n === "string" && n.endsWith(".yaml")).sort();
  } catch (err) {
    // 目录不存在 / 无权限：是「这个部署没有产品蓝图」，不是「零条故事」。
    out.absent = true;
    out.errors.push({ code: "BLUEPRINTS_ROOT_UNREADABLE", path: String(root), message: String(err?.message ?? err) });
    out.summary = summarizeStoryRows([], 0);
    return out;
  }

  const wanted = typeof blueprint === "string" && blueprint.trim() ? blueprint.trim() : null;

  for (const name of names) {
    const id = name.replace(/\.yaml$/, "");
    if (wanted && id !== wanted) continue;
    const file = path.join(root, name);
    const row = { id, file: `product-blueprints/${name}`, version: null, updated: null, schema: null, storyCount: 0, done: 0, error: null };

    let doc;
    try {
      doc = yaml.load(readFile(file));
    } catch (err) {
      row.error = `YAML 解析失败：${String(err?.message ?? err)}`;
      out.errors.push({ code: "BLUEPRINT_YAML_UNREADABLE", path: row.file, message: row.error });
      out.blueprints.push(row);
      continue;
    }
    if (!doc || typeof doc !== "object" || Array.isArray(doc)) {
      row.error = "YAML 顶层不是对象";
      out.errors.push({ code: "BLUEPRINT_DOC_NOT_OBJECT", path: row.file, message: row.error });
      out.blueprints.push(row);
      continue;
    }
    if (doc.schema !== PRODUCT_BLUEPRINT_DOC_SCHEMA) {
      // 不是产品蓝图的 yaml 不算错误，但也不装作读到了故事。
      row.schema = typeof doc.schema === "string" ? doc.schema : null;
      row.error = `schema 不是 ${PRODUCT_BLUEPRINT_DOC_SCHEMA}`;
      out.errors.push({ code: "BLUEPRINT_SCHEMA_UNEXPECTED", path: row.file, message: row.error, schema: row.schema });
      out.blueprints.push(row);
      continue;
    }

    row.schema = doc.schema;
    row.version = typeof doc.version === "number" ? doc.version : null;
    // js-yaml 把裸日期读成 Date：`updated: 2026-12-30` 不是字符串，但也不能丢成 null。
    row.updated =
      typeof doc.updated === "string"
        ? doc.updated
        : doc.updated instanceof Date && !Number.isNaN(doc.updated.getTime())
          ? doc.updated.toISOString().slice(0, 10)
          : null;

    const stories = Array.isArray(doc.user_stories) ? doc.user_stories : [];
    stories.forEach((story, index) => {
      if (!story || typeof story !== "object") {
        out.errors.push({ code: "STORY_NOT_OBJECT", path: `${row.file}#user_stories[${index}]`, message: "故事不是对象" });
        return;
      }
      const storyId = typeof story.id === "string" && story.id.trim() ? story.id.trim() : null;
      if (!storyId) {
        out.errors.push({ code: "STORY_ID_MISSING", path: `${row.file}#user_stories[${index}]`, message: "故事没有 id" });
        return;
      }
      const { status, known, declared } = normalizeStatus(story.status);
      const acceptance = Array.isArray(story.acceptance) ? story.acceptance : [];
      const acceptanceIds = acceptance.map((a, i) => (typeof a?.id === "string" && a.id.trim() ? a.id.trim() : `#${i + 1}`));
      out.stories.push({
        id: storyId,
        blueprint: id,
        blueprintVersion: row.version,
        asA: typeof story.as_a === "string" ? story.as_a : null,
        iWant: typeof story.i_want === "string" ? story.i_want : null,
        soThat: typeof story.so_that === "string" ? story.so_that : null,
        status,
        statusKnown: known,
        statusDeclared: declared,
        // yaml 里若已记录看板结算的裁决就原样带出；没有就是 null，不由这里编一个。
        verdict: typeof story.verdict === "string" && story.verdict.trim() ? story.verdict.trim() : null,
        acceptanceCount: acceptance.length,
        acceptanceIds,
        roles: listOf(story.roles),
        domains: listOf(story.domains),
      });
    });

    row.storyCount = out.stories.filter((s) => s.blueprint === id).length;
    row.done = out.stories.filter((s) => s.blueprint === id && s.status === "verified").length;
    out.blueprints.push(row);
  }

  out.summary = summarizeStoryRows(out.stories, out.blueprints.length);
  return out;
}

/** 计数只来自真实行：unknown 单列一格，不并进 planned/ready。 */
export function summarizeStoryRows(stories, blueprintCount) {
  const rows = Array.isArray(stories) ? stories : [];
  const byStatus = {};
  for (const s of rows) {
    const key = typeof s?.status === "string" && s.status ? s.status : "unknown";
    byStatus[key] = (byStatus[key] ?? 0) + 1;
  }
  return {
    blueprints: typeof blueprintCount === "number" ? blueprintCount : 0,
    stories: rows.length,
    byStatus,
    verified: byStatus.verified ?? 0,
    ready: byStatus.ready ?? 0,
    unknown: byStatus.unknown ?? 0,
    undeclared: rows.filter((s) => s?.statusDeclared === false).length,
  };
}
