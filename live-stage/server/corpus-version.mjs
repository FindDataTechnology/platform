// 语料版本解析：content/active.json 的场景名 → content/corpora/<版本文件>。
// active.json 指向不存在的版本名时如实抛错（列出 content/corpora/ 下实际可用的版本名），
// 绝不静默回落到任何其它版本。
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
// live-stage/（server/ 的上一层）：默认根相对仓根解析，不写任何机器绝对路径。
export const STAGE_ROOT = path.resolve(HERE, "..");
export const CONTENT_ROOT = path.join(STAGE_ROOT, "content");
export const CORPORA_DIRNAME = "corpora";

// content/corpora/ 下实际存在的版本文件名（升序）。
export function availableVersions(contentRoot = CONTENT_ROOT) {
  try {
    return fs
      .readdirSync(path.join(contentRoot, CORPORA_DIRNAME))
      .filter((f) => f.endsWith(".json"))
      .sort();
  } catch (e) {
    return [];
  }
}

// 只读 active.json 指定的那个版本文件；坏版本名直接抛错，不碰任何其它版本。
export function resolveActiveVersion(scene = "live", opts = {}) {
  const contentRoot = opts.contentRoot || CONTENT_ROOT;
  const key = scene || "live";
  const active = JSON.parse(fs.readFileSync(path.join(contentRoot, "active.json"), "utf8"));
  const file = active[key] || active.live;
  if (!file) {
    throw new Error(`content/active.json 没有为场景「${key}」指定语料版本（需要 "${key}" 或 "live" 字段）`);
  }
  const versionPath = path.join(contentRoot, CORPORA_DIRNAME, file);
  let raw;
  try {
    raw = fs.readFileSync(versionPath, "utf8");
  } catch (e) {
    if (e && e.code === "ENOENT") {
      const names = availableVersions(contentRoot);
      throw new Error(
        `语料版本不存在：content/active.json["${key}"] = "${file}"；content/corpora/ 下实际可用的版本名：${
          names.length ? names.join(", ") : "（目录为空）"
        }`,
      );
    }
    throw e;
  }
  const corpus = JSON.parse(raw);
  return { scene: key, file, version: corpus.version ?? null, path: versionPath, corpus };
}
