#!/usr/bin/env node
// Build the open-source snapshot of this private repository.
//
//   node scripts/make-public-snapshot.mjs [--ref HEAD] [--out dist-opensource/platform]
//        [--skip-gitleaks] [--init]
//
// Pipeline:
//   1. Export the committed tree via `git archive <ref>` — gitignored secrets
//      (.env, mcp.json, agents.json, llm-providers.json, .credentials.yaml, …)
//      never enter the snapshot, and neither does uncommitted work.
//   2. Overlay allowlisted working-tree files (README*, LICENSE) so the public
//      docs ship even before the next commit lands them.
//   3. Delete internal-only files/dirs (deploy runbook, cluster manifests,
//      ops tooling, openspec change archives, live-probe scripts, AI-tooling
//      dirs, and this script + its runbook).
//   4. Rewrite internal-infrastructure references in the files that stay.
//      Every scrub is a regex with an expected match count — a refactor that
//      invalidates one fails the build instead of silently shipping a leak.
//   5. Move the tree into dist-opensource/, then verify in place: structural
//      asserts, forbidden-pattern grep over every text file, gitleaks scan.
//      Any finding ⇒ the output is removed and the run exits non-zero.
//
// The output has no git history BY DESIGN: publish it as a NEW public repo.
//
// Before exporting, the guard below refuses an incomplete base: images are cut
// from the operator's HEAD, and twice (2026-11-08) an image shipped missing work
// that only existed on the other remote — once because the checkout was behind
// the other line, once because a merge brought back code the other line had
// deleted. `check-release-lines.mjs` compares the two release lines by patch-id,
// so mirrored commits (same patch, different SHA) never read as a fork.
// Opt out with SNAPSHOT_SKIP_LINE_CHECK=1 when deliberately cutting from a
// non-release ref.
// Full manual runbook (key rotation, repo creation, facade trio):
// docs/opensource-release.md.

