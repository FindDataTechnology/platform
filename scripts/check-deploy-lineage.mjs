#!/usr/bin/env node
// 升清单前的血缘闸：准备把某个镜像 tag 写进 4 份清单之前，先证「这一片包含线上正在跑的那片」。
//
// 为什么需要它（2026-11-14 两次实历）：
//   ① 一次出片把「在役 ship 线 − 138 笔」的片滚上产，会议录音整条消失；
//   ② 另一次片把 169 个文件、25,527 行抹掉（`docs/incident-2026-11-14-platform-image-rollback.md`）。
// 两次共有的形态是：**四份清单同片、Argo Synced、pod 全绿、三道既有闸也全绿** ——
// 它们各自回答「两侧是否一致」「是否落后 main」「引用是否同片」，都不回答
// 「这一片比线上正在跑的那片少了什么」。
//
// 出片链上已经补了这道判断（`make-public-snapshot.mjs` 的 lineage 步）。但
// **手工改 tag 是绕过它的最短路径**：`sed -i 's/sha-old/sha-new/'` 完全不经过出片脚本。
// 所以这道闸落在「升清单」这一步，输入只要两样：
//   · 在役基线：跑着的 platform pod 里 `/app/BUILD-INFO.json` 的 baseCommit（真值，不是分支名）；
//   · 候选基线：镜像 tag 就是 `sha-<mirror 提交短 sha>`，从那个提交的树里读同一个文件。
//
// 判据原样交给 `check-snapshot-base-lineage.mjs`（同一套祖先判定 + 丢失提交点名），
// 本脚本只负责取数。取不到就退 2：判不出不是通过。
//
// 用法：
//   node scripts/check-deploy-lineage.mjs --tag sha-bb912d4
//   node scripts/check-deploy-lineage.mjs --tag sha-bb912d4 --deployed-base d27299665
//   node scripts/check-deploy-lineage.mjs --self-test        # 两向自证，不碰集群
//
// Exit: 0 前进 ✓ / 1 会抹掉在役工作 / 2 判不出

import { execFileSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const GATE = path.join(HERE, "check-snapshot-base-lineage.mjs");
const MIRROR_REPO = "scs001/platform-image-verify";
const args = process.argv.slice(2);
const flag = (n) => args.includes(n);
const val = (n, d) => { const i = args.indexOf(n); return i >= 0 && args[i + 1] ? args[i + 1] : d; };

function sh(cmd, argv, opts = {}) {
  return execFileSync(cmd, argv, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], ...opts }).trim();
}

// ── 自证：不碰集群、不碰网络，直接喂两个已知基线 ─────────────────────────────
// d27299665 是在役 ship 线；275a13832 是 2026-11-14 那次「抹掉 169 个文件」的候选基线。
// 前者做候选（包含在役）必须绿；后者做候选必须红。这就是事故本身可复现的形态。
if (flag("--self-test")) {
  const deployed = val("--deployed-base", "d27299665");
  const ok = (candidate) =>
    execFileSync(process.execPath, [GATE, "--deployed", deployed, "--candidate", candidate], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
      // the gate exits non-zero on a red judgement; capture instead of throw
    });
  void ok;
  const run = (candidate) => {
    try {
      const out = execFileSync(process.execPath, [GATE, "--deployed", deployed, "--candidate", candidate], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
      return { code: 0, out };
    } catch (e) {
      return { code: e.status ?? 2, out: `${e.stdout ?? ""}${e.stderr ?? ""}` };
    }
  };
  const green = run("d27299665");            // 自己包含自己：必须绿
  const red = run("275a13832");              // 事故候选：必须红
  console.log(`self-test: 同基线→${green.code === 0 ? "绿 ✓" : `未证到 ✗ (${green.code})`}   事故候选→${red.code === 1 ? "红 ✓" : `未证到 ✗ (${red.code})`}`);
  process.exit(green.code === 0 && red.code === 1 ? 0 : 1);
}

// ── 在役基线 ───────────────────────────────────────────────────────────────
function deployedBase() {
  const given = val("--deployed-base");
  if (given) return given;
  const deploy = val("--deploy", "platform");
  const ns = val("--namespace", "fd-prod");
  const ctx = val("--context", "cheap");
  try {
    const raw = sh("kubectl", ["--context", ctx, "-n", ns, "exec", `deploy/${deploy}`, "-c", deploy, "--", "cat", "/app/BUILD-INFO.json"]);
    return JSON.parse(raw).baseCommit ?? null;
  } catch (e) {
    console.error(`judge   ⊘ 读不到在役 pod 的 BUILD-INFO.json（${String(e?.message || e).split("\n")[0]}）`);
    return null;
  }
}

// ── 候选基线：tag → mirror 提交 → 该提交树里的 BUILD-INFO.json ───────────────
function candidateBase(tag) {
  const given = val("--candidate-base");
  if (given) return given;
  const m = /^sha-([0-9a-f]{7,40})$/.exec(tag ?? "");
  if (!m) {
    console.error(`judge   ⊘ 看不懂的 tag：${tag ?? "(未给)"} —— 期望 sha-<短 sha>（镜像 tag 就是 mirror 提交）`);
    return null;
  }
  try {
    const raw = sh("gh", ["api", `repos/${MIRROR_REPO}/contents/BUILD-INFO.json?ref=${m[1]}`, "-H", "Accept: application/vnd.github.raw"]);
    return JSON.parse(raw).baseCommit ?? null;
  } catch (e) {
    console.error(`judge   ⊘ 从 mirror 仓读不到 ${m[1]} 的 BUILD-INFO.json（${String(e?.message || e).split("\n")[0]}）`);
    return null;
  }
}

const tag = val("--tag");
const deployed = deployedBase();
const candidate = tag ? candidateBase(tag) : (val("--candidate-base") ?? null);

if (!deployed || !candidate) {
  console.error("judge   ⊘ 判不出：需要 --tag sha-xxxx（或 --candidate-base）与在役基线（默认从 pod 读，可 --deployed-base 覆盖）。\n         判不出不是通过。");
  process.exit(2);
}

console.log(`  在役基线 ${deployed}   ← pod /app/BUILD-INFO.json`);
console.log(`  候选基线 ${candidate}   ← mirror ${tag}`);
try {
  // Delegate the judgement itself: one ancestry rule, one loss list, one exit code map.
  execFileSync(process.execPath, [GATE, "--deployed", deployed, "--candidate", candidate], { stdio: "inherit" });
} catch (e) {
  process.exit(e.status ?? 2);
}
