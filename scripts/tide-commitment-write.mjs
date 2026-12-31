#!/usr/bin/env node
// ── tide-commitment-write: 承诺链写面（openspec: tide-commitment-chain-write）──
//
// 用法：node scripts/tide-commitment-write.mjs <命令> --change <change-id> [选项] [--json]
// 命令：init | vc-add | evidence-add | decision-add | set-state（详见 USAGE）。
// 落盘：openspec/changes/<change-id>/commitment.json（按 --root / TIDE_OPENSPEC_LOCAL_ROOT 定位）。
// 规则全在 `lib/commitment-chain-write.js`（纯函数）；本脚本只做参数解析、读文件、
// 原子写（tmp + rename）与写后立刻 lintChain 回报。
// 退出码：0 = 已写入（即使链暂缺环，回报 chain.ok）；1 = 拒绝写入（输入非法 / 覆盖被拒）；
//         2 = 用法或 IO 错误。
import { existsSync, readFileSync, readdirSync, renameSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import path from "node:path";
import process from "node:process";

import { lintChain } from "../lib/commitment-chain.js";
import { COMMITMENT_FILENAME } from "../lib/commitment-chain-store.js";
import {
  appendDecision,
  appendEvidence,
  appendVerifyCondition,
  initChainDoc,
  setChangeState,
} from "../lib/commitment-chain-write.js";
import { resolveOpenspecRoots } from "./tide-reconcile.mjs";

const USAGE = `用法: node scripts/tide-commitment-write.mjs <命令> --change <change-id> [选项] [--json]
命令:
  init          建空链骨架（change 目录必须已存在；不覆盖已有 commitment.json）
                [--spec <spec:...> 可重复，省略时按 specs/ 目录补全] [--state <state>] [--head <rev>] [--ancestor <rev> 可重复]
  vc-add        追加 VerifyCondition（同 id 拒绝）
                --id <vc:scope/key> --kind <kind> --target <...> --expect <...> --bound-to <spec:|change:> [--state active] [--statement ...]
  evidence-add  追加 Evidence（内容寻址，同内容幂等 added:false）
                --vc <vc-id> --commit <rev> --run-id <id> --observed pass|fail|undetermined --reproduce <cmd>
                [--note ...] [--harness ...] [--at ...] [--result ...]
  decision-add  追加 Decision（编号 dec:<change-id>/<n> 自动递增）
                --issuer <role:...> --verdict <approve|reject|defer|escalate|revoke> --rationale <...>
                [--cites ev:... 可重复] [--reason-code ...] [--revokes dec:...] [--expires-at ...] [--issued-at ...] [--state active]
  set-state     改 change.state（可顺带记交付点）
                --state <state> [--head <rev>] [--ancestor <rev> 可重复]
通用: --root <repo-root>（默认 TIDE_OPENSPEC_LOCAL_ROOT / 本仓）  --json
退出码: 0 = 已写入（回报 chain.ok）；1 = 拒绝写入；2 = 用法或 IO 错误
`;

const COMMANDS = new Set(["init", "vc-add", "evidence-add", "decision-add", "set-state"]);
const VALUE_FLAGS = new Set([
  "change",
  "root",
  "spec",
  "head",
  "state",
  "ancestor",
  "id",
  "kind",
  "target",
  "expect",
  "bound-to",
  "statement",
  "vc",
  "commit",
  "run-id",
  "observed",
  "reproduce",
  "note",
  "harness",
  "at",
  "result",
  "issuer",
  "verdict",
  "rationale",
  "cites",
  "reason-code",
  "revokes",
  "expires-at",
  "issued-at",
]);
const MULTI_FLAGS = new Set(["spec", "cites", "ancestor"]);
const BOOL_FLAGS = new Set(["json", "help"]);

class UsageError extends Error {}

function parseArgs(argv) {
  const args = { command: null, single: {}, multi: { spec: [], cites: [], ancestor: [] }, bool: {} };
  for (let i = 0; i < argv.length; i += 1) {
    const tok = argv[i];
    if (tok === "-h" || tok === "--help") {
      args.bool.help = true;
      continue;
    }
    if (tok.startsWith("--")) {
      let name = tok.slice(2);
      let value;
      let hasEq = false;
      const eq = name.indexOf("=");
      if (eq !== -1) {
        value = name.slice(eq + 1);
        name = name.slice(0, eq);
        hasEq = true;
      }
      if (BOOL_FLAGS.has(name)) {
        if (hasEq) throw new UsageError(`--${name} 不带值`);
        args.bool[name] = true;
        continue;
      }
      if (!VALUE_FLAGS.has(name)) throw new UsageError(`未知参数: ${tok}`);
      if (!hasEq) {
        value = argv[i + 1];
        i += 1;
        if (value === undefined || String(value).startsWith("--")) {
          throw new UsageError(`--${name} 缺少值`);
        }
      }
      if (MULTI_FLAGS.has(name)) {
        args.multi[name].push(value);
      } else {
        if (args.single[name] !== undefined) throw new UsageError(`--${name} 只能给一次`);
        args.single[name] = value;
      }
      continue;
    }
    if (args.command === null) {
      args.command = tok;
    } else {
      throw new UsageError(`未知位置参数: ${tok}`);
    }
  }
  return args;
}

/** 在 openspec 活跃根里找已存在的 change 目录；找不到返回 null。 */
function resolveChangeDir(changeId, root) {
  const roots = resolveOpenspecRoots({ localRepoRoot: root });
  const active = Array.isArray(roots?.active) ? roots.active : [];
  for (const dir of active) {
    const candidate = path.join(dir, changeId);
    if (existsSync(candidate) && statSync(candidate).isDirectory()) return candidate;
  }
  return null;
}

function readDoc(file) {
  if (!existsSync(file)) {
    throw new Error(`尚未声明承诺链：${file} 不存在（先 init）`);
  }
  let raw;
  try {
    raw = readFileSync(file, "utf8");
  } catch (err) {
    throw new UsageError(`读不到 ${file}：${err.message}`);
  }
  let doc;
  try {
    doc = JSON.parse(raw);
  } catch (err) {
    throw new UsageError(`commitment.json 解析失败：${err.message}`);
  }
  if (!doc || typeof doc !== "object" || Array.isArray(doc)) {
    throw new UsageError("commitment.json 必须是 JSON 对象");
  }
  return doc;
}

function writeDoc(file, doc) {
  const text = `${JSON.stringify(doc, null, 2)}\n`;
  const tmp = `${file}.tmp-${process.pid}`;
  try {
    writeFileSync(tmp, text);
    renameSync(tmp, file);
  } catch (err) {
    try {
      unlinkSync(tmp);
    } catch {
      /* tmp 可能没建起来 */
    }
    throw new UsageError(`写入失败：${err.message}`);
  }
}

function deriveSpecs(changeDir) {
  try {
    return readdirSync(path.join(changeDir, "specs"), { withFileTypes: true })
      .filter((e) => e.isDirectory())
      .map((e) => `spec:${e.name}`)
      .sort();
  } catch {
    return [];
  }
}

function printHuman(report) {
  const lines = [`tide-commitment-write: ${report.command} → ${report.file}`];
  if (report.id) lines.push(`  id: ${report.id}${report.added === false ? "（已存在，内容寻址幂等）" : ""}`);
  const chain = report.chain;
  lines.push(
    `  chain: ok=${chain.ok} missing=${JSON.stringify(chain.missing.map((m) => m.ring))} violations=${chain.violations.length}`,
  );
  for (const v of chain.violations) lines.push(`  violation ${v.code} @${v.path}: ${v.message}`);
  process.stdout.write(`${lines.join("\n")}\n`);
}

function run(argv) {
  const args = parseArgs(argv);
  if (args.bool.help || args.command === null) {
    process.stdout.write(USAGE);
    return;
  }
  const cmd = args.command;
  if (!COMMANDS.has(cmd)) throw new UsageError(`未知命令: ${cmd}`);
  const changeId = args.single.change;
  if (!changeId) throw new UsageError("缺少 --change <change-id>");
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(changeId)) throw new UsageError(`change id 非法: ${changeId}`);

  const changeDir = resolveChangeDir(changeId, args.single.root ?? null);
  if (!changeDir) {
    throw new Error(`找不到 change 目录：openspec/changes/${changeId}（先在 openspec/changes/ 下建好 change 目录）`);
  }
  const file = path.join(changeDir, COMMITMENT_FILENAME);
  const s = args.single;

  let doc;
  let id = null;
  let added = null;
  if (cmd === "init") {
    if (existsSync(file)) throw new Error(`commitment.json 已存在，拒绝覆盖：${file}`);
    const specs = args.multi.spec.length > 0 ? args.multi.spec : deriveSpecs(changeDir);
    doc = initChainDoc({
      changeId,
      specs,
      state: s.state,
      head: s.head,
      ancestors: args.multi.ancestor,
    });
    added = true;
    id = doc.change.id;
  } else {
    doc = readDoc(file);
    if (cmd === "vc-add") {
      const out = appendVerifyCondition(doc, {
        id: s.id,
        kind: s.kind,
        target: s.target,
        expect: s.expect,
        bound_to: s["bound-to"],
        state: s.state,
        statement: s.statement,
      });
      doc = out.doc;
      id = out.vc.id;
    } else if (cmd === "evidence-add") {
      const out = appendEvidence(doc, {
        vc: s.vc,
        commit: s.commit,
        run_id: s["run-id"],
        observed: s.observed,
        reproduce: s.reproduce,
        note: s.note,
        harness: s.harness,
        at: s.at,
        result: s.result,
      });
      doc = out.doc;
      id = out.evidence.id;
      added = out.added;
    } else if (cmd === "decision-add") {
      const out = appendDecision(
        doc,
        {
          issuer: s.issuer,
          verdict: s.verdict,
          rationale: s.rationale,
          cites: args.multi.cites,
          reason_code: s["reason-code"],
          revokes: s.revokes,
          expires_at: s["expires-at"],
          issued_at: s["issued-at"],
          state: s.state,
        },
        { changeId },
      );
      doc = out.doc;
      id = out.decision.id;
    } else if (cmd === "set-state") {
      const out = setChangeState(doc, {
        state: s.state,
        head: s.head,
        ancestors: args.multi.ancestor,
      });
      doc = out.doc;
      id = doc.change.id ?? `change:${changeId}`;
    } else {
      throw new UsageError(`未知命令: ${cmd}`);
    }
  }

  writeDoc(file, doc);
  const chain = lintChain(doc);
  const report = { ok: true, command: cmd, change: changeId, file, id, added, chain };
  if (args.bool.json) {
    process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
  } else {
    printHuman(report);
  }
}

try {
  run(process.argv.slice(2));
} catch (err) {
  if (err instanceof UsageError) {
    process.stderr.write(`tide-commitment-write: ${err.message}\n${USAGE}`);
    process.exitCode = 2;
  } else {
    process.stderr.write(`tide-commitment-write: 拒绝写入：${err?.message ?? err}\n`);
    process.exitCode = 1;
  }
}