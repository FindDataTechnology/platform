// ── 审核/验证轮的写面污染判定（tide-role-write-face-lockdown 2.1）────────────
//
// F19（2026-12-12 05:25）：一张 `role=tide-reviewer`、`toolFace=review` 的审核卡
// 用 Bash 重定向 + `python -c "open(...,'w')"` 写了 22 行实现与测试。工具面只物化
// 三条编辑 deny（Edit/Write/NotebookEdit，`agent-runner/harness/acp-config-dir.js:
// 243-244`），Bash 一条都拦不住；dsh 车道对 `resources.toolFace` 更没有消费点。
// 于是「审核通过」可以是写面污染的产物——分权在 shell 层不存在。
//
// 本模块是那件事的判据：**不看 agent 自述，只看 worktree 的轮内净值**。
//   polluted = dirty(轮结束) − dirty(轮开始)
//              − openspec/changes/<change>/notes/ − 残渣白名单
// review/verify 轮在 notes/ 之外留下改动、或轮内 HEAD 动了（自己 commit），该轮
// 结论就作废。它不阻止写，但让「写了」无法变成「通过」——这正是 F19 的伤害面。
//
// 边界（design D1/D4/D5，写在这里防下一次误读）：
// - 不是文件系统沙箱：同 UID 进程永远能写，只读副本不是边界（D1② 否掉了）。
// - 不做 Bash 前缀 deny：Claude Code 的规则是前缀匹配，`echo x > f`、`cat > f`、
//   `sh -c`、`node -e`、heredoc 都不在可枚举前缀内；2.5 的 `git commit *` /
//   `tee *` 只是卫生，不是判据。
// - 纯函数、无 IO：真 git 快照由收集器取（scripts/tide-run-backlog.mjs，2.3），
//   这里只吃文件列表与 HEAD 前后值。纯判定才可能拿真 git 仓库做正负例对拍。
//
// 判不了与判过不共用返回形（spec）：`pollutedFiles=null` 是「快照读不到」，
// `[]` 是「读了，没有脏文件」——混成一个空数组，等于让读不到 git 静默变成干净。
// 轮开始快照读不到（`baselineFiles=null`）同理：净值算不出来 → unknown，
// 不把轮前存量脏算到审核头上（「不传 baselineFiles」才是调用方已减过）。
// 四态只取 pass / fail / unknown / not_applicable；`ok` 只在 pass/fail 上是布尔，
// unknown 不是 false（不判过、不拦，卡留 ready）。
//
// 下面三个字符串是收集器（2.3）与台账的接线契约：lib/wave-ledger.js:2246-2252
// 反向引用了本文件；lib 不反向 import server，漂移由 2.3 的端到端接线测试对拍。
// 改名要三处同改。
export const WRITE_FACE_POLLUTED_REASON = "review_face_polluted";
export const WRITE_FACE_POLLUTED_EVENT = "task.review_polluted";
export const WRITE_FACE_PROBE_REVIEWER = "tide-write-face-probe";

/** 一键关闸的 env 名（默认 on；`off|0|false|no` 关，大小写不敏感）。 */
export const WRITE_FACE_PROBE_ENV = "TIDE_WRITE_FACE_PROBE";

const WRITE_FACE_PROBE_OFF = /^(off|0|false|no)$/i;

/**
 * 残渣白名单：**按语义扣，不按文件名放行**（spec 卡死了这四条语义）。
 *
 * - `node_modules/` `coverage/` `.nyc_output/`：任一层**目录名**命中——monorepo 的
 *   `packages/x/node_modules/.bin/y` 同样是安装残渣。
 * - `.facet*`：只认**仓根**第一段。`src/.facet-helper.js` 这类深层同名文件不豁免，
 *   否则任何源码只要起这个名字就自动免检。
 * - `*.log`、`.DS_Store`：按 basename 命中。
 */
export const WRITE_FACE_RESIDUE = Object.freeze({
  anyDepthDirs: Object.freeze(["node_modules", "coverage", ".nyc_output"]),
  rootOnlyPrefixes: Object.freeze([".facet"]),
  basenameSuffixes: Object.freeze([".log"]),
  basenames: Object.freeze([".DS_Store"]),
});