import { execFileSync, spawnSync } from "node:child_process";
import {
  copyFileSync,
  cpSync,
  existsSync,
  mkdtempSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  rmdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const REPO_ROOT = resolve(fileURLToPath(import.meta.url), "..", "..");

// ─── Args ─────────────────────────────────────────────────────────────────────

const args = process.argv.slice(2);
function argValue(name, fallback) {
  const i = args.indexOf(name);
  return i !== -1 && args[i + 1] ? args[i + 1] : fallback;
}
const REF = argValue("--ref", "HEAD");
const OUT = resolve(REPO_ROOT, argValue("--out", "dist-opensource/platform"));
const SKIP_GITLEAKS = args.includes("--skip-gitleaks");
// The exact commit the tree is cut from, resolved once — every later message
// (commit body, BUILD-INFO.json) quotes this same sha.
// Keep the remote prefix: `gitee/release/x` is a remote-tracking ref, and
// stripping it to `release/x` resolves to nothing on a machine that has no such
// local branch.
const REF_SHA = execFileSync("git", ["rev-parse", `${REF}^{commit}`], { cwd: REPO_ROOT, encoding: "utf8" }).trim();
const DO_INIT = args.includes("--init");

if (!/^[A-Za-z0-9._/-]+$/.test(REF)) {
  console.error(`invalid --ref: ${REF}`);
  process.exit(2);
}

// ─── Base completeness (release lines) ───────────────────────────────────────
// Skipped when the caller exports an arbitrary ref (a docs snapshot from an old
// tag has no business failing on today's line state).
if (!process.env.SNAPSHOT_SKIP_LINE_CHECK && REF === "HEAD") {
  const guard = spawnSync(process.execPath, [join(REPO_ROOT, "scripts", "check-release-lines.mjs")], {
    stdio: "inherit",
  });
  if (guard.status !== 0) {
    console.error(
      "\nBase is not whole: fix the release lines first (see docs/opensource-release.md §2 step 0)," +
        " or export a specific ref with --ref and accept that base.",
    );
    process.exit(guard.status ?? 1);
  }
}

// ─── Branch freshness (the two 2026-11-12 outages) ───────────────────────────
// Both production incidents that night shared one cause: the image was cut from
// a FEATURE BRANCH that was behind main, so the snapshot silently carried
// pre-main code. One shipped a manager.js importing a symbol compose.js no
// longer lacked (crash-loop on both runners); the other shipped acp.js WITHOUT
// main's session/request_permission answer (every ACP tool call hung).
//
// Cutting an image is a claim about what production will run, and it can only be
// true if the branch already contains main's server-side code. So: refuse when
// main has commits touching the shipped code trees that HEAD does not.
//   • docs/openspec are exempt — they ship as documentation, not behaviour.
//   • --allow-behind-main exists for the deliberate case (building an old ref to
//     reproduce something); it prints the same list and proceeds.
//   • No origin/main in this checkout → skip with a note (offline clones).
const SHIPPED_TREES = ["agent-runner", "lib", "server", "gateway", "web/src", "miniapp", "facet", "db.js", "server.js", "task-engine", "cron", "pack-store", "dsh-bridge"];
if (!process.env.SNAPSHOT_SKIP_FRESHNESS_CHECK && !args.includes("--allow-behind-main")) {
  const hasMain = spawnSync("git", ["rev-parse", "--verify", "--quiet", "origin/main^{commit}"], { cwd: REPO_ROOT });
  if (hasMain.status !== 0) {
    console.log("freshness  ⊘ no origin/main in this checkout — skipped (offline clone?)");
  } else {
    const behind = execFileSync("git", ["rev-list", "--count", `${REF_SHA}..origin/main`, "--", ...SHIPPED_TREES], {
      cwd: REPO_ROOT,
      encoding: "utf8",
    }).trim();
    if (behind === "0") {
      console.log("freshness  ✓ HEAD contains main's shipped code (agent-runner/lib/server/gateway/web/miniapp…)");
    } else {
      const list = execFileSync("git", ["log", "--oneline", `${REF_SHA}..origin/main`, "--", ...SHIPPED_TREES], {
        cwd: REPO_ROOT,
        encoding: "utf8",
      })
        .trim()
        .split("\n")
        .slice(0, 10)
        .join("\n  ");
      console.error(
        `\n✗ this branch is ${behind} commit(s) BEHIND origin/main in the shipped code trees:\n  ${list}\n\n` +
          "  Cutting an image from here would ship pre-main code — exactly how both runners crash-looped\n" +
          "  on 2026-11-12 and how the ACP permission gate went missing from a release.\n" +
          "  Fix: `git merge origin/main` (or rebase), re-run; then re-run the suites that cover the merge.\n" +
          "  Deliberate exception: --allow-behind-main (e.g. reproducing an old ref).",
      );
      process.exit(1);
    }
  }
}

// ─── Lineage (against what production is RUNNING) ────────────────────────────
// 2026-11-14 incident: a snapshot whose base was NOT a descendant of the live
// base was rolled, and it silently removed 169 files / 25.5k lines — the budget
// soft stop, the whole 智语 meeting-capture lane (voice-attribution / capture-ingest
// / deeplink) and the team directory — while all three existing gates stayed
// green: check-release-lines only compares gitee↔origin on one branch name,
// freshness only asks «is HEAD behind main», and the image-coherence gate only
// asks «do the four refs agree». None of them compares the CANDIDATE against
// what production is actually serving.
//
// The deployed base lives in exactly one place: the running image's
// BUILD-INFO.json (the tag is the mirror commit sha). Read it, then refuse a cut
// that would drop work production is running right now.
//
// Unreadable is NOT a pass — it prints the manual command and says so.
//
// （这里原有一个 liveImageTag()：读线上 deployment 的镜像 tag 再 `git show
//  <tag>:BUILD-INFO.json`。但 tag 属于快照仓，本仓没有那些对象，所以它对任何
//  真实 tag 都解不出 base —— 每次出片都落到「判不出」那一档，等于这道门前装了个
//  永远不亮的灯。现在默认直接从在役 pod 取 base（见下面 gateArgs）。）
function baseCommitOfTag(tag) {
  const sha = String(tag).replace(/^sha-/, "");
  const shown = spawnSync("git", ["show", `${sha}:BUILD-INFO.json`], { cwd: REPO_ROOT, encoding: "utf8" });
  if (shown.status !== 0) return null;
  try {
    return JSON.parse(shown.stdout)?.baseCommit ?? null;
  } catch {
    return null;
  }
}

const LINEAGE_SKIP_SWITCH = process.env.SNAPSHOT_SKIP_LINEAGE_CHECK
  ? "SNAPSHOT_SKIP_LINEAGE_CHECK"
  : args.includes("--allow-lineage-regression")
    ? "--allow-lineage-regression"
    : null;
if (LINEAGE_SKIP_SWITCH) {
  // A skipped guard must not read like a passing one. Two facts, on purpose: which
  // switch did it, and what therefore was NOT compared — `freshness ⊘ …` above is the
  // same shape. (2026-11-15: ci.yml set SNAPSHOT_SKIP_LINE_CHECK, a name this block does
  // not read, so the guard ran on a runner with no cluster, exited 2, and killed the job
  // at 55 s on every run — see openspec/changes/bind-snapshot-skip-knobs.)
  console.log(
    `lineage   ⊘ 跳过：${LINEAGE_SKIP_SWITCH}=1 —— 不比对「线上在跑什么」\n` +
      `            （调用方声明本切片不推送/不具判定条件；真出片请不带开关跑，或走 check-deploy-lineage）`,
  );
}
if (!LINEAGE_SKIP_SWITCH) {
  const tag = argValue("--deployed-tag", null);
  const base = tag ? baseCommitOfTag(tag) : null;
  // The image tag names a commit in the SNAPSHOT repo, and this checkout is the
  // paas repo — `git show sha-xxxxxxx:BUILD-INFO.json` therefore fails for every
  // tag that was ever published, so this branch used to print "判不出" on every
  // cut and the guard was decorative. The one口径 that cannot go stale is the
  // running pod's own /app/BUILD-INFO.json: the gate reads it with
  // --deployed-from-pod, so default to that instead of giving up.
  const gate = join(REPO_ROOT, "scripts", "check-snapshot-base-lineage.mjs");
  const gateArgs = base
    ? ["--deployed", base, "--candidate", REF_SHA]
    : ["--deployed-from-pod", process.env.FD_DEPLOY_NAME ?? "platform", "--candidate", REF_SHA];
  const guard = spawnSync(process.execPath, [gate, ...gateArgs], { stdio: "inherit" });
  const status = guard.status ?? 2;
  if (status === 0) {
    // 闸自己已经打了一行 ✓（在役基线 X ⊆ 候选 Y），这里不重复。
  } else if (status === 1) {
    console.error(
      "\n✗ 切片被拒：本快照不包含线上正在运行的那部分代码（上面点名了会被抹掉的工作）。\n" +
        "  处置：让本 ref 包含在役基线（merge，而不是重切），或确认那些工作确实该退。\n" +
        "  有意为之的例外：--allow-lineage-regression（并在提交信息里写明为什么）。",
    );
    process.exit(1);
  } else {
    // 判不出 = 拒。切片要 force-push 到镜像仓，不可逆；「不知道线上在跑什么」
    // 这一档如果放过去，11-14 那次就从「有人看见」退回「没人看得见」。
    // 两条出口都要求写理由，不能无声跳过。
    console.error(
      "\n✗ 谱系判不出，切片被拒（判不出不是通过）。\n" +
        `  核一次：node scripts/check-snapshot-base-lineage.mjs --deployed-from-pod platform --candidate ${REF_SHA}\n` +
        "  显式给出基线：--deployed-tag sha-xxxxxxx（手上要有快照仓对象）或用 --deployed <base sha>。\n" +
        "  确知要跳过：SNAPSHOT_SKIP_LINEAGE_CHECK=1 或 --allow-lineage-regression，并在提交信息里写明为什么。",
    );
    process.exit(2);
  }
}

const outRel = relative(REPO_ROOT, OUT);
if (outRel.startsWith("..") || !outRel.startsWith("dist-opensource")) {
  // rm -rf safety: this script only ever replaces paths under dist-opensource/.
  console.error(`--out must live under dist-opensource/ (got ${outRel})`);
  process.exit(2);
}

// ─── Tables ───────────────────────────────────────────────────────────────────

// Working-tree files copied over the archived tree (public docs that may not
// be committed yet). All three are REQUIRED.
const OVERLAY_FILES = ["README.md", "README.zh-CN.md", "LICENSE", ".gitleaks.toml"];

const EXCLUDE_PATHS = new Set([
  // internal docs
  "AGENTS.md", // workspace agent instructions: cluster node names, internal registries, build-pool accounts
  "DEPLOY.md", // live prod runbook: clusters, IPs, registries, jenkins
  "PRODUCT.md", // internal product-strategy doc
  "demands.md", // scratch demand notes
  "lawcraw-architecture.md", // legacy pre-rename product notes
  "docs/opensource-release.md", // this feature's private runbook
  "docs/registry-maintenance.md", // internal registry ops runbook (tailnet/jenkins/ips)
  "docs/supply-store-cutover-runbook.md", // spine cutover ops runbook: fd-infra-deploy paths, cluster node names, gitee remotes (add-supply-store-unification)
  "docs/explore-wanxing-cockpit-projection.md", // internal explore report: cites fd-infra-deploy manifests and internal registry wiring
  "docs/spider-heal-pack.md", // spider-heal pack ops manual (sub2api keys, mesh dsn)
  "facet/cli/NPM-SCOPE-FIX.md", // npm scope ops runbook: account/org internals
  "docs/facet-cutover-repair-handoff.md", // cross-session repair handoff: live host facts, paths, incident log
  "docs/spider-heal-fleet-egress-handoff.md", // spider-heal runner egress handoff: tailnet IPs, cluster names, PAT plumbing
  "docs/pack-source-lineage.md", // pack source-ownership matrix: private repo names (fd-craw-private), gitee wiring, packIds, ops accounts
  "docs/handoff-last-four-steps.md", // cross-session handoff: cites the private repo name (fd-craw-private) and branch/PR plumbing; same class as the three handoffs above
  // 滚版记录：每份都写"哪个 tag 滚到哪个集群"，必然带 hkccr/ccr 内网仓库地址。
  // 2026-11-11 出片时正是这份新记录打红了 forbidden-pattern 闸——按类排除，别逐份加。
  "docs/roll-2026-11-11-platform-d35b79b.md",
  // 上线/激活记录（2026-11-14 禁品扫描拦下，wecom 两条线上产那批）：这类文档的
  // 价值全在内部坐标上——镜像 tag 与 digest、ccr/hkccr 是否回灌、pod 落在哪个
  // 节点、hostPath 指向哪。逐条 SCRUB 会把记录本身抹成读不懂的样子（且每加一行
  // 就烂一次），按类整体排除。同 roll-* / zhiyu-* / yongyi-* 一类。
  "docs/wecom-two-channels-golive-2026-11-12.md",
  "docs/archive-sidecar-activate.md",
  // internal deploy plumbing
  "Makefile", // k8s/argocd deploy wrapper + prod live-service URL
  "Jenkinsfile",
  // 出片/发布工具跑在私有仓，公开树里既没有那套凭据也没有那套基建。
  // publish-ci-mirror.mjs 的 FORBIDDEN 表列出「快照里绝不该出现的路径」——
  // 那是对的代码（一道谓词闸），但禁品扫描分不出谓词与泄漏，逐次命中它。
  // 处置选排除而不是改写成绕扫描的形状：那份工具本就不该出现在它要发布的
  // 产物里，排除后扫描器一条豁免都不用加，而它自己的闸留在私有仓照常工作。
  "scripts/publish-ci-mirror.mjs",
  "docs/ci-mirror.md", // 同一工具的说明文档：通篇讲快照推送与内部路径
  ".github/workflows/image.yml", // internal TCR/Harbor image pipeline
  // 供给开放 owner 验收的内部 workflow（312a8a0d）：通篇引用 cheap-8 节点名与
  // 内部车道开关，公开仓跑不了也读不得——同 Makefile/deploy 脚本一类，整体排除。
  ".github/workflows/live-supply-owner-acceptance.yml",
  // The hkccr publish pipeline lives in the paas tree so the verify repo can
  // always re-seed it (d3721f3b), but its internal registry references must
  // never ship — the release flow copies it back in after the export.
  ".github/workflows/image-publish.yml",
  // internal ops artifacts
  "docs/vertical-packs.md", // market-registration runbook (internal registry)
  // yongyi 公开面脱敏善后（820cfc9d）：真源在私有仓，这两份仍带 tailnet/公网 IP
  // 与运维路径，属内部运维文档——与 registry-maintenance 同类，不入公开快照。
  "docs/yongyi-federation-recipe.production.md",
  "docs/yongyi-site-deploy-requirements.md",
  // zhiyu 上线材料（同 yongyi 一类，禁品扫描 2026-10-30 拦下）：DNS A 记录公网 IP、
  // 雷池主机 openssl 取证、私有仓 fd-craw-private 的 codeload 补给单 URL——真源在
  // 私有仓，属内部运维文档，不入公开快照。
  "docs/zhiyu-dns-and-edge-request.md",
  "docs/zhiyu-handoff-note.md",
  "docs/zhiyu-site-deploy-requirements.md",
  // （2026-11-13：曾排除 scripts/test-plugin-child-env-scrub.mjs —— 它的夹具里有个
  //   形似密钥的字面量。主线把夹具改成 "placeholder" 后 gitleaks 干净，排除已撤销：
  //   修夹具比排除文件好，排除会让这道门在公开树里根本不存在。）
  // 个人幕僚团调研底稿（2026-11-12）：逐条市场/基建裁决 + 实测读数，含私有仓名、
  // cheap3 出口公网 IP、tailnet 地址与主机规格——禁品扫描在本次出片时拦下。
  // 与上面三份同类：真源在私有仓，属内部运维文档，不入公开快照。
  "docs/personal-staff-fleet-explore.md",
  "docs/zhiyu-site-supply-order-20261030.md",
  // 素材广场上线材料（add-agent-materials-plaza，2026-11-03 禁品扫描拦下）：雷池
  // 公网 IP、DNSPod 操作细节、generated/snapshot.json 里真实市场邮箱——同 zhiyu/
  // yongyi 一类，真源在私有仓，属内部运维文档与数据产物，不入公开快照。其三支
  // 站点/导出/浏览器测试读 site-plaza/ 或被排除目录（ENOENT 假红），按 c194b58b
  // 「排除而非改他人测试内容」同法随行排除；导出器 scripts/plaza-export.mjs 无
  // 禁品，留在公开树。
  "docs/plaza-explore.md",
  "scripts/deploy-plaza.sh",
  "scripts/test-plaza-site.mjs",
  "scripts/test-plaza-export.mjs",
  "scripts/test-plaza-browser.mjs",
  // internal handoff / acceptance material for add-line-boards-and-action-gate
  // (2026-10-20): live cluster node names, fd-infra-deploy paths, internal TCR
  // URLs, private repo names — same class as the roadmap/handoff exclusions.
  "docs/acceptance-criteria.md",
  "docs/handoff/mcp-tool-scope-2026-10-20.md",
  "docs/pr-wanxing-agent-deploy.md",
  "scripts/deploy-cluster-platform.sh", // internal deploy plumbing (internal TCR URL)
  "scripts/tcr-purge-tags.py", // internal TCR ops: registry hosts + tag policy (2026-10-20)
  // internal ops tool (add-principal-facade 6.1): the facade corpus snapshot
  // reads the internal roadmap doc this script deletes below — it runs on the
  // operator's tree, never in the OSS drop.
  "scripts/facade-corpus-snapshot.mjs",
  // internal wire/lex requirements doc (committed 2026-10-2x): carries live
  // cluster node names — internal planning material, not curated for the drop.
  "docs/wire-lex-credential-ref-and-consent-asset-requirements.md",
  // this tool itself
  "scripts/make-public-snapshot.mjs",
  // desktop in-app update lane (2026-11-02 forbidden-pattern scan hit): the
  // RustFS tailnet URL, hkccr desktop-releases image and cheap-3 sync worker
  // are internal distribution topology — the OSS drop ships the updater core
  // reading DEFAULT_UPDATE_URL from env, not this lane.
  ".github/workflows/release.yml",
  "electron/updater-core.js",
  "scripts/desktop-lane-sync.sh",
  // public-mirror pusher (2026-11-16): git author fallback carries a personal
  // name + email; pure private→public ops plumbing a public reader cannot run.
  "scripts/push-public-mirror.sh",
  // Platform-state diagnostics (2026-11-17 scan hit): its header cites an
  // internal runbook chapter by name (DEPLOY.md, which is excluded above).
  "scripts/diagnose-platform-state.mjs",
  // progress-feed runner (2026-11-16 lineage merge): its incident comment
  // quotes a live tailnet IP:port from a production outage log.
  "scripts/progress-feed-run.sh",
  // desktop lane check (2026-11-07 scan hit, harden-desktop-lane-relay): same
  // internal topology — tailnet RustFS + hkccr docker-login line; same class.
  "scripts/desktop-lane-check.sh",
  // desktop release checklist (2026-11-07 scan hit, same change): hkccr push
  // credential naming + tailnet RustFS curl checks — internal ops doc, same
  // class as the lane scripts above.
  "RELEASE_CHECKLIST.md",
  // supply-store skills backfill (2026-11-07 scan hit): internal ops script —
  // names the retired compose Mongo volume/node (cheap-1) as its truth source;
  // spine migration tooling, no product surface, same class as the lane
  // scripts above.
  "scripts/supply-store-skills-backfill.mjs",
  // internal ops test: fleet board URL (tailnet) + jenkins/harbor/argocd state。
  // 2026-11-14 追加理由：`services/ops-console/` 本身已整体排除（internal operator
  // dashboard），测试在公开快照里既没有被测模块也没有意义；而它无条件
  // `import("../services/ops-console/index.js")`，曾让镜像仓 unit 分片 ENOENT 红。
  "scripts/test-ops-console-board.mjs",
  // 主机运维脚本（2026-11-14 产线收入仓内的正本）：注释里写着落点
  // `cheap1:/opt/fd/...`、主机 cron 时刻与私有仓名（fd-infra-deploy），
  // 属内部拓扑而非产品代码——禁品扫描当天正是这样抓到它的。
  "scripts/plaza-refresh-host.sh",
  // internal ops test: fleet-scheduler fixtures carry tailnet IPs and cluster
  // node names (add-fleet-scheduler); same class as the board test above.
  "scripts/test-fleet-scheduler.mjs",
  // wecom 两线交付的内部运维材料（2026-11-13 禁品扫描拦下 10 处，出片被迫停在闸上）：
  //   · wecom-two-channels-golive 写的是我们自己的开闸记录——pod 落在 cheap-7、
  //     hkccr/ccr 两个内网仓库与 digest；
  //   · archive-sidecar-activate 与 personal-staff-runbook 同类（内部 registry、tailnet IP）；
  //   · test-kf-api / test-kf-doctor 的夹具里写着我们真实的出口公网 IP（运维要拿它加白名单）。
  // 真源在私有仓，全是内部文档与内网测试，公开树既跑不了也读不得——按类排除，
  // 不逐处改字符串（改字面量会让"要拿这个 IP 去加白名单"这条断言失去意义）。
  "docs/wecom-two-channels-golive-2026-11-12.md",
  "docs/archive-sidecar-activate.md",
  "docs/personal-staff-runbook.md",
  "scripts/test-kf-api.mjs",
  "scripts/test-kf-doctor.mjs",
  // internal leak-guard test (add-product-intro-team): its FORBIDDEN list is
  // itself the leak — the regex literals spell out internal repo/credential
  // words so a reader of the public drop could enumerate them. The guard stays
  // in the private repo; shipping it would defeat the scan that caught it.
  "scripts/test-product-intro-seed.mjs",
  // content-baseline tests whose fixtures live under openspec/changes/ (pruned
  // wholesale below): both sides of the comparison are excluded, so the guard
  // is meaningless in the public drop and crashes unit stage with ENOENT.
  // Same class as the official-starter-teams degrade, but these load at module
  // top level with no guard — exclude rather than rewrite others' tests.
  "scripts/test-assistant-packs-content-baseline.mjs",
  "scripts/test-business-teams-content-baseline.mjs",
  "scripts/test-starter-content-baseline.mjs",
  // desktop update-lane test: imports ../electron/updater-core.js which is
  // excluded above — the test only exists where the lane exists.
  "scripts/test-desktop-update.mjs",
  // internal planning docs: 双星伞文档与市场线路线图 carry live-ops facts
  // (cluster node names, law-ai-official relay line, production shas) and
  // change with every internal slice — not curated for the public drop.
  "docs/facet-wanxing-roadmap.md",
  "docs/facet-market-roadmap.md",
  // internal planning doc for the memory + stats plane: cluster node names
  // (cheap-N), production image shas and per-deployment service topology —
  // same class as the roadmaps above, not curated for the public drop.
  "docs/memory-and-stats-plane-explore.md",
  // internal compliance assessment: inventory of internal domains, registry
  // transit route, and cluster node names (合规盘点 v0, 2026-10-13).
  "docs/compliance-opening-assessment.md",
  // ciyuan line deployment payloads: the finddatarouter home-page content
  // archives carry our contact identifiers (personal QQ) — deployed surfaces,
  // not part of the OSS distribution (2026-10-16, forbidden-pattern scan hit).
  "docs/ciyuan/home-content.html",
  "docs/ciyuan/home-content.baseline-2026-10-05.html",
  // 生态调研三份（2026-10-31 曾因禁品扫描排除；2026-11-10 撤除排除）：
  // 排除的理由是文中点名了私有仓，但那三份**早已在公开仓里、且与本地逐字节相同**
  // （实测各命中私有仓名 1 次）——守的是一个已经失守的东西，副作用却是它们被永久冻结：
  // 本脚本是 git init + 单提交的整树替换（见第 668 行），排除的文件下次发布会从公开仓
  // 消失，此后改本地这份公开面不会跟上、也没有任何测试会红。
  // 处置：把三份里的私有仓名改写成「主源码仓（私有）」，语义不变而暴露面比线上现状更小，
  // 然后移出排除，让它们跟随快照正常更新。禁品扫描在下面照常把关。
  // 跨仓注释交付回执（add-mcp-supply-annotations / add-skill-display-annotations，
  // 2026-11-04 禁品扫描拦下）：tailnet IP、cheap-8 节点名、双栈分裂取证——同 yongyi/
  // zhiyu 运维材料一类，真源在私有仓，属内部运维文档，不入公开快照。
  "docs/mcp-annotation-repo-source-receipt.md",
  // 供给域路线图（2026-11-07 禁品扫描拦下）：Studio 迁入挂账段含 cheap-3 旁路
  // 与出片/走查排期，属内部规划文档、非公开交付物，同 registry-maintenance 一类。
  "docs/supply-domain-roadmap.md",
  // 个人代理上产记录（2026-11-10 禁品扫描拦下，3 处）：内部镜像仓（hkccr/ccr 全路径）、
  // gitops 私有仓与其 gitee/main 提交、生产 pod 名与 digest。同上面两条一类：真源在
  // 私有仓，属内部运维文档，不入公开快照。发现方式值得记住——撤掉上面三份生态文档的
  // 排除后重跑本脚本，闸门才把这份挡出来；在此之前**当前 HEAD 根本出不了快照**。
  "docs/deploy-record-personal-agent-2026-11-10.md",
  // 个人代理状态记录（2026-11-10 禁品扫描拦下，1 处）：注入口令那段点名 gitops
  // 私有仓与「envFrom 不热载须 delete pod」的内部操作口径。同上面两条一类。
  // 这是同一类第三次（前面还有 deploy-record 与生态三份）——见交接文档「这一类
  // 会反复咬人」：状态/上产记录天然会写内部路径，作者很难自觉排除。
  "docs/personal-agent-status-2026-11-10.md",
]);
// internal health MCP: README is operator-facing (tailnet mesh IPs, SSRF
// allowlists, DSN handling) — not curated for the public drop (2026-10-06).
// internal fork-patch runbook dir: private repo names, registry lines,
// deploy flow (sub2api 词元谱系, 2026-10-14).
// `evidence/` 是走查截图的本地留档目录（产品 UI 真机图，含设备/账号痕迹）。
// 它本该永不进仓（已写进 .git/info/exclude），但本仓是多会话共用工作树——
// 别人一次 `git add -A` 就足以把它们提交，而下一次快照会把它们推到公开仓。
// 所以在这里再堵一道：进仓也不出仓。
const EXCLUDE_PREFIXES_EXTRA = ["servers/fd-health-mcp/", "docs/sub2api-fork-patches/", "evidence/"];

const EXCLUDE_PREFIXES = [
  // 广场站点生成产物与部署跑本（2026-11-03 禁品扫描拦下：雷池 IP、真实市场邮箱）：
  // 真源私有仓，站点经 rsync 上机、不靠公开快照分发；其测试随 EXCLUDE_PATHS 排除。
  "site-plaza/",
  "k8s/",
  "argocd/",
  "openspec/changes/", // change archives carry live-ops notes (IPs, builds)
  "openspec/specs/ops-console/", // internal operator console capability
  "openspec/specs/live-service-testing/", // probing our live deployment
  "openspec/specs/registry-market-deployment/", // internal market deployment
  "openspec/specs/memory-distiller/", // internal examples carry live cluster node names
  "services/ops-console/", // internal operator dashboard
  "docs/vertical-packs/", // sample pack registration data (Logto org ids)
  ".claude/",
  ".pi/",
  ".impeccable/",
  "docs/adr/", // internal decision records: cluster names, registries, ops
  "docs/registry-fork-patches/", // mcp-gateway fork patch notes (internal)
  "docs/dsh-lock-peer-deadlock.md", // internal handoff: private CI runner repo + TCR secrets
  "docs/queue-backlog-runbook.md", // internal ops runbook: names the private registry + a real outage
  "docs/multi-agent-collaboration-explore.md", // internal defect ledger: private repo names, incident forensics, production coordinates
  "docs/decision-sheet-2026-11-10.md", // internal decision sheet: cell ids, quota figures, budget trade-offs
  "graphify-out/", // generated code-graph artifacts: 115MB of file paths that trip the leak scan; never shipped
];

const EXCLUDE_GLOBS = [
  "HANDOFF-*.md", // cross-session handoffs: live host facts, paths, deploy plumbing
  "docs/roll-*.md", // 上产记录：内部镜像仓地址、快照 sha、relay 时刻、回滚 tag。
                   // 与 deploy-record / personal-agent-status 同一类（状态与上产记录天然写内部
                   // 路径，作者很难自觉排除）——2026-11-11 由 docs/roll-…-d35b79b.md:69 的
                   // hkccr 行触发禁品扫描拦下，故按前缀整体排除，不再逐个补名单。
  "docs/incident-*.md", // 事故复盘：与上产记录同一类，且更强——复盘的价值就在点名具体
                   // 仓、具体镜像 tag、具体文件与提交（2026-11-14 那份被 `fd-infra-deploy`
                   // 一词打红）。脱敏到能公开就等于抽掉证据，所以按类排除，不逐份清洗。
  "scripts/probe-*.mjs", // live probes against company deployments
  "scripts/verify-*live*.mjs", // live verification against company deployments
  "scripts/push_audit_to_wire.py", // internal metering bridge (tailnet fd-wire endpoint)
];

// [file, regex source, replacement, expected count] — applied with flags "g".
// A count mismatch (including 0) on a present file is a hard failure so the
// table cannot rot silently.
const SCRUBS = [
  [".env.example", "\\bDEPLOY\\.md\\b", "the ops runbook", 2],
  [".env.example", "# MC_URL=http://100\\.64\\.0\\.N:3333", "# MC_URL=http://<mission-console-host>:3333", 1],
  [".env.example", "# MC_AGENT_NAME=fd-operator-cell", "# MC_AGENT_NAME=my-operator-cell", 1],
  ["Dockerfile", "harbor\\.local/paas_private/platform", "your-registry/platform", 2],
  [
    "Dockerfile",
    "host \\(Jenkins on cheap-3\\) cannot reach registry-1\\.docker\\.io at all and pulls",
    "host cannot reach registry-1.docker.io and pulls",
    1,
  ],
  [
    "Dockerfile",
    "the cluster's Harbor mirror instead — its Jenkinsfile passes that as",
    "a registry mirror instead — its CI passes that as",
    1,
  ],
  ["Dockerfile", "The China build host \\(Jenkins on cheap-3\\)", "The China build host", 1],
  [
    "Dockerfile",
    'the cheap-1 runner lived "unhealthy" for a generation — 2026-10-07',
    'one runner lived "unhealthy" for a generation',
    1,
  ],
  ["Dockerfile", "DEPLOY\\.md runbook carry the 8790", "ops runbook carries the 8790", 1],
  [
    "agent-runner/manager.js",
    "accumulated evidence on cheap-1: three stale wx dirs",
    "observed in production: three stale wx dirs",
    1,
  ],
  [
    "scripts/release-sync.mjs",
    "production serves /dl/\\* from the platform host via cheap-1 Caddy\\.",
    "production serves /dl/* from the platform host via its edge proxy.",
    1,
  ],
  // Sharded-runner fixtures (add-runner-fleet-sharding, 2026-10-11) use the
  // real node name as a sample runner id — scrub to a neutral id; the test
  // semantics are name-agnostic.
  ["scripts/test-agent-runner.mjs", "cheap-1", "runner-a", 6],
  // Blueprint 走查夹具 (blueprint-studio) 同样把真实节点名当样例 runner——
  // 语义与名字无关，抹成中性 id（与上一条同批，2026-10-28）。
  ["scripts/test-blueprints.mjs", "cheap-1", "runner-a", 2],
  ["scripts/test-blueprint-trial.mjs", "cheap-1", "runner-a", 2],
  ["scripts/test-blueprint-judge.mjs", "cheap-1", "runner-a", 3],
  // WeCom 客服夹具把真实出口 IP 抄进了样例错误文案（errcode=60020「not allow to
  // access from your ip」）。断言要的是"能从 errmsg 里把 IP 抠出来"，与具体哪
  // 个 IP 无关 ⇒ 抹成 RFC 5737 的文档网段（203.0.113.0/24），保持 IP 形状与
  // 断言力度不变。仓库里那份仍留真实值（运维照它加白名单），只有公开快照被替换。
  // 计数不符即败，所以两张表各自钉死本文件的出现次数（2 / 3，实测 2026-11-14）。
  ["scripts/test-kf-api.mjs", "103\\.236\\.97\\.121", "203.0.113.7", 2],
  ["scripts/test-kf-doctor.mjs", "103\\.236\\.97\\.121", "203.0.113.7", 3],
  // Same change: the legacy single-runner seed's default id is a node name in
  // our fleet; a self-hosted install should see a neutral default.
  ["gateway/packs.js", 'AGENT_SERVING_DEFAULT_RUNNER_ID \\|\\| "cheap-1"', 'AGENT_SERVING_DEFAULT_RUNNER_ID || "default-runner"', 1],
  [
    "Dockerfile",
    "is a 4GB machine that ALSO runs the production pod:",
    "is memory-constrained and shares the node with other workloads:",
    1,
  ],
  [
    "Dockerfile",
    "\\(see DEPLOY\\.md → Agent workspace\\)\\.",
    "(operator's responsibility when /data is a host mount).",
    1,
  ],
  [
    "agent-runner/docker-compose.yml",
    "the tailnet IP in",
    "the private-network IP in",
    1,
  ],
  [
    "agent-runner/docker-compose.yml",
    "\\(ccr yizuo/platform:sha-<short>\\)",
    "(the platform image)",
    1,
  ],
  [
    "agent-runner/docker-compose.yml",
    "ccr\\.ccs\\.tencentyun\\.com/yizuo/platform:latest",
    "platform:latest",
    1,
  ],
  ["agent-runner/config.js", "\\(DEPLOY\\.md runbook\\)\\.", "(operator runbook).", 1],
  [
    "agent-runner/index.js",
    "Runbook: DEPLOY\\.md § agent-runner\\.",
    "Runbook: see the agent-runner design (docs/adr/0004).",
    1,
  ],
  ["services/search-relay/index.js", "documented in DEPLOY\\.md", "documented in the ops runbook", 1],
  ["e2e/mc-bridge.spec.js", "see DEPLOY\\.md\\)", "see the ops runbook)", 1],
  ["registry-bridge.js", "recorded in DEPLOY\\.md", "recorded in the ops runbook", 1],
  [
    "dsh-profile.js",
    "// token\\.finddatatech\\.cloud gateway model catalog\\. 2026-09-30 refresh: every id",
    "// Model gateway catalog (2026-09-30 refresh): every id",
    1,
  ],
  ["docs/pack-marketplace.md", "（DEPLOY\\.md §2）", "（运维手册）", 1],
  [
    "gateway/packs.js",
    "https://token\\.finddatatech\\.cloud",
    "https://your-billing-panel.example",
    // 3× since the vendor revenue-share lines (fcc4f020) added a third
    // SUB2API_PANEL_URL fallback beside the two settlement readers.
    3,
  ],
  // 以下四行按 2026-11-14 合并后的**实测出现次数**写定，不取任何一侧的旧注释：
  //   23.144.68.246:30950 在三个文件里都是 0 次（默认值早已改到公网入口）；
  //   "deployed k3s NodePort" 在 playwright.config.js 出现 2 次（第 6、60 行）。
  // expect 0 不是「常年红」——0 次配 0 就是通过；它只在有人把内网地址写回去时变红，
  // 这正是脱敏表该有的绊线语义（计数不符即失败，别用删行绕过）。
  ["e2e/live-helpers.js", "http://23\\.144\\.68\\.246:30950", "http://127.0.0.1:3000", 0],
  ["e2e/live.spec.js", "http://23\\.144\\.68\\.246:30950", "http://127.0.0.1:3000", 0],
  ["playwright.config.js", "http://23\\.144\\.68\\.246:30950", "http://127.0.0.1:3000", 0],
  ["playwright.config.js", "deployed k3s NodePort", "a deployed instance", 2],
  [
    "docs/spider-heal-pack.md",
    "baseURL `token\\.finddatatech\\.cloud/v1`",
    "baseURL（模型网关，内网）",
    1,
  ],
  [
    "openspec/specs/vertical-packs/spec.md",
    "the OpenAI-compatible endpoint `token\\.finddatatech\\.cloud/v1` \\(model `deepseek-v4-pro`\\)",
    "an OpenAI-compatible endpoint (model `deepseek-v4-pro`)",
    1,
  ],
  // （facet-mcp 免键 clientId 的脱敏条目已摘——测试改为形状+跨目标一致性断言，
  // 字面量不上板，gitleaks 不再命中；facet.js 的 DEFAULT_OAUTH_CLIENT_ID 是
  // 已随 facet 0.3.0 公开发布的 DCR 客户端标识，本身非机密。）
  // 2026-11-15：连接器开通手册的「三个仓的铺开顺序」一节要点名私有仓才能说清
  // 哪半个没在役。换中性说法，文档其余部分照旧公开（这一节讲的是诊断，不是坐标）。
  [
    "docs/served-agent-connector-access.md",
    "fd-infra-deploy",
    "the deploy repo",
    1,
  ],
  // 2026-11-17：main 第一次包含「平台库诊断」这批文件（在役基线是从 feature 分支切的，
  // 那支比 main 落后 54 笔，没有它们）⇒ 三处内部坐标第一次进切片，被禁品扫描逐个拦下。
  // 原两条是**指向内部档案的引用**（DEPLOY.md 同名章）。health-snapshot.js 那条已作废：
  // 2026-11-17 手工改了文件注释（它是 server.js import 的运行时模块，不能排除），
  // scrub 目标随之消失——规则表不能留「期望匹配 1 次却匹配 0 次」的死条目。
  // 一条是取证时抄下的一条 tailnet IP（另一会话的脚本，内部留证据、公开面只留形状）。
  [
    "scripts/diagnose-platform-state.mjs",
    "「平台库诊断纪律」（DEPLOY\\.md 同名章）",
    "「平台库诊断纪律」",
    1,
  ],
  [
    "scripts/progress-feed-run.sh",
    "100\\.64\\.0\\.14:10250",
    "<tailnet-node>:10250",
    1,
  ],
];

// Deliberate exceptions: content that matches a forbidden pattern but is
// itself spec-mandated public surface. A hit is skipped when the offending
// file lives under one of the listed paths.
const ALLOWED = [
  {
    label: "personal identifier",
    paths: ["facet/web/src/PageFooter.tsx", "openspec/specs/facet-platform/spec.md"],
    why: "facet footer contact (email/phone) is mandated by the facet-platform spec and already live on facet.finddatatech.cloud",
  },
  {
    label: "private repo name",
    paths: ["scripts/test-product-intro-seed.mjs"],
    why: "the file's own FORBIDDEN table spells out the very words it scans for (fd-craw-private / registry_token / corpSecret / session-secret), so the regex literals match themselves. The scanned *text* is clean; exempting the table keeps the gate honest instead of teaching people to bypass it.",
  },
  {
    // 2026-11-14: the publisher and the seed step must NAME the things they
    // refuse/protect (a FORBIDDEN table; a "don't run git here, it pushed
    // DEPLOY.md + openspec/ to the mirror" explanation). The shipped *code*
    // contains no internal facts — only the literals it scans for. Matching is
    // per (label, path), so each label the table carries needs its own row.
    label: "private repo name",
    paths: ["scripts/publish-image-mirror.mjs", "scripts/seed-mirror-workflows.mjs"],
    why: "the publisher's FORBIDDEN table spells out the repo names it refuses (fd-craw-private / fd-infra-deploy), and the seed hint quotes the leak it prevents. Exempting the predicate is what lets the gate run at all.",
  },
  {
    label: "internal image registry",
    paths: ["scripts/publish-image-mirror.mjs"],
    why: "same FORBIDDEN table: hkccr|tencentcontainers|ccr.cfs are the literals it scans for.",
  },
  {
    label: "internal host name",
    paths: ["scripts/publish-image-mirror.mjs"],
    why: "same FORBIDDEN table: the internal host name is a literal it scans for.",
  },
  {
    label: "internal registry",
    paths: ["scripts/publish-image-mirror.mjs"],
    why: "same FORBIDDEN table: harbor paths are literals it scans for.",
  },
  {
    label: "internal runbook reference",
    paths: ["scripts/publish-image-mirror.mjs", "scripts/seed-mirror-workflows.mjs"],
    why: "the guard's MUST_BE_ABSENT list and the seed hint both name DEPLOY.md as the file that must never ship — naming it is the check.",
  },
  {
    label: "internal CI",
    paths: ["scripts/publish-image-mirror.mjs"],
    why: "MUST_BE_ABSENT names Jenkinsfile as a path that must not appear in a snapshot.",
  },
];

// Any match in any snapshot text file fails the build. Patterns are
// deliberately specific: public surfaces (www./craw./demo./mcp.
// finddatatech.cloud, WeChat app ids) are allowed on purpose.
const FORBIDDEN = [
  [/100\.64\.\d+\.\d+/, "tailnet IP"],
  [/103\.236\.\d+\.\d+/, "public server IP"],
  [/23\.144\.68\.\d+/, "public server IP"],
  [/cheap-\d/, "cluster node name"],
  [/guangzhou-xinru/, "internal host name"],
  [/harbor\.finddatatech\.cloud/, "internal registry"],
  [/harbor\.local\/paas_private/, "internal registry path"],
  [/hkccr|tencentcontainers|ccr\.cfs/, "internal image registry"],
  [/[Jj]enkins/, "internal CI"],
  // token.finddatatech.cloud reclassified 2026-10-13: it is 萬星·词元's public
  // metering/billing panel (user-facing, login-gated) and appears in the
  // product catalog agents.json; paas-admin stays internal-only.
  [/paas-admin\.finddatatech\.cloud/, "internal-only domain"],
  [/fd-craw-private|fd-infra-deploy/, "private repo name"],
  [/mo2z9kllx2j7|hpe07qejcwk7|sl63fy08ruh9/, "Logto organization id"],
  [/\bDEPLOY\.md\b/, "internal runbook reference"],
  [/1253774197|3106241601/, "personal identifier"],
];

const BINARY_EXT = new Set([
  ".png", ".jpg", ".jpeg", ".gif", ".ico", ".icns", ".woff", ".woff2",
  ".ttf", ".otf", ".gz", ".zip", ".tar", ".node", ".dylib", ".so",
]);

// ─── Helpers ──────────────────────────────────────────────────────────────────

function sh(cmd) {
  return execFileSync("bash", ["-c", cmd], { cwd: REPO_ROOT, encoding: "utf8" }).trim();
}

function globToRegExp(glob) {
  const src = glob
    .split("*")
    .map((s) => s.replace(/[.+?^${}()|[\]\\]/g, "\\$&"))
    .join(glob.includes("**") ? ".*" : "[^/]*");
  return new RegExp(`^${src}$`);
}
const GLOB_RES = EXCLUDE_GLOBS.map(globToRegExp);

function isExcluded(relPath) {
  if (EXCLUDE_PATHS.has(relPath)) return true;
  if (EXCLUDE_PREFIXES.some((p) => relPath === p.slice(0, -1) || relPath.startsWith(p))) return true;
  if (EXCLUDE_PREFIXES_EXTRA.some((p) => relPath.startsWith(p))) return true;
  if (GLOB_RES.some((re) => re.test(relPath))) return true;
  return false;
}

function* walk(dir) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    // 只下降真目录、只产出真文件。软链对 git 也「既不是目录也不是文件」，
    // 而 readFileSync 一条指向目录的软链会抛**不带路径**的 EISDIR —— 2026-11-14
    // 干线误提交 `node_modules -> /Users/<operator>/...` 时，出片就在禁品扫描
    // 这一步挂死，报错里没有一个字提到是哪个文件。
    if (entry.isDirectory()) yield* walk(full);
    else if (entry.isFile()) yield full;
  }
}

