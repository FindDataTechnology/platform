// provider: memory · 内置实现 local-json（把条目写进目录下 jsonl）
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

export function createLocalJsonMemory({ dir } = {}) {
  const root = dir ?? path.join(os.tmpdir(), "vs-memory");
  const file = path.join(root, "memory.jsonl");

  function ensure() {
    fs.mkdirSync(root, { recursive: true });
  }

  return {
    kind: "memory",
    id: "local-json",
    read(scope, key) {
      ensure();
      if (!fs.existsSync(file)) return { ok: true, key, value: null };
      const lines = fs.readFileSync(file, "utf8").split("\n").filter(Boolean);
      let value = null;
      for (const line of lines) {
        try {
          const row = JSON.parse(line);
          if (row.scope === scope && row.key === key) value = row.value;
        } catch {
          /* 跳过坏行，不伪造记录 */
        }
      }
      return { ok: true, key, value };
    },
    write(scope, key, value) {
      ensure();
      fs.appendFileSync(file, `${JSON.stringify({ scope, key, value, at: null })}\n`);
      return { ok: true, key };
    },
  };
}

/** 同一接口的另一种实现：进程内 Map（用于证明实现可换）。 */
export function createInMemoryMemory() {
  const store = new Map();
  return {
    kind: "memory",
    id: "in-memory",
    read(scope, key) {
      const value = store.has(`${scope}::${key}`) ? store.get(`${scope}::${key}`) : null;
      return { ok: true, key, value };
    },
    write(scope, key, value) {
      store.set(`${scope}::${key}`, value);
      return { ok: true, key };
    },
  };
}
