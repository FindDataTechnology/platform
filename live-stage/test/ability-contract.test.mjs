// 验收 S-live-ability-contract-in-repo：能力契约自检在分层仓内可跑
// 原 ability 自检脚本是独立进程（node ability/tests/xxx.mjs），这里用子进程真跑并断言通过：
// - 4 能力（stage-present / voice-tts / intro-corpus / meeting-presence）× 4 频道矩阵、门面真加载（voice-tts 门面按代码树找到 server/tts.mjs）
import test from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const STAGE = path.resolve(HERE, "..");

const SCRIPTS = [
  ["ability/tests/test-ability-contract.mjs", "4 能力 4 频道契约 + 门面加载（真问答）"],
  ["ability/tests/test-meeting-channel.mjs", "会议频道"],
  ["ability/tests/test-meeting-presence.mjs", "在场识别"],
];

for (const [rel, label] of SCRIPTS) {
  test(`A1 ${label} — node ${rel} 在分层仓内通过`, () => {
    const r = spawnSync(process.execPath, [path.join(STAGE, rel)], { cwd: STAGE, encoding: "utf8", timeout: 90000 });
    const tail = `${r.stdout || ""}\n${r.stderr || ""}`.trim().split("\n").slice(-6).join(" / ");
    assert.equal(r.status, 0, `exit=${r.status} ${tail.slice(0, 500)}`);
    assert.ok(/pass/i.test(r.stdout || "") || /ℹ pass \d+/.test(r.stdout || ""), `输出应含 pass：${tail.slice(0, 300)}`);
  });
}
