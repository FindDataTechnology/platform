// server/office-docs.js
//
// 文档仓库（openspec: ai-editable-office-docs 1.3）——模型 JSON 的存取。
//
// 目录与原子写沿仓内既有惯例（见 server/bot-acceptance.js）：
//   显式 dir > OFFICE_DOCS_DIR > PLATFORM_DATA_DIR/office-docs > <DB_PATH 同目录>/office-docs
// 写用 tmp + rename：读的人永远不会看到写了一半的文件。

import { existsSync, mkdirSync, readFileSync, writeFileSync, renameSync, readdirSync, unlinkSync } from "node:fs";
import { randomBytes } from "node:crypto";
import path from "node:path";
import { validateModel } from "../lib/office-doc-model.js";

const ID_RE = /^(?:doc|sheet|deck)_[A-Za-z0-9_-]{6,64}$/;

export function isValidDocId(id) {
  return typeof id === "string" && ID_RE.test(id);
}

export function newDocId(prefix = "doc") {
  return `${prefix}_${randomBytes(9).toString("base64url")}`;
}

export function createOfficeDocs({ dir = null, now = Date.now } = {}) {
  const root =
    dir ||
    process.env.OFFICE_DOCS_DIR ||
    (process.env.PLATFORM_DATA_DIR
      ? path.join(process.env.PLATFORM_DATA_DIR, "office-docs")
      : path.join(process.env.DB_PATH ? path.dirname(process.env.DB_PATH) : path.resolve("."), "office-docs"));
  if (!existsSync(root)) mkdirSync(root, { recursive: true, mode: 0o700 });

  const fileOf = (id) => path.join(root, `${id}.json`);
  const tmpOf = (id) => path.join(root, `.${id}.${randomBytes(4).toString("hex")}.tmp`);

  function writeRecord(rec) {
    const tmp = tmpOf(rec.id);
    writeFileSync(tmp, JSON.stringify(rec), { mode: 0o600 });
    renameSync(tmp, fileOf(rec.id)); // 原子的可见点
  }

  /**
   * 存一个模型。新建带 title/kind；更新必须 id 已存在。
   * 模型先过 validateModel —— 外部来的形状必须挡在落盘之前。
   */
  function save({ id, kind, title = "", model, meta = null }) {
    const docId = id || newDocId(kind === "sheet" ? "sheet" : kind === "doc" ? "doc" : "deck");
    if (!isValidDocId(docId)) throw Object.assign(new Error(`非法文档 id: ${docId}`), { code: "BAD_ID" });
    validateModel(model);
    const prev = read(docId);
    const ts = now();
    const rec = {
      id: docId,
      kind: model.kind,
      title: title || prev?.title || "未命名",
      model,
      meta: meta ?? prev?.meta ?? null,
      rev: (prev?.rev || 0) + 1,
      createdAt: prev?.createdAt || ts,
      updatedAt: ts,
    };
    writeRecord(rec);
    return rec;
  }

  /** 读一个文档；不存在返回 null（不抛，方便调用方分支）。 */
  function read(id) {
    if (!isValidDocId(id)) return null;
    const f = fileOf(id);
    if (!existsSync(f)) return null;
    try {
      const rec = JSON.parse(readFileSync(f, "utf8"));
      validateModel(rec.model);
      return rec;
    } catch {
      return null; // 坏文件当不存在，不把损坏扩散到调用方
    }
  }

  /** 列摘要（不含模型本体，避免一次拉一堆大 JSON）。 */
  function list() {
    return readdirSync(root)
      .filter((f) => f.endsWith(".json") && !f.startsWith("."))
      .map((f) => {
        const rec = read(f.slice(0, -5));
        return rec
          ? { id: rec.id, kind: rec.kind, title: rec.title, rev: rec.rev, updatedAt: rec.updatedAt }
          : null;
      })
      .filter(Boolean)
      .sort((a, b) => b.updatedAt - a.updatedAt);
  }

  function remove(id) {
    if (!isValidDocId(id)) return false;
    const f = fileOf(id);
    if (!existsSync(f)) return false;
    unlinkSync(f);
    return true;
  }

  return { root, save, read, list, remove };
}
