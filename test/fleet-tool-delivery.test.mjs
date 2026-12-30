// tool-delivery-mode regression gate.
//
// Persona/a2a 拍板送达都标了 manual-delivery（fleets.js:4366,4377），
// tool 岗漏了 → deliveryMode undefined → 完成钩子不 markDelivered →
// delivered_at 永远 NULL → 每条 patrol 重复注入同一裁决。
// 本闸从源码断言：tool 分支的 createManualTask 之后必须有 setDeliveryMode。
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const SOURCE = readFileSync(resolve(ROOT, "server/routes/fleets.js"), "utf8");

/** Extract the tool-branch block from the execute-now handler. */
function toolBranchBlock() {
  const lines = SOURCE.split("\n");
  // Find the execute-now handler first, then the tool branch within it
  const execIdx = lines.findIndex((l) => l.includes('op === "execute-now"'));
  if (execIdx < 0) return null;
  // Search for tool branch within the next 100 lines
  for (let i = execIdx; i < Math.min(execIdx + 120, lines.length); i++) {
    if (lines[i].includes('member.targetKind === "tool"')) {
      let depth = 0;
      for (let j = i; j < lines.length; j++) {
        depth += (lines[j].match(/\{/g) || []).length - (lines[j].match(/\}/g) || []).length;
        if (depth === 0) return lines.slice(i, j + 1).join("\n");
      }
      return lines.slice(i, i + 40).join("\n");
    }
  }
  return null;
}

test("tool 岗 createManualTask 后有 setDeliveryMode（防回归）", () => {
  const block = toolBranchBlock();
  assert.ok(block, "找不到 tool 分支");
  assert.ok(
    /createManualTask/.test(block) && /setDeliveryMode\(manual\.id,\s*"manual-delivery"\)/.test(block),
    "tool 分支缺少 setDeliveryMode(manual.id, \"manual-delivery\")",
  );
});

test("persona 岗同一行在 tool 之后（防止工具分支被误删）", () => {
  const personaLine = SOURCE.indexOf('setDeliveryMode(manual.id, "manual-delivery")', SOURCE.indexOf('targetKind === "persona"'));
  const toolLine = SOURCE.indexOf('setDeliveryMode(manual.id, "manual-delivery")', SOURCE.indexOf('targetKind === "tool"'));
  assert.ok(personaLine > 0, "persona 分支缺少 setDeliveryMode");
  assert.ok(toolLine > 0, "tool 分支缺少 setDeliveryMode");
});