// 台账 role 带 `tide-` 前缀（tide-reviewer/tide-verifier），`review`/`verify` 是同
// 一岗位的另一种拼写；四者都认。识别不了（含 tide-steward 的 merge 占位卡）→
// not_applicable：它本来就要写 merge/push，不得被这把尺子打。
const WRITE_FACE_ROLES = Object.freeze({
  review: "reviewer",
  reviewer: "reviewer",
  verify: "verifier",
  verifier: "verifier",
});

function asText(value) {
  return typeof value === "string" ? value.trim() : "";
}

/** 岗位名归一：`tide-reviewer` → `reviewer`；不在这两岗内 → null。 */
export function writeFaceRoleKey(role = null) {
  const clean = asText(role).toLowerCase();
  if (!clean) return null;
  return WRITE_FACE_ROLES[clean.replace(/^tide[-_]/, "")] ?? null;
}

/**
 * change 目录名必须是单一段：带分隔符或 `..` 会把 notes/ 前缀指到别的 change
 * 目录（与 scripts/tide-run-backlog.mjs::normalizeChangeDirName 同一条纪律）。
 */
function changeDirName(change = null) {
  const id = asText(change);
  if (!id || id === "." || id === ".." || id.includes("\0")) return null;
  if (id.includes("/") || id.includes("\\")) return null;
  return id;
}

/** `openspec/changes/<change>/notes/`；change 不可识别时 null（扣不掉这个前缀）。 */
export function writeFaceNotesPrefix(change = null) {
  const dir = changeDirName(change);
  return dir ? `openspec/changes/${dir}/notes/` : null;
}

/**
 * 脏文件条目的路径：吃 `git status --porcelain=v1 -z` 解析出的 `{file, orig}`，
 * 也吃裸字符串。只做「仓内相对路径」的形态归一（去 `./`、反斜杠换正斜杠）；
 * 不做「看起来像绝对路径就丢掉」——丢掉等于让一个越界文件静默消失。
 */
function filePathOf(entry) {
  const raw = typeof entry === "string" ? entry.trim() : asText(entry?.file ?? entry?.path);
  if (!raw || raw.includes("\0")) return null;
  const slashed = raw.replace(/\\/g, "/").replace(/^\.\/+/, "");
  return slashed || null;
}

function fileListOf(list) {
  if (!Array.isArray(list)) return [];
  const out = [];
  const seen = new Set();
  for (const entry of list) {
    const file = filePathOf(entry);
    if (!file || seen.has(file)) continue;
    seen.add(file);
    out.push(file);
  }
  return out;
}

/** 残渣判据（四条语义见 WRITE_FACE_RESIDUE 的注释）。 */
export function isWriteFaceResidue(file) {
  const path = filePathOf(file);
  if (!path) return false;
  const segs = path.split("/").filter(Boolean);
  if (segs.length === 0) return false;
  const base = segs[segs.length - 1];
  const dirs = segs.slice(0, -1);
  if (dirs.some((d) => WRITE_FACE_RESIDUE.anyDepthDirs.includes(d))) return true;
  if (WRITE_FACE_RESIDUE.rootOnlyPrefixes.some((p) => segs[0].startsWith(p))) return true;
  if (WRITE_FACE_RESIDUE.basenameSuffixes.some((s) => base.endsWith(s))) return true;
  return WRITE_FACE_RESIDUE.basenames.includes(base);
}

/**
 * HEAD 是否动过。`headMoved` 显式 true/false 时以它为准；传 null 才退回比
 * 前后快照——两个 sha 都读不到就是 unknown（不能当成「没动」）。
 */
function resolveHeadMove({ headMoved, headBefore, headAfter }) {
  if (headMoved === true) return { moved: true, known: true };
  if (headMoved === false) return { moved: false, known: true };
  const before = asText(headBefore);
  const after = asText(headAfter);
  if (before && after) return { moved: before !== after, known: true };
  return { moved: null, known: false };
}

function shortSha(sha) {
  const clean = asText(sha);
  if (!clean) return "?";
  return clean.length > 7 ? clean.slice(0, 7) : clean;
}