// 软链单独走一遍：快照是给陌生人读的树，链接能把人指回发布者的家目录；而且
// 它们正是让上一条 readFileSync 崩掉的东西。数出来、报出来、再删掉。
function* walkLinks(dir) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isSymbolicLink()) yield full;
    else if (entry.isDirectory()) yield* walkLinks(full);
  }
}

function isTextFile(path) {
  if (BINARY_EXT.has(path.slice(path.lastIndexOf(".")))) return false;
  const buf = readFileSync(path);
  return !buf.subarray(0, 8000).includes(0);
}

function fail(msg) {
  console.error(`\n✗ ${msg}`);
  rmSync(OUT, { recursive: true, force: true });
  process.exit(1);
}

// ─── 1. Export the committed tree ─────────────────────────────────────────────

const commit = sh(`git rev-parse --short ${REF}`);
const dirty = sh("git status --porcelain");
if (dirty) {
  console.log(
    `note: working tree is dirty — only OVERLAY_FILES come from the worktree; everything else is ${REF} (${commit}).`,
  );
}

const tmp = mkdtempSync(join(tmpdir(), "paas-oss-"));
try {
  execFileSync("bash", [
    "-c",
    `git -C ${JSON.stringify(REPO_ROOT)} archive --format=tar ${REF} | tar -x -C ${JSON.stringify(tmp)}`,
  ]);
  console.log(`exported ${REF} (${commit})`);

  // ─── 2. Overlay public docs from the working tree ───────────────────────────

  for (const f of OVERLAY_FILES) {
    const src = join(REPO_ROOT, f);
    if (!existsSync(src)) fail(`overlay file missing in working tree: ${f}`);
    copyFileSync(src, join(tmp, f));
    console.log(`overlay  ${f}`);
  }

  // ─── 3. Exclusions ──────────────────────────────────────────────────────────

  let excluded = 0;
  for (const full of [...walk(tmp)]) {
    if (isExcluded(relative(tmp, full))) {
      rmSync(full);
      excluded++;
    }
  }
  // Prune directories left empty by the exclusions (git archive materializes
  // them; structural asserts require the dirs themselves to be gone).
  const pruneEmpty = (dir) => {
    let empty = true;
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const full = join(dir, entry.name);
      if (entry.isDirectory()) {
        if (!pruneEmpty(full)) empty = false;
      } else {
        empty = false;
      }
    }
    if (empty && dir !== tmp) rmdirSync(dir);
    return empty;
  };
  pruneEmpty(tmp);
  console.log(`excluded ${excluded} internal file(s)`);

  const links = [...walkLinks(tmp)].map((full) => relative(tmp, full));
  for (const rel of links) rmSync(join(tmp, rel), { force: true });
  console.log(
    links.length
      ? `symlinks ${links.length} removed（快照不携带软链）: ${links.join(", ")}`
      : `symlinks ✓ none`,
  );

  // ─── 4. Scrubs ──────────────────────────────────────────────────────────────

  let scrubbed = 0;
  for (const [file, find, replace, expect] of SCRUBS) {
    const full = join(tmp, file);
    if (!existsSync(full)) continue; // excluded upstream; asserts below guard structure
    const before = readFileSync(full, "utf8");
    const re = new RegExp(find, "g");
    const count = (before.match(re) || []).length;
    if (count !== expect) {
      fail(`scrub rot in ${file}: pattern matched ${count}×, expected ${expect}× — update the SCRUBS table: ${find}`);
    }
    writeFileSync(full, before.replace(re, replace));
    scrubbed++;
  }
  console.log(`scrubbed ${scrubbed}/${SCRUBS.length} file(s)`);

  // ─── 5. Move into place, then verify ────────────────────────────────────────

  mkdirSync(join(OUT, ".."), { recursive: true });
  rmSync(OUT, { recursive: true, force: true });
  cpSync(tmp, OUT, { recursive: true });
  rmSync(tmp, { recursive: true, force: true });
  // Build provenance, inside the image: the tag alone cannot say WHICH base a
  // published image was cut from (2026-11-08: an image claimed paas 53be7fbbe in
  // the manifest comment while its tree carried neither the v100 migration guard
  // nor the uninstall ledger deprecation). This file is the only in-image answer,
  // so a rollout can be verified against the claim instead of trusted.
  writeFileSync(
    join(OUT, "BUILD-INFO.json"),
    `${JSON.stringify(
      {
        baseRef: REF,
        baseCommit: REF_SHA,
        snapshotCommit: "filled in by the publish repo's own commit",
        builtAt: new Date().toISOString(),
      },
      null,
      2,
    )}\n`,
  );
  console.log(`placed   ${relative(REPO_ROOT, OUT)}/  (BUILD-INFO.json: ${REF} ${REF_SHA.slice(0, 9)})`);

  const structural = [
    [existsSync(join(OUT, "README.md")), "README.md present"],
    [existsSync(join(OUT, "README.zh-CN.md")), "README.zh-CN.md present"],
    [existsSync(join(OUT, "LICENSE")), "LICENSE present"],
    [!existsSync(join(OUT, "DEPLOY.md")), "DEPLOY.md absent"],
    [!existsSync(join(OUT, "openspec/changes")), "openspec/changes/ absent"],
    [!existsSync(join(OUT, "Jenkinsfile")), "Jenkinsfile absent"],
    [!existsSync(join(OUT, "k8s")), "k8s/ absent"],
    [
      readFileSync(join(OUT, "README.md"), "utf8").includes("/products/base") &&
        readFileSync(join(OUT, "README.md"), "utf8").includes("README.zh-CN.md"),
      "README.md: base-line banner + zh interlink",
    ],
    [
      readFileSync(join(OUT, "README.zh-CN.md"), "utf8").includes("/products/base") &&
        readFileSync(join(OUT, "README.zh-CN.md"), "utf8").includes("](README.md)"),
      "README.zh-CN.md: base-line banner + en interlink",
    ],
  ];
  for (const [ok, label] of structural) {
    if (!ok) fail(`structural check failed: ${label}`);
    console.log(`assert   ✓ ${label}`);
  }

  const hits = [];
  let textFiles = 0;
  for (const full of walk(OUT)) {
    if (!isTextFile(full)) continue;
    textFiles++;
    const rel = relative(OUT, full);
    const lines = readFileSync(full, "utf8").split("\n");
    lines.forEach((line, i) => {
      for (const [re, label] of FORBIDDEN) {
        if (!re.test(line)) continue;
        const allow = ALLOWED.find((a) => a.label === label && a.paths.some((p) => rel === p || rel.startsWith(p)));
        if (allow) continue;
        hits.push(`${rel}:${i + 1} [${label}] ${line.trim().slice(0, 100)}`);
      }
    });
  }
  if (hits.length) {
    console.error(`\n✗ forbidden patterns found (${hits.length}):`);
    for (const h of hits) console.error(`  ${h}`);
    fail("scrub or exclude the files above, then re-run");
  }
  console.log(`scan     ✓ no forbidden patterns across ${textFiles} text files`);

  if (!SKIP_GITLEAKS) {
    const cfg = ["--config", join(OUT, ".gitleaks.toml")];
    let res = spawnSync("gitleaks", ["dir", OUT, ...cfg, "--no-banner", "--redact"], { encoding: "utf8" });
    if (/unknown command/i.test(res.stderr || "")) {
      res = spawnSync(
        "gitleaks",
        ["detect", "--no-git", "--source", OUT, ...cfg, "--no-banner", "--redact"],
        { encoding: "utf8" },
      );
    }
    if (res.error) {
      fail(`gitleaks unavailable (${res.error.code}) — brew install gitleaks, or pass --skip-gitleaks`);
    }
    if (res.status !== 0) {
      console.error(res.stdout || res.stderr);
      fail("gitleaks reported findings in the snapshot");
    }
    console.log("gitleaks  ✓ clean");
  }

  // ─── 6. Optional: make it a push-ready git repo ─────────────────────────────

  if (DO_INIT) {
    execFileSync("git", ["init", "-q", "-b", "main"], { cwd: OUT });
    execFileSync("git", ["add", "-A"], { cwd: OUT });
    execFileSync(
      "git",
      [
        "-c",
        "user.name=Platform Release",
        "-c",
        "user.email=release@localhost",
        "commit",
        "-q",
        "-m",
        `Platform v1.3.0 — initial open-source release (snapshot of ${REF} ${commit})`,
      ],
      { cwd: OUT },
    );
    console.log("git      ✓ initialized, single release commit");
  }

  console.log(
    `\n✓ snapshot ready: ${OUT}\n` +
      // A snapshot pushed to the IMAGE MIRROR must first regain the workflow
      // this generator deliberately excludes — a force push otherwise deletes
      // the mirror's only publish path, silently (lost three times; openspec
      // seed-mirror-workflows). The open-source release destination needs no
      // such step, so the hint names both.
      `  next (open-source release): follow docs/opensource-release.md §发布.\n` +
      `  next (image mirror):        node scripts/seed-mirror-workflows.mjs ${OUT}\n` +
      `                              then: node scripts/publish-image-mirror.mjs   (装工作流之后跑它，别在快照目录里 git push)`,
  );
} catch (err) {
  rmSync(tmp, { recursive: true, force: true });
  rmSync(OUT, { recursive: true, force: true });
  console.error(`\n✗ ${err.message}`);
  process.exit(1);
}
