// objects/lib/canonical.mjs
// 对象内容摘要：稳定 JSON 序列化 + 模板包 tree digest。
import crypto from "node:crypto";
import fs from "node:fs";

function sortDeep(value) {
  if (Array.isArray(value)) return value.map(sortDeep);
  if (value && typeof value === "object") {
    const out = {};
    for (const key of Object.keys(value).sort()) out[key] = sortDeep(value[key]);
    return out;
  }
  return value;
}

export function canonicalJson(value) {
  return JSON.stringify(sortDeep(value));
}

export function sha256Hex(data) {
  return crypto.createHash("sha256").update(data).digest("hex");
}

export function sha256Digest(data) {
  return `sha256:${sha256Hex(data)}`;
}

export function listFilesRecursive(dir) {
  const out = [];
  const walk = (cur, rel) => {
    const entries = fs.readdirSync(cur, { withFileTypes: true })
      .filter((e) => e.name !== ".DS_Store")
      .sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of entries) {
      const abs = `${cur}/${entry.name}`;
      const relative = rel ? `${rel}/${entry.name}` : entry.name;
      if (entry.isSymbolicLink()) {
        throw new Error(`模板包不允许符号链接：${relative}`);
      }
      if (entry.isDirectory()) walk(abs, relative);
      else if (entry.isFile()) out.push(relative);
      else throw new Error(`模板包包含非普通文件：${relative}`);
    }
  };
  walk(dir, "");
  return out.sort();
}

export function treeDigest(dir) {
  const files = listFilesRecursive(dir).map((relative) => {
    const bytes = fs.readFileSync(`${dir}/${relative}`);
    return { path: relative, sha256: sha256Hex(bytes), bytes: bytes.length };
  });
  const joined = files.map((f) => `${f.path}\0${f.sha256}`).join("\n");
  return { digest: sha256Digest(joined), files };
}