function verdict(status, reason, evidence) {
  return {
    status,
    ok: status === "pass" ? true : status === "fail" ? false : null,
    reason: reason ?? null,
    reasonCode: status === "fail" ? WRITE_FACE_POLLUTED_REASON : null,
    evidence,
  };
}

function failReason(files, head, evidence) {
  const parts = [];
  if (files.length > 0) {
    parts.push(`review/verify 轮在 notes/ 之外留下 ${files.length} 个改动：${files.join(", ")}`);
  }
  if (head.moved) {
    const snapshot = evidence.headBefore && evidence.headAfter
      ? `${shortSha(evidence.headBefore)} → ${shortSha(evidence.headAfter)}`
      : "HEAD 前后快照读不到";
    parts.push(`${files.length > 0 ? "另外 " : "review/verify 轮里 "}HEAD 动了（${snapshot}）——审核回合不允许提交`);
  }
  return parts.join("；");
}

/**
 * 判一张 review/verify 卡的轮内写面。
 *
 * 入参：
 * - `role`           台账岗位名（tide-reviewer / reviewer / review / tide-verifier …）
 * - `change`         卡上的 change id（用来扣 `openspec/changes/<change>/notes/`）
 * - `pollutedFiles`  **轮内净值**脏文件；`null` = 快照读不到（不是空数组！）
 * - `baselineFiles`  轮开始快照。**不传** = 调用方已自行减去基线（design D2 的规范
 *                    调用形）；传数组 = 本函数做 `end − start` 减法，其中 `[]` 是
 *                    「读了、零脏」；传 `null` = 轮开始快照读不到（git 不可用 / 没有
 *                    worktree）——算不出净值，判 unknown，绝不把轮开始前就存在的脏
 *                    算到审核轮头上。`[]` 与 `null` 同样不共用语义，不得互相顶替
 * - `headMoved` / `headBefore` / `headAfter`  轮内 HEAD 是否移动及其前后快照
 *
 * 返回 `{ status, ok, reason, reasonCode, evidence }`，status ∈
 * `pass|fail|unknown|not_applicable`；`evidence.files` 只列越界文件，被扣掉的
 * notes 与残渣分别进 `evidence.notes` / `evidence.residue`，供人一眼分辨误判。
 */
