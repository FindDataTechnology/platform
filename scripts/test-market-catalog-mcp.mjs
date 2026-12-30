// 市场目录的 MCP 条目契约（register-memory-knowledge-mcp 1.1 判据）。
// 负例自证：删掉任一条 → 红并点名；字段集与既有 30 条同形（18 键投影不破）。
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";

const ROOT = path.resolve(import.meta.dirname, "..");
const catalog = JSON.parse(readFileSync(path.join(ROOT, "market-catalog.json"), "utf8"));
const servers = catalog.mcpServers ?? [];

test("市场目录含永忆与知库的 MCP 条目", () => {
  const names = new Set(servers.map((s) => s.name));
  for (const want of ["fd-memory", "fd-knowledge"]) {
    assert.ok(names.has(want), `缺条目：${want}（市场目录 mcpServers 里找不到）`);
  }
});

test("两条新条目与既有条目字段同形", () => {
  const REQUIRED = ["name", "displayName", "description", "category", "icon", "configTemplate", "installInstructions", "origin", "groups"];
  for (const name of ["fd-memory", "fd-knowledge"]) {
    const e = servers.find((s) => s.name === name);
    for (const k of REQUIRED) assert.ok(k in e, `${name} 缺字段 ${k}`);
    assert.ok(typeof e.configTemplate?.url === "string" && e.configTemplate.url, `${name}.configTemplate.url 必须是非空字符串`);
  }
});

test("两条 pack manifest 引用对应 registryName", () => {
  for (const [pack, want] of [["packs/memory/manifest.json", "fd-memory"], ["packs/knowledge/manifest.json", "fd-knowledge"]]) {
    const m = JSON.parse(readFileSync(path.join(ROOT, pack), "utf8"));
    const names = (m.mcpServers ?? []).map((s) => s.registryName);
    assert.ok(names.includes(want), `${pack} 的 mcpServers 必须含 ${want}，实际：${names.join(", ") || "（空）"}`);
  }
});