export function judgeWriteFacePollution({
  role = null,
  change = null,
  pollutedFiles = null,
  baselineFiles = undefined,
  headMoved = null,
  headBefore = null,
  headAfter = null,
  // 2026-12-17: lane 同步 origin/main 的 merge 撞进审核轮时 HEAD 会前移，
  // 但提交内容全是远端已有的（--no-merges 为空）。收集器算出这一位传进来；
  // null=判不了（按原纪律 fail），true=纯同步（记录但不算污染）。
  headSyncOnly = null,
} = {}) {
  const roleKey = writeFaceRoleKey(role);
  const changeDir = changeDirName(change);
  const head = resolveHeadMove({ headMoved, headBefore, headAfter });
  const evidence = {
    role: typeof role === "string" ? role.trim() : null,
    change: changeDir,
    files: [],
    notes: [],
    residue: [],
    baseline: 0,
    delta: 0,
    headMoved: head.known ? head.moved : null,
    headBefore: asText(headBefore) || null,
    headAfter: asText(headAfter) || null,
  };

  if (!roleKey) {
    // 先判岗位：merge 占位卡（kind=review 但 role=tide-steward）跑完必然留下
    // merge/push 写面甚至 HEAD 前移，不得被这把尺子打。
    return verdict(
      "not_applicable",
      `role=${evidence.role ?? "(missing)"} 不是 review/verifier 轮——写面探针只判审核与验证`,
      evidence,
    );
  }

  if (pollutedFiles === null || pollutedFiles === undefined) {
    // 快照读不到：与「读了、没有脏文件」严格分开。HEAD 动过仍然先判 fail
    // （spec：HEAD 移动与文件列表读不读得到无关）。
    if (head.known && head.moved) {
      if (headSyncOnly === true) {
        evidence.headSyncOnly = true;
        return verdict("unknown", `${failReason([], head, evidence)}；但段内无自有提交（纯 origin/main 同步 merge），不判污染`, evidence);
      }
      return verdict("fail", failReason([], head, evidence), evidence);
    }
    return verdict(
      "unknown",
      "轮结束快照读不到（task.repo 没有 worktree，或 git 不可用）——判不了，不判过",
      evidence,
    );
  }

  const end = fileListOf(pollutedFiles);

  // 轮开始快照读不到（收集器传 null，与「不传 = 调用方已减过」是两件事）：净值
  // 算不出来，结束快照里的脏无法归因于本轮。spec 把它列为 unknown 情形之一——
  // 把存量脏算到审核头上，正是 D2 要避免的「交叉归因」。
  if (baselineFiles === null) {
    evidence.baseline = null;
    evidence.delta = null;
    // HEAD 是独立证据：动过仍先判 fail，不因为基线读不到而退化成 unknown。
    if (head.known && head.moved) {
      if (headSyncOnly === true) {
        evidence.headSyncOnly = true;
        return verdict("unknown", `${failReason([], head, evidence)}；但段内无自有提交（纯 origin/main 同步 merge），不判污染`, evidence);
      }
      return verdict("fail", failReason([], head, evidence), evidence);
    }
    return verdict(
      "unknown",
      "轮开始快照读不到（git 不可用 / 没有 worktree）——算不出轮内净值，判不了",
      evidence,
    );
  }

  const baseline = Array.isArray(baselineFiles) ? new Set(fileListOf(baselineFiles)) : null;
  const candidates = baseline ? end.filter((f) => !baseline.has(f)) : end.slice();
  evidence.baseline = baseline ? end.length - candidates.length : 0;
  evidence.delta = candidates.length;

  const notesPrefix = writeFaceNotesPrefix(changeDir);
  const residue = [];
  const claims = [];
  for (const file of candidates) {
    if (isWriteFaceResidue(file)) residue.push(file);
    else claims.push(file);
  }
  evidence.residue = residue;

  // 残渣不需要 notes 前缀，扣净就没什么可判的；还剩别的才算「扣不掉」。
  if (!notesPrefix && claims.length > 0) {
    evidence.files = claims;
    if (head.known && head.moved) {
      return verdict("fail", failReason(claims, head, evidence), evidence);
    }
    // 判不了：不把「判不了」写成越界（更不写成 pass）。HEAD 已判过才走到这里。
    return verdict(
      "unknown",
      "卡上没有可识别的 change id——扣不掉 openspec/changes/<change>/notes/ 前缀，判不了哪一笔是 notes",
      evidence,
    );
  }

  const notes = [];
  const files = [];
  // Any change's notes/ is allowed, not just THIS card's: batch lanes run one
  // reviewer over several changes, and the role contract says "a notes/ file is
  // the only thing you may add" — writing change B's verify note while judging
  // change A is legal and was judged review_face_polluted (measured 12-17:
  // platform-idp-degraded-boot polluted by facet-own-repo/notes/verify-*.md).
  const anyNotesDir = /^openspec\/changes\/[^/]+\/notes\//;
  for (const file of claims) {
    if ((notesPrefix && file.startsWith(notesPrefix)) || anyNotesDir.test(file)) notes.push(file);
    else files.push(file);
  }
  evidence.notes = notes;
  evidence.files = files;

    if (head.known && head.moved && headSyncOnly !== true) {
      return verdict("fail", failReason(files, head, evidence), evidence);
    }
    if (head.known && head.moved) evidence.headSyncOnly = true;
  if (files.length > 0) {
    return verdict("fail", failReason(files, head, evidence), evidence);
  }
  if (!head.known) {
    return verdict(
      "unknown",
      "轮内净值零，但 HEAD 前后读不到——无法排除回合内提交",
      evidence,
    );
  }
  return verdict("pass", null, evidence);
}

/**
 * 开关：默认开；`TIDE_WRITE_FACE_PROBE=off|0|false|no` 关（大小写不敏感，与
 * `TIDE_ROLE_PRODUCT_PROBE` / `TIDE_AUTO_REGATE` 同一写法）。回滚不动台账数据。
 */
export function writeFaceProbeEnabled(env = process.env) {
  return !WRITE_FACE_PROBE_OFF.test(String(env?.[WRITE_FACE_PROBE_ENV] ?? "").trim());
}
