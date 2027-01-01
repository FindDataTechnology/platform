#!/usr/bin/env node
// Build the open-source snapshot of this private repository.
//
//   node scripts/make-public-snapshot.mjs [--ref HEAD] [--out dist-opensource/platform]
//        [--skip-gitleaks] [--init | --stack <publish-repo-url-or-path>]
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
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { isEntrypoint } from "./lib/entrypoint.mjs";

const REPO_ROOT = resolve(fileURLToPath(import.meta.url), "..", "..");

// ─── Tables ───────────────────────────────────────────────────────────────────

// Working-tree files copied over the archived tree (public docs that may not
// be committed yet). All three are REQUIRED.
const OVERLAY_FILES = ["README.md", "README.zh-CN.md", "LICENSE", ".gitleaks.toml"];

const EXCLUDE_PATHS = new Set([
  ".facet-acp-sessions.json", // ACP runtime session map: local state, never part of a release
  // internal docs
  "AGENTS.md", // workspace agent instructions: cluster node names, internal registries, build-pool accounts
  "DEPLOY.md", // live prod runbook: clusters, IPs, registries, jenkins
  "PRODUCT.md", // internal product-strategy doc
  "demands.md", // scratch demand notes
  "lawcraw-architecture.md", // legacy pre-rename product notes
  "docs/opensource-release.md", // this feature's private runbook
  "docs/registry-maintenance.md", // internal registry ops runbook (tailnet/jenkins/ips)
  "docs/registry-retirement-ledger.md", // internal registry retirement ledger: cluster node names (cheap-1/cheap-8), same class as registry-maintenance.md
  "docs/facet-image.md",
  "docs/fix-log.md", // 内部修复日志：集群节点名/内网 IP/运维操作细节；同 handoff 一类 // 内部出片链文档：cluster node names (cheap-8) + internal registries (hkccr/ccr)，同 registry-maintenance.md 一类
  "docs/tide/special-flow-pack-dashboard-toolkit-2026-12-24.md", // 2026-12-24 特殊处置记录：内部路径/出片仓库名与集群名，同 docs/fix-log.md
  "docs/tide/special-flow-agent-rbac-2026-12-24.md", // 2026-12-24 特殊处置记录（智能体 RBAC 发布）：内部路径/出片仓库名与集群名，同 docs/fix-log.md
  "openspec/specs/facet-image/spec.md", // 同上：出片链规则本身就是内部 registry 名（hkccr/tcr-relay/ccr）
  "scripts/probe-harness-adapter-live.mjs", // 内部运维探针：default tailnet IP (100.64.0.8)；同 handoff 文件一类
  "scripts/bootstrap-facet-node.ps1", // 内部 Windows 节点接入脚本：tailnet IP（100.64.0.5/100.64.0.2）与内部 PG work 账本 URL；不随公开快照出货
  "scripts/verify-on-windows.sh", // 内部 Windows 验收脚本：默认 ssh 目标 Admin@100.64.0.5（tailnet IP）；不随公开快照出货
  "scripts/model-egress-gateway-smoke.mjs", // 内部模型出口网关冒烟：注释里带 tailnet 私仓镜像地址（100.64.0.17:5000）
  "agent-runner/session-plane/k8s/model-egress-gateway.yaml", // 会话沙箱模型出口网关清单：image 指向 tailnet 私仓（100.64.0.17:5000），属内网部署物
  "docs/registry-retirement-evidence-2026-12-24.md", // registry-retirement-closeout 证据档案：节点名/tailnet IP/私有仓名，与 registry-retirement-ledger.md 同类
  "docs/supply-store-cutover-runbook.md", // spine cutover ops runbook: fd-infra-deploy paths, cluster node names, gitee remotes (add-supply-store-unification)
  "docs/explore-wanxing-cockpit-projection.md", // internal explore report: cites fd-infra-deploy manifests and internal registry wiring
  "docs/spider-heal-pack.md", // spider-heal pack ops manual (sub2api keys, mesh dsn)
  "facet/cli/NPM-SCOPE-FIX.md", // npm scope ops runbook: account/org internals
  "docs/facet-cutover-repair-handoff.md", // cross-session repair handoff: live host facts, paths, incident log
  "docs/facet-work-nodes.md", // facet work 多机节点表：tailnet IP、公网 IP、PG 连接串与隧道运维细节
  "docs/rbac-service-onboarding.md", // 内部 RBAC 接入进展：点名集群节点名（cheap-7）与生产发布状态
  "docs/spider-heal-fleet-egress-handoff.md", // spider-heal runner egress handoff: tailnet IPs, cluster names, PAT plumbing
  "docs/pack-source-lineage.md", // pack source-ownership matrix: private repo names (fd-craw-private), gitee wiring, packIds, ops accounts
  "docs/runbooks/edge-failover.md", // edge failover ops runbook: cluster node names (cheap-1/2), tailnet + public IPs; same class as registry-maintenance.md
  "docs/handoff-last-four-steps.md", // cross-session handoff: cites the private repo name (fd-craw-private) and branch/PR plumbing; same class as the three handoffs above
  "docs/ux/main-flow-design-2026-12-04.md", // internal main-flow UX design: cites fd-infra-deploy manifest paths and cluster node names (cheap-6); same class as the handoffs above
  // 谱系闸（unify-supply-spine-lineage D1，2026-11-21）：判据本身就是「部署清单里的
  // image tag ↔ 台账 ↔ 出片仓」三方的路径，注释里必须写出 fd-infra-deploy 的清单位置。
  // 它是**私有仓内部的运维闸**，公开快照里既没有 fd-infra-deploy 也没有那份清单，
  // 带过去只会是一段跑不起来的死代码——同 docs/registry-maintenance.md 一类。
  "docs/runbooks/shard-cutover.md", // internal shard ops runbook: cluster node names, tailnet IPs
  // 跨机交付实证明细：2026-12-31 起新增的章节里写有 tailnet IP（100.64.0.5 / 100.64.0.2:19418）、
  // 本机账号路径与内部工作账本细节；同 docs/facet-work-nodes.md 一类。旧公开基座里那份（无 IP）由
  // additive restore 原样保留，不随私有主干的新章节更新。
  "docs/verification/cross-machine-git-delivery.md",
  "scripts/check_registry_image_lineage.py",
  "docs/registry-lineage.json", // 同一台账：tag↔commit↔出片仓，本仓路径与集群事实
  "test/error-redaction.test.mjs", // tailnet IP in test fixture (ECONNREFUSED 100.64.0.3:30432)
  "abilities/live-stage/evidence-hear-live-meeting.json", // 直播在场证据：tailnet IP（100.64.0.10）+ 集群节点名（cheap-1/cheap-3）
  "abilities/live-stage/evidence-windows-probe.json", // 直播在场 Windows 探针证据：tailnet IP（100.64.0.10）
  // internal deploy plumbing
  "Makefile", // k8s/argocd deploy wrapper + prod live-service URL
  "Jenkinsfile",
  ".github/workflows/image.yml", // internal TCR/Harbor image pipeline
  // 供给开放 owner 验收的内部 workflow（312a8a0d）：通篇引用 cheap-8 节点名与
  // 内部车道开关，公开仓跑不了也读不得——同 Makefile/deploy 脚本一类，整体排除。
  ".github/workflows/live-supply-owner-acceptance.yml",
  // image-publish.yml 现在**随快照出货**（2026-11-19）。此前它被排除，出片由
  // scs001/platform-image-verify 承担；那个镜像仓要消除，快照仓就得自己会出片。
  //
  // 公开前核过：文件里没有内网地址、没有凭据字面值，唯一的节点名 cheap-3 在注释里
  // 说明中继跑在哪；registry 是 hkccr/ccr 这两个腾讯云对外域名。它与镜像仓实际
  // 在跑的那份**逐字节相同**（diff 为空），所以这一条不是"放开"，是"把已经在公开面
  // 上跑的那份放回快照"。
  // ops-external-probe (2026-12-26 952e796eef) 的真实探测目标与集群 probe 测试：
  // 点名 cheap-6/cheap-7 节点和内部域名 paas-admin.finddatatech.cloud，属内部运维配置；
  // 公开面没有这些节点，整体不随快照出货（同 docs/registry-maintenance.md 一类）。
  "lib/ops-probe-targets.json",
  "openspec/specs/ops-external-probe/spec.md",
  "scripts/test-tide-ops-probe.mjs",
  // edge-entry-redundancy / crawl render parity (2026-12-25): 内部探测脚本与规格
  // 含生产公网 IP、集群节点名和私有仓名 fd-infra-deploy；同 registry-maintenance 一类，
  // 不随公开快照出货。
  "deploy/local/scheduler.py",
  "openspec/specs/edge-entry-redundancy/spec.md",
  "scripts/probe-crawl-render-parity.mjs",
  "scripts/test-crawl-render-parity.mjs",
  "scripts/test-edge-entry-probe.mjs",
  // education-public-catalog live evidence (2026-12-29): 断言真实集群 Caddy upstream
  // （tailnet IP 列表）与线上回执，属内部运维实证，不随公开快照出货。
  "scripts/test-education-public-catalog-stories.mjs",
  // ops-controlplane-ha (2026-12-26 7cdc3ec863): 控制面 HA 运行手册/规格/测试
  // 含 tailnet IP、集群节点名和私有仓路径；同 registry-maintenance 一类。
  "docs/runbooks/control-plane-ha.md",
  "openspec/specs/ops-controlplane-ha/spec.md",
  "scripts/test-check-control-plane-ha.mjs",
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
  // 快照器本体的单测：夹具要 cpSync 快照器本身并 import isSnapshotExcluded/snapshotCutsOf，
  // 快照器不进公开面 → 这份测试在公开快照里既 import 不到也跑不了（2026-12-23 CI shard 5 实测
  // ERR_MODULE_NOT_FOUND + shard 4 孤儿 import 扫描红），与快照器同进退。
  "scripts/test-tide-merge-queue-preview-ci.mjs",
  // 2026-11-29: release.yml now SHIPS. Its lane-push step (tailnet RustFS +
  // registry relay + edge sync worker) was removed — the lane is published by an
  // operator machine after the release assets exist, and CI never holds edge
  // credentials. That also gave the public repo a working desktop build line:
  // the old pool-side channel is gone with the pools (2026-11-21), and this is
  // the only free runner left.
  // scripts/desktop-lane-sync.sh stays out: it is the edge worker itself.
  "scripts/desktop-lane-sync.sh",
  // public-mirror pusher (2026-11-16 出片拦截): the git author fallback carries a
  // personal name + personal email address. It is pure ops plumbing for the
  // private→public mirror flow, which a public reader can neither run nor need.
  "scripts/push-public-mirror.sh",
  // The publisher scripts are internal release plumbing, exactly like
  // push-public-mirror.sh above: they name the registries, the private repos
  // and the forbidden-path list they exist to police — that IS the leak.
  // The guard they implement keeps running in the private repo, where the
  // snapshot is produced.
  "scripts/publish-image-mirror.mjs",
  "scripts/publish-ci-mirror.mjs",
  "scripts/check-ci-mirror.mjs",
  "scripts/hooks/post-push-ci-mirror.sh",
  "scripts/test-ci-mirror-sync.mjs",
  // Node-local health feed: quotes a tailnet IP inside a quoted kubectl error.
  "scripts/progress-feed-run.sh",
  // desktop lane check (2026-11-07 scan hit, harden-desktop-lane-relay): same
  // internal topology — tailnet RustFS + hkccr docker-login line; same class.
  "scripts/desktop-lane-check.sh",
  // …and its test spawns that script by path: without the shell file the three
  // spawn cases fail with "check.log missing" on every public run.
  "scripts/test-desktop-lane-check.mjs",
  // desktop release checklist (2026-11-07 scan hit, same change): hkccr push
  // credential naming + tailnet RustFS curl checks — internal ops doc, same
  // class as the lane scripts above.
  "RELEASE_CHECKLIST.md",
  // supply-store skills backfill (2026-11-07 scan hit): internal ops script —
  // names the retired compose Mongo volume/node (cheap-1) as its truth source;
  // spine migration tooling, no product surface, same class as the lane
  // scripts above.
  "scripts/supply-store-skills-backfill.mjs",
  // internal ops test: fleet board URL (tailnet) + jenkins/harbor/argocd state
  "scripts/test-ops-console-board.mjs",
  // internal ops test: fleet-scheduler fixtures carry tailnet IPs and cluster
  // node names (add-fleet-scheduler); same class as the board test above.
  "scripts/test-fleet-scheduler.mjs",
  // internal ops test: placement-fallback fixtures carry tailnet IPs (dead/live
  // runner rows) — same class as the fleet-scheduler test above.
  "scripts/test-fleet-placement-fallback.mjs",
  // internal IM ops script (2026-11-21 a9ad1e548): creates the owner's own
  // bot binding and flips the bot transport — its header quotes a tailnet
  // FD_BOT_URL example. Internal plumbing with no product surface, same class
  // as the lane scripts above. Found by this scan on 2026-11-23 while cutting
  // the fitness-plane image; the file had shipped unexcluded since 11-21.
  "scripts/switch-bots-to-fd-bot.mjs",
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
  // memory-share-package acceptance test: spawns openspec/changes/memory-share-package/acceptance/
  // memory-share-package.mjs, pruned wholesale from the public drop -> MODULE_NOT_FOUND in unit
  // stage. Same class as the content-baseline tests above; exclude rather than rewrite others' tests.
  "lib/test/share-audit-acceptance.test.mjs",
  // NOTE: scripts/test-desktop-update.mjs and scripts/gen-desktop-latest-yml.mjs
  // now ship. They only ever needed updater-core.js, which is back in the drop
  // (its internal fallback became env-driven), and the public
  // desktop-update-e2e workflow calls the generator by path — leaving it out
  // made that job fail at step one in a tree that otherwise builds.
  // 2026-11-29: release-sync.mjs and check-release-gate.mjs SHIP. They were
  // excluded when they still named internal topology; both are now clean (the
  // internal fallback is env-driven, the download host is public), and
  // .github/workflows/release.yml calls the gate as its first step — leaving it
  // out is exactly why the public release job could not start.
  // Their tests travel with them only where they still import an excluded
  // module, which none of these do.
  "scripts/test-release-sync.mjs",
  "scripts/test-release-sync-cache.mjs",
  "scripts/test-check-release-gate.mjs",
  // WeCom customer-service (客服) lane tests: they hard-code our egress IP and
  // assert on it ("运维要拿这个 IP 去加白名单"). The IP is the whole point of
  // the test, so it cannot be rewritten away — the file has to stay internal.
  "scripts/test-kf-api.mjs",
  "scripts/test-kf-doctor.mjs",
  // The image-mirror publisher's own doc comment quotes internal runbook
  // paths to explain the 2026-11-14 leak. Excluding the guard that caught a
  // leak is the established posture here (see test-product-intro-seed above).
  "scripts/seed-mirror-workflows.mjs",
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
  // 隐私门（本脚本 + 测试，2026-12-07 切 v17 被 scrubber 拦下）：门的 PRIVATE_PATTERNS
  // 就是私有仓名 / gitee 组织 URL / 节点名 / mesh IP / paas 前缀——**列出来即自指泄露**，
  // 这份名单本身就是内部情报。它在私有源（main 仓）跑，patrol 私有 domains 数据在出片前
  // 是否干净；公开仓的 domains.json 清洁已由本 scrubber 保证，不需要在公开面再列一遍黑名单。
  "scripts/check-domains-no-private-paths.mjs",
  "scripts/test-domains-privacy-gate.mjs",
  // 导入计划分类器测试：引用被整目录排除的私有工具链 pg/import/lib/model.js。
  // 留在公开快照会在 unit 阶段 ERR_MODULE_NOT_FOUND，并触发孤儿 import 扫描；
  // 随私有工具链一起排除（参见上面 test-domains-privacy-gate 的成对排除先例）。
  "scripts/test-platform-import-model.mjs",
  // Live probes a shipped test only asserts to be ABSENT (OPTIONAL_PROBES in
  // test-agent-runner-identity): tailnet IPs, deliberately not public. An
  // explicit EXCLUDE_PATHS entry is checked first, so the derived
  // "referenced ⇒ ship" rule below cannot pull them back in.
  "scripts/probe-harness-materializer-live.mjs", // tailnet IP in default URL
  "scripts/probe-deployment-secrets.mjs", // live deployment probe
]);
// internal health MCP: README is operator-facing (tailnet mesh IPs, SSRF
// allowlists, DSN handling) — not curated for the public drop (2026-10-06).
// internal fork-patch runbook dir: private repo names, registry lines,
// deploy flow (sub2api 词元谱系, 2026-10-14).
// `evidence/` 是走查截图的本地留档目录（产品 UI 真机图，含设备/账号痕迹）。
// 它本该永不进仓（已写进 .git/info/exclude），但本仓是多会话共用工作树——
// 别人一次 `git add -A` 就足以把它们提交，而下一次快照会把它们推到公开仓。
// 所以在这里再堵一道：进仓也不出仓。
const EXCLUDE_PREFIXES_EXTRA = [".githooks/", "servers/fd-health-mcp/", "docs/sub2api-fork-patches/", "evidence/", ".facet-home/",
  // PG 迁移导入/对账工具链（pg/import/）：内含集群节点名与内网 tailnet IP，属私有运维工具；
  // 运行时镜像不引用它（server/lib/facet/packages 均无 import），整目录不入公开快照。
  "pg/import/",
  // 本机 PG 切流/隧道运维：launchd 常驻隧道 plist 含内网 tailnet IP 与 ClusterIP，
  // cutover 脚本含节点名与本机 worktree 路径；均为私有本地运维，运行时镜像不引用。
  "scripts/launchd/",
  "scripts/tide-pg-cutover.sh",
  // 直播舞台（live-stage）的 Windows 部署/中继运维脚本（deploy/relay/restart/probe .ps1/.bat）：
  // 含边缘公网 IP、主机名与 ssh/计划任务路径，属内部机房运维工具，运行时（server/pages/
  // ability/content/scripts）不引用；2026-12-31 禁品扫描拦下（relay-autostart.ps1 等）。
  // 只排 ops/ 这一层，直播舞台其余五层照常进公开快照。
  "live-stage/ops/"];

const EXCLUDE_PREFIXES = [
  // 广场站点生成产物与部署跑本（2026-11-03 禁品扫描拦下：雷池 IP、真实市场邮箱）：
  // 真源私有仓，站点经 rsync 上机、不靠公开快照分发；其测试随 EXCLUDE_PATHS 排除。
  // site-plaza/ 2026-11-21 起**只排两个文件**，不再整目录排除：
  // 逐文件扫过——index.html / style.css / script.js / locales/五语 全部零命中，
  // 禁品只在 `generated/snapshot.json`（真实市场邮箱）与 `deploy/README.md`
  // （雷池主机与部署路径）。整目录排除会让「门厅进 facet 进程」这条唯一正道
  // 走不通（C2 的前提），而它要挡的东西只有这两个文件。
  "site-plaza/generated/snapshot.json",
  "site-plaza/deploy/",
  "tmp/", // 临时验证产物/复现脚本（tide-verify-repro 等交付带进 git）：内含私有仓名与内网路径，非运行时代码，不进公开快照
  "fd-infra-deploy/", // 嵌套部署仓副本（lane 误交付反复带进主树，见 27c8902a75 / 3ca8472e0f）：私有运维文件与本仓无关，不进公开快照
  "k8s/",
  "argocd/",
  "openspec/changes/", // change archives carry live-ops notes (IPs, builds)
  "docs/tide/sprints/", // internal fast-sprint change summaries (cluster node names, ops notes) — same class as openspec/changes/
  "openspec/specs/ops-console/", // internal operator console capability
  "openspec/specs/error-surface/", // tailnet IP in scenario example
  "openspec/specs/live-service-testing/", // probing our live deployment
  "openspec/specs/registry-market-deployment/", // internal market deployment
  "openspec/specs/memory-distiller/", // internal examples carry live cluster node names
  "openspec/specs/edge-caddy-boot/", // edge Caddy spec carries live tailnet IP (100.64.0.11) in boot scenario
  "services/ops-console/", // internal operator dashboard
  "docs/vertical-packs/", // sample pack registration data (Logto org ids)
  ".claude/",
  ".githooks/", // repo-local hooks reference private deploy paths (public repo dropped them)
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
  "scripts/probe-*.mjs", // live probes against company deployments
  // Rollout / go-live write-ups: they record production image digests, cluster
  // node names and per-deployment hostPaths — the same class as HANDOFF-*.md
  // above, and the same reason they cannot be curated for a public drop.
  "docs/roll-*.md",
  "docs/wecom-*-golive-*.md",
  "docs/incident-*.md", // incident write-ups quote internal paths and the leak guard itself
  "docs/personal-staff-*.md", // staff-fleet explore + runbook: node names, egress IPs, tailnet
  "docs/archive-sidecar-activate.md", // rollout log: names the internal registries and relay state
  "docs/served-agent-connector-access.md",
  // `scripts/diagnose-platform-state.mjs` used to sit here for citing the
  // internal runbook chapter. It carries no internal fact (no mesh IP, node
  // name or credential — grepped 2026-11-23), and quoting a heading that is
  // itself not in the snapshot leaks nothing. Keeping it out while its test
  // ships is what made CI red for weeks: the suite died at import ("Cannot
  // find module … diagnose-platform-state.mjs") and read as a bug in the
  // diagnostic. The file ships; the scrubber still scans it.
  "scripts/plaza-refresh-host.sh", // runs a fd-infra-deploy tool by path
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
  // Sharded-runner fixtures (add-runner-fleet-sharding, 2026-10-11) use the
  // real node name as a sample runner id — scrub to a neutral id; the test
  // semantics are name-agnostic.
  ["scripts/test-agent-runner.mjs", "cheap-1", "runner-a", 6],
  // Blueprint 走查夹具 (blueprint-studio) 同样把真实节点名当样例 runner——
  // 语义与名字无关，抹成中性 id（与上一条同批，2026-10-28）。
  ["scripts/test-blueprints.mjs", "cheap-1", "runner-a", 2],
  ["scripts/test-blueprint-trial.mjs", "cheap-1", "runner-a", 2],
  ["scripts/test-blueprint-judge.mjs", "cheap-1", "runner-a", 3],
  // Same change: the legacy single-runner seed's default id is a node name in
  // our fleet; a self-hosted install should see a neutral default.
  // facet-market-boundary 1.1 把实现搬进 packages/facet-market/（shim 化后
  // gateway/packs.js 只剩 re-export 无此串）；scrub 目标随实现搬家。
  ["packages/facet-market/src/packs.js", 'AGENT_SERVING_DEFAULT_RUNNER_ID \\|\\| "cheap-1"', 'AGENT_SERVING_DEFAULT_RUNNER_ID || "default-runner"', 1],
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
    // facet-market-boundary 1.1：实现已搬进包里（旧路径只剩 shim）。
    "packages/facet-market/src/packs.js",
    "https://token\\.finddatatech\\.cloud",
    "https://your-billing-panel.example",
    // 3× since the vendor revenue-share lines (fcc4f020) added a third
    // SUB2API_PANEL_URL fallback beside the two settlement readers.
    3,
  ],
  [
    "gateway/wanxing/index.js",
    "https://token\\.finddatatech\\.cloud",
    "https://your-billing-panel.example",
    1,
  ],
  // The `live` project's target moved from an internal NodePort to the public
  // entry (2026-11-14), so the old rewrites here had nothing left to match —
  // the scrub-rot guard is what caught it. The generic IP rule below
  // (`23.144.68.<n>`) stays as the backstop if the old address ever reappears.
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
  // Satellite-dispatch (2026-12-16): the engine-repo discovery names the
  // internal deploy repo in a comment and a default manifest path. The public
  // build resolves it from TIDE_MAINTENANCE_ROOTS or the same neutral default;
  // the private name is not part of the mechanism.
  // 直播在场（2027-01-01）：hall.mjs 的开发兜底地址与断言它的测试都写死 tailnet IP；
  // 公开快照两处同步换成回环地址，断言仍成立（src.includes 两边一致）。
  ["abilities/live-stage/hall.mjs", "http://100\\.64\\.0\\.10:8790", "http://127.0.0.1:8790", 1],
  ["abilities/live-stage/tests/test-public-hall.mjs", "http://100\\.64\\.0\\.10:8790", "http://127.0.0.1:8790", 1],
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
    label: "internal image registry",
    paths: [".github/workflows/image-publish.yml", ".github/workflows/app-build.yml", ".github/workflows/facet-image.yml"],
    why: "hkccr.ccs.tencentyun.com / ccr.ccs.tencentyun.com are Tencent Cloud's public registry endpoints, not our internal addresses. image-publish.yml ships since 2026-11-19 so the public repo can publish its own images; app-build.yml's dl-publish job (slim-and-automate-android-release) ships the per-ABI mobile bundle image to the same registry as the mobile release destination. facet-image.yml (tide-facet-paas-separation 1.3) publishes the independent `facet` image through the same channel. The registry name is the destination of that publish and cannot be scrubbed without breaking it.",
  },
  {
    label: "internal CI",
    paths: ["scripts/probe-public-faces.mjs"],
    why: "the probe's expectation table names the retired Jenkins vhost ONLY to assert it answers 410 Gone — a decommissioned hostname in a deny-list, not a live endpoint or credential. Scrubbing it would make the probe assert the wrong thing.",
  },
  {
    label: "internal CI",
    paths: [".github/workflows/image-publish.yml"],
    why: "the two Jenkins mentions describe it as the historical fallback channel ('Jenkins→Harbor remains the fallback') — no Jenkins host, URL or credential appears. Same reason as the registry entry: this file is the publish workflow now, and those sentences are its comments.",
  },
  {
    label: "private repo name",
    paths: ["scripts/test-product-intro-seed.mjs"],
    why: "the file's own FORBIDDEN table spells out the very words it scans for (fd-craw-private / registry_token / corpSecret / session-secret), so the regex literals match themselves. The scanned *text* is clean; exempting the table keeps the gate honest instead of teaching people to bypass it.",
  },
  {
    label: "private repo name",
    paths: ["scripts/tide-drive.mjs"],
    why: "satellite-repo-dispatch: the pump resolves the workspace maintenance-roots manifest by literal path at runtime (TIDE_MAINTENANCE_ROOTS fallback). CRITICAL: lib/satellite-roots.js already SCRUBS its mention to 'the maintenance-roots manifest'; that one keeps its anti-rot count of 1. This allowance covers only tide-drive.mjs's runtime join, which cannot be scrubbed or the pump loses its default path.",
  },
  {
    label: "private repo name",
    paths: ["scripts/continuous-work-catalog.mjs"],
    why: "promise-continuous-work-fleets: the continuous-work catalog resolves the deploy repo's chain-probes.json by literal sibling path at runtime (same class as tide-drive.mjs's maintenance-roots join). Scrubbing the join breaks the probe's default; the name is mechanism, not leakage.",
  },
  {
    label: "private repo name",
    paths: ["scripts/test-mobile-cloud-dev-stories.mjs", "scripts/test-ops-stories.mjs", "scripts/probe-ops-cluster.mjs"],
    why: "mobile-cloud-dev and ops story probes resolve the deploy repo's chain-probes.json/Caddyfile by literal sibling paths; probe-ops-cluster is spawned by test-ops-stories.mjs and reads the same sibling edge/Caddyfile, so it must ship. Parameterized out-of-shard probes (CI shards lane-skip them); scrubbing breaks the probe.",
  },
  {
    label: "private repo name",
    paths: ["scripts/test-ai-chat-facility-stories.mjs", "scripts/test-deploy-substrate-stories.mjs"],
    why: "deploy-substrate and ai-chat story probes resolve the deploy repo at the workspace sibling path by literal (parameterized out-of-shard probes; CI shards lane-skip). Scrubbing the join breaks the probe, and the surrounding text already names it as an out-of-repo sibling.",
  },
  {
    label: "private repo name",
    paths: ["scripts/probe-public-faces.mjs"],
    why: "public-faces probe resolves the edge Caddyfile from the deploy repo by literal sibling path (FD_CADDYFILE override); parameterized probe, not a shard test. Scrubbing breaks the probe's default. Its jenkins.* entry is a lone-domain RETIRED (410) expectation string, not a live endpoint.",
  },
  {
    label: "private repo name",
    paths: ["scripts/tide-launch.sh"],
    why: "tide-launch.sh is the machine-local launchd daemon; its publicfaces maintenance entry passes FD_CADDYFILE to the sibling deploy repo's edge Caddyfile by literal path at runtime (the same Caddyfile as scripts/probe-public-faces.mjs; the probe's relative default no longer resolves once CODE_ROOT is a release dir). Same class as the probe entry above: the literal is deployment fact, not leakage — the public snapshot has neither the deploy repo nor that Caddyfile.",
  },
  {
    label: "private repo name",
    paths: ["lib/batch-affinity.mjs"],
    why: "batch-affinity's PROJECT-axis classifier matches deploy-repo path prefixes (fd-infra-deploy/, .github/workflows/, Dockerfile) to keep deploy changes out of domain batches — the literal is the match pattern; scrubbing would silently re-bucket deploy work into domain lanes.",
  },
  {
    label: "private repo name",
    paths: ["scripts/test-mobile-cloud-dev-stories.mjs"],
    why: "mobile-cloud-dev A3 scenario resolves the deploy repo's chain-probes.json by literal sibling path at runtime (workspace probe run with --story/--scenario; CI shards lane-skip it). Same class as tide-drive.mjs's maintenance-roots join: scrubbing breaks the probe, and this file is a parameterized out-of-shard probe, so the name is mechanism, not leakage.",
  },
  {
    label: "tailnet IP",
    paths: ["server/web-fetch.test.js"],
    why: "SSRF guard test fixture enumerates reserved IP literals (loopback, link-local, and the 100.64.0.1 mesh address) to assert the fetch layer refuses them. These are deny-list test inputs, not a host this code reaches; the module under test ships publicly.",
  },
  {
    label: "private repo name",
    paths: [
      "openspec/specs/deploy-substrate/spec.md",
      "scripts/lib/pull-plan.test.mjs",
      "server/tide-gate-ci-not-applicable.test.js",
      "server/tide-gate-probes.js",
      "openspec/specs/morning-brief-fleet/spec.md",
    ],
    why: "2026-12-18: 部署仓的兄弟目录法是这几处的机制本身——spec 说「清单真源是部署仓」，pull-plan 测试用部署仓路径做夹具，tide-gate 的 CI 判定要按该仓的 remote 形状分叉（它的 workflows 是镜像到 gitee 的，没有可跑的 CI）。抹掉名字这些判据会静默失效；公开快照里既没有那个仓也没有那份清单，名字本身不泄漏凭据或地址。同 lib/batch-affinity.mjs 与 scripts/tide-drive.mjs 那两条的先例。2026-12-22: morning-brief-fleet 的 Requirement 点名 chain-probes.json 作为登记真源（chain-probes-gate 每日机检的就是它），抹掉名字这条 requirement 就不可执行。",
  },
  ];

// Any match in any snapshot text file fails the build. Patterns are
// deliberately specific: public surfaces (www./craw./demo./mcp.
// finddatatech.cloud, WeChat app ids) are allowed on purpose.
// A tailnet IP is forbidden as a HOST address, but the mesh BLOCK is a security
// boundary that must ship: `100.64.0.0/10` (RFC 6598) is the deny range an SSRF
// guard needs, and it is a constant, not a machine that moves. These two shapes
// are a CIDR definition, not a host — allow them and keep flagging every bare
// `100.64.x.y`. Without this, anyone adding the SSRF deny list (b4daadacd) freezes
// every snapshot for everyone.
const MESH_BLOCK_LINE = [
  /100\.64\.\d+\.\d+\s*\/\s*(?:8|9|1[0-9]|2[0-9]|3[0-2])\b/,            // "100.64.0.0/10"
  /["']100\.64\.\d+\.\d+["']\s*,\s*(?:8|9|1[0-9]|2[0-9]|3[0-2])\b/,   // ["100.64.0.0", 10, ...]
];
const isMeshBlockLine = (line) => MESH_BLOCK_LINE.some((re) => re.test(line));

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
  // A probe the SHIPPED TEST GRAPH references MUST ship — the pair is one
  // deliverable, and excluding the subject made unit shards die FIVE times
  // (probe-substrate-kernel, probe-tide-gate, probe-idle-with-backlog,
  // probe-role-dispatch-compliance, probe-local-zero-dependency — the last
  // spawned by facet/mcp-catalog-local.test.mjs, not by a test-probe-*.mjs
  // name, 2026-12-11). Derivation, not convention: if ANY shipped test file
  // names this probe's basename, the probe is part of the delivered test
  // graph. Scans the work tree once and caches — the walk is already warm.
  const probeMatch = /^scripts\/(probe-[^/]+\.mjs)$/.exec(relPath);
  if (probeMatch && shippedTestsReference(probeMatch[1])) return false;
  if (EXCLUDE_PREFIXES.some((p) => relPath === p.slice(0, -1) || relPath.startsWith(p))) return true;
  if (EXCLUDE_PREFIXES_EXTRA.some((p) => relPath.startsWith(p))) return true;
  if (GLOB_RES.some((re) => re.test(relPath))) return true;
  return false;
}

// Lazily-built index: every test-ish file under the roots, concatenated once.
// A 2000-file cap used to bound this join; with 2741 test files, its silent
// truncation dropped the newly-added test/tide-admit.test.mjs reference to
// probe-merge-admission-compliance — the probe was excluded while its test
// shipped (snapshot d9815c03 shard 6 red). A cap that silently narrows a
// derived judgment is the same defect class as a stale coordinate.
let _testGraphText = null;
function shippedTestsReference(probeBasename) {
  if (_testGraphText === null) {
    const parts = [];
    for (const root of ["scripts", "facet", "lib", "test", "server"]) {
      const dir = join(REPO_ROOT, root);
      if (!existsSync(dir)) continue;
      for (const file of walk(dir)) {
        // BOTH naming conventions coexist: `*.test.mjs` suffix and `test-*.mjs`
        // prefix (scripts/test-probe-*.mjs). Missing the prefix form left
        // probe-idle-with-backlog shipped-empty again on the first render
        // after this rule landed (2026-12-11).
        if (!/(?:\.(?:test|spec)\.(?:mjs|js|cjs)|[/\\]test[-.][^/\\]*\.(?:mjs|js|cjs))$/.test(file)) continue;
        try { parts.push(readFileSync(file, "utf8")); } catch { /* unreadable: skip */ }
      }
    }
    _testGraphText = parts.join("\n");
  }
  // MENTIONING a probe is normally a dependency: the shipped tests name it as
  // a path constant and then spawn it. The few probes a shipped test only
  // asserts to be ABSENT (the tailnet-IP live probes, see
  // test-agent-runner-identity's OPTIONAL_PROBES) are listed in EXCLUDE_PATHS
  // explicitly — an explicit entry is checked FIRST and wins, so the derived
  // include never overrides a deliberate exclusion.
  return _testGraphText.includes(probeBasename);
}

function* walk(dir) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) yield* walk(full);
    else yield full;
  }
}

function isTextFile(path) {
  if (BINARY_EXT.has(path.slice(path.lastIndexOf(".")))) return false;
  // A symlink to a directory (e.g. tmp/tide-verify-repro/red-control/lib,
  // committed 2026-12-23) passes walk() because Dirent.isDirectory() is false
  // for symlinks; readFileSync then throws EISDIR and the whole snapshot is
  // refused, silently stalling the CI mirror. Only regular files are text.
  try {
    if (!statSync(path).isFile()) return false;
    const buf = readFileSync(path);
    return !buf.subarray(0, 8000).includes(0);
  } catch {
    return false;
  }
}

let CURRENT_OUT = null;
function fail(msg) {
  console.error(`\n✗ ${msg}`);
  if (CURRENT_OUT) rmSync(CURRENT_OUT, { recursive: true, force: true });
  process.exit(1);
}

// ─── Library seam (tide-merge-queue previews) ────────────────────────────────
//
// The queue must not grow a second exclude/scrub table: a preview that ships a
// different tree than the release cutter is worse than no preview. These are the
// SAME tables and helpers the CLI above uses; they are exported so the queue can
// cut the candidate tree by calling this script, not by duplicating its rules.
export const SNAPSHOT_TABLES = Object.freeze({
  OVERLAY_FILES,
  EXCLUDE_PATHS,
  EXCLUDE_PREFIXES,
  EXCLUDE_PREFIXES_EXTRA,
  EXCLUDE_GLOBS,
  SCRUBS,
});

export function snapshotCutsOf() {
  return {
    overlayFiles: [...OVERLAY_FILES],
    excludePaths: [...EXCLUDE_PATHS],
    excludePrefixes: [...EXCLUDE_PREFIXES],
    excludePrefixesExtra: [...EXCLUDE_PREFIXES_EXTRA],
    excludeGlobs: [...EXCLUDE_GLOBS],
    scrubs: SCRUBS.map(([file, find, replace, expect]) => ({ file, find, replace, expect })),
  };
}

export function isSnapshotExcluded(relPath) {
  return isExcluded(String(relPath ?? ""));
}

// ─── CLI ─────────────────────────────────────────────────────────────────────
//
// The exports above are inert; the cutter only runs when this file is the
// entrypoint. (Importing it from a test used to trip the branch-HEAD guard and
// look like a failed real cut.)
function main() {
  const args = process.argv.slice(2);
  function argValue(name, fallback) {
    const i = args.indexOf(name);
    return i !== -1 && args[i + 1] ? args[i + 1] : fallback;
  }
  const REF = argValue("--ref", "HEAD");
  const OUT = resolve(REPO_ROOT, argValue("--out", "dist-opensource/platform"));
  CURRENT_OUT = OUT;
  const SKIP_GITLEAKS = args.includes("--skip-gitleaks");
  // Validate before any git call: an invalid ref must be a named rc=2 refusal,
  // not a git stack trace (the CLI's old contract).
  if (!/^[A-Za-z0-9._/-]+$/.test(REF)) {
    console.error(`invalid --ref: ${REF}`);
    process.exit(2);
  }
  const REF_SHA = execFileSync("git", ["rev-parse", `${REF}^{commit}`], { cwd: REPO_ROOT, encoding: "utf8" }).trim();
  const scriptBranch = execFileSync("git", ["rev-parse", "--abbrev-ref", "HEAD"], { cwd: REPO_ROOT, encoding: "utf8" }).trim();
  const excludeBlock = readFileSync(fileURLToPath(import.meta.url), "utf8").match(/const EXCLUDE_PATHS = new Set\(\[([\s\S]*?)\]\);/);
  const excludeCount = excludeBlock ? excludeBlock[1].split("\n").filter((l) => l.trim().startsWith('"')).length : -1;
  console.error(`[snapshot] script from branch '${scriptBranch}' (--ref ${REF}); this script declares ${excludeCount} EXCLUDE_PATHS entries`);
  const DO_INIT = args.includes("--init");
  const DO_STACK = argValue("--stack", null);
  if (DO_STACK && DO_INIT) {
    console.error("--stack and --init are mutually exclusive (--stack already creates the repo).");
    process.exit(2);
  }
  // ─── HEAD-from-a-branch gate (2026-11-20, twice in 20 minutes) ──────────────
  //
  // `--ref HEAD` cuts whatever the operator happens to have checked out. Twice
  // that was a feature branch, and both snapshots carried files main does not
  // have into the PUBLIC repo (e2e/chat-cold-open.spec.js + three test files from
  // `ci-chat-fixes`, published under `snapshot: paas HEAD <sha>`). One of those
  // publishes also replaced a release that had already shipped a fix.
  //
  // The publish contract is "the public tree is main's tree". A branch ref must
  // therefore be named explicitly (`--ref <branch>`), which is a deliberate act;
  // inheriting it from the checkout is not. Escape hatch for a real one-off: set
  // SNAPSHOT_ALLOW_BRANCH_HEAD=1 and accept the consequence.
  if (REF === "HEAD" && !process.env.SNAPSHOT_ALLOW_BRANCH_HEAD) {
    const branch = execFileSync("git", ["rev-parse", "--abbrev-ref", "HEAD"], {
      cwd: REPO_ROOT,
      encoding: "utf8",
    }).trim();
    if (branch !== "main" && branch !== "master" && branch !== "HEAD") {
      console.error(
        `refusing to cut a public snapshot from branch '${branch}' via --ref HEAD.\n` +
          "The public tree must be main's tree; a branch tree carries work that is not merged\n" +
          "and would land in the public repo (this happened twice on 2026-11-20).\n" +
          "  fix: --ref origin/main   (or gitee/main)\n" +
          "  or : SNAPSHOT_ALLOW_BRANCH_HEAD=1 <same command>, if the branch IS the intent.",
      );
      process.exit(2);
    }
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

  // ─── Deployed-baseline lineage ────────────────────────────────────────────────
  // The image tag names a commit in the SNAPSHOT repo, and this checkout is the
  // paas repo — `git show sha-xxxxxxx:BUILD-INFO.json` therefore fails for every
  // tag that was ever published, so asking by tag alone used to print "判不出" on
  // every cut and the guard was decorative. The one 口径 that cannot go stale is
  // the running pod's own /app/BUILD-INFO.json: the gate reads it with
  // --deployed-from-pod, so default to that instead of giving up.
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
    // --deployed <sha> was promised by the error text but never parsed (12-13:
    // platform pod Pending on a dead node → pod read impossible; the escape
    // hatch for "I know the base sha" must work without a snapshot-repo object).
    const explicitBase = argValue("--deployed", null);
    const tag = argValue("--deployed-tag", null);
    const base = explicitBase ?? (tag ? baseCommitOfTag(tag) : null);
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
          "  显式给出基线：--deployed-tag sha-xxxxxxx（手上要有快照仓对象）或用 --deployed-tag <snapshot-repo-sha>。\n" +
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
    // verbatimSymlinks: keep symlinks exactly as git archive wrote them (relative
    // targets, e.g. web/src/components/X.tsx -> ../../../packages/core/src/...).
    // Node's default (false) rewrites a symlink to an ABSOLUTE path inside `tmp`,
    // which is deleted on the next line — leaving a dangling symlink in the
    // snapshot (surface migration 5b14a19e70 made web/src largely symlinks;
    // without this every snapshot's web build and facet mirror die on ENOENT).
    cpSync(tmp, OUT, { recursive: true, verbatimSymlinks: true });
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

    // Every probe whose test shipped must have shipped itself (the pairing the
    // derivation above enforces on the way IN — re-asserted on the way OUT,
    // because the class recurred seven times through different bypasses:
    // one-off exceptions, glob precedence, prefix-list shadowing). Checked on
    // the render, not the repo: that is exactly what CI will see.
    {
      const shipped = new Set(readdirSync(join(OUT, "scripts")).filter((f) => f.endsWith(".mjs")));
      const orphans = [...shipped].filter((f) => {
        const m = /^test-(probe-.+\.mjs)$/.exec(f);
        return m && !shipped.has(m[1]);
      });
      if (orphans.length) fail(`test shipped without its probe subject: ${orphans.join(", ")}`);
      console.log(`assert   ✓ probe/test pairing: ${[...shipped].filter((f) => f.startsWith("probe-")).length} probe(s), 0 orphan test(s)`);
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
          // A CIDR block definition is not a leaked host address (see MESH_BLOCK_LINE).
          if (label === "tailnet IP" && isMeshBlockLine(line)) continue;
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
    //
    // Two shapes, and picking the wrong one is what forces a `git push --force`:
    //
    //   --init            a NEW root commit (no parent). Right for a first
    //                     open-sourcing or a deliberate history rewrite; wrong
    //                     for a routine re-publish, because the published repo
    //                     already has history and Git sees two unrelated roots.
    //   --stack <base>    one commit ON TOP of an existing ref (default branch of
    //                     the publish repo). A routine re-publish wants THIS: the
    //                     push is a fast-forward, history stays traceable, and
    //                     no force is ever needed.
    //
    // Both refuse to run when the working tree has deletions relative to the
    // base — a snapshot that silently drops files is how a release loses code.

    if (DO_STACK) {
      execFileSync("git", ["init", "-q", "-b", "main"], { cwd: OUT });
      execFileSync("git", ["fetch", "--depth", "1", DO_STACK, "main"], { cwd: OUT, stdio: "inherit" });
      execFileSync("git", ["reset", "--soft", "FETCH_HEAD"], { cwd: OUT });
      execFileSync("git", ["add", "-A", "-f"], { cwd: OUT }); // -f: an entry gitignored in OUT but tracked on the base must survive (gitignored ≠ deleted)


      const dels = execFileSync("git", ["diff", "--cached", "--diff-filter=D", "--name-only"], {
        cwd: OUT,
        encoding: "utf8",
      })
        .split("\n")
        .filter(Boolean);
      if (dels.length > 0) {
        // A routine re-publish is ADDITIVE: the public repo also carries files the
        // internal tree does not (public-only gui screenshots kept by convention,
        // release docs written on the public side). Dropping them silently is how
        // a release loses code, so restore every base-only path from the fetched
        // base instead of refusing — "additive" then holds by construction, and a
        // genuine internal deletion still shows up as a diff hunk, never as a drop.
        //
        // 例外：以下路径是有意从公开面撤下的内部运维工具（内网 tailnet IP、
        // ClusterIP、集群节点名），即便旧基座里留有副本也不得恢复，否则会把
        // 泄漏重新带回公开仓。其余基座独有文件按惯例保留。
        const DROP_FROM_BASE = new Set([
          "scripts/launchd/cloud.finddata.fd-shared-pg-pf.plist",
          "scripts/tide-pg-cutover.sh",
          // 导入分类器测试：随私有 pg/import 工具链一并排除（EXCLUDE_PATHS 已列）；
          // 旧基座残留副本不得经 additive restore 带回，否则 unit 阶段孤儿 import 复现。
          "scripts/test-platform-import-model.mjs",
          // 快照器本体的单测：随 make-public-snapshot.mjs 一并排除（EXCLUDE_PATHS 已列）。
          // 2026-12-23 实测：只进 EXCLUDE_PATHS 不够——旧快照 3608e3de 里已有一份，
          // additive restore 把它原样带回来，shard6 ERR_MODULE_NOT_FOUND + shard4 孤儿 import 照红。
          "scripts/test-tide-merge-queue-preview-ci.mjs",
          // retire-mattermost-native-delivery 已在私有主干删除这两个文件；旧公开
          // 基座里仍有副本，additive restore 会把它们带回来，A3「模块已删除」立刻红。
          "lib/mattermost-notify.js",
          "lib/mattermost-notify.test.js",
          // chore(chatwoot): retire BYOK desk integration and env surface — 私有主干
          // 已整体删除这组 Chatwoot/CRM desk 文件；旧公开基座仍留副本，additive
          // restore 带回后会让 facet/web 的 locale 门禁（ChatwootConnectPanel 缺
          // extensions.chatwoot.* 文案）直接失败，故明确丢弃。
          "chatwoot-credentials.js",
          "lib/crm-desk-pack.js",
          "lib/desk-bridge.js",
          "lib/desk-bridge.test.js",
          "packs/crm-desk-suite/manifest.json",
          "packs/crm-desk-suite/skills/crm-desk-reception-merchant/SKILL.md",
          "scripts/fixtures/stub-crm-mcp.mjs",
          "scripts/test-credential-vault-parity.mjs",
          "scripts/test-crm-desk-bridge.mjs",
          "scripts/test-crm-desk-pack-embed.mjs",
          "scripts/test-desk-embed.mjs",
          "server/routes/chatwoot-credentials.js",
          "server/routes/desk-embed.js",
          "skills/crm-desk-reception/SKILL.md",
          "web/src/components/extensions/ChatwootConnectPanel.tsx",
          // chore(chatwoot): remove internal compatibility layer — 私有主干已删除
          // bridge/escalate/handoff/visitor-identity/chatwoot bot 等内部兼容层，
          // 旧公开基座里仍有副本，additive restore 不得带回。
          "lib/chatwoot-bridge.js",
          "lib/chatwoot-bridge.test.js",
          "lib/escalate.js",
          "lib/escalate.test.js",
          "lib/handoff-notify.js",
          "lib/handoff-notify.test.js",
          "lib/visitor-identity.js",
          "lib/visitor-identity.test.js",
          "lib/visitor-identity-route.test.js",
          "lib/handoff-mcp.test.js",
          "server/bots/chatwoot.js",
          "server/handoff-mcp.js",
          "server/routes/visitor-identity.js",
          "test/bot-events-handoff.test.mjs",
          "scripts/test-legacy-table-migration.mjs",
          // r9（手机待办裁决语义入内核）：私有主干已删掉小程序侧的第二份选项规则副本
          // （miniapp/src/lib/inbox-choice*，统一走内核 resolveInboxChoice），旧公开基座
          // 仍有这两份，additive restore 带回后 mobile-gates 对账门「仍有第二份选项
          // 规则副本」立刻红，故明确丢弃。
          "miniapp/src/lib/inbox-choice.ts",
          "miniapp/src/lib/inbox-choice.test.mjs",
          // memory-share 验收测试依赖私有 openspec/changes/ 验收脚本（公开快照整车裁掉）；
          // 已进 EXCLUDE_PATHS，旧公开基座里的副本不得经 additive restore 带回。
          "lib/test/share-audit-acceptance.test.mjs",
        ]);
        const restore = dels.filter((d) => !DROP_FROM_BASE.has(d));
        const dropped = dels.filter((d) => DROP_FROM_BASE.has(d));
        if (restore.length > 0) {
          execFileSync("git", ["checkout", "FETCH_HEAD", "--", ...restore], { cwd: OUT });
        }
        if (dropped.length > 0) {
          console.log(`dropped ${dropped.length} now-internal-only file(s): ${dropped.join(", ")}`);
        }
        console.log(`kept ${restore.length} base-only file(s) (additive re-publish): ${restore.slice(0, 5).join(", ")}${restore.length > 5 ? ", …" : ""}`);
      }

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
          `snapshot: paas ${REF} ${commit}`,
        ],
        { cwd: OUT },
      );
      const base = execFileSync("git", ["rev-parse", "--short", "HEAD^"], { cwd: OUT, encoding: "utf8" }).trim();
      console.log(`git      ✓ stacked on ${base} — push without --force`);
    }

    if (DO_INIT) {
      execFileSync("git", ["init", "-q", "-b", "main"], { cwd: OUT });
      execFileSync("git", ["add", "-A", "-f"], { cwd: OUT }); // -f: an entry gitignored in OUT but tracked on the base must survive (gitignored ≠ deleted)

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
      console.log(
        "git      ✓ initialized, single release commit" +
          "\n           ⚠ this is a NEW root commit: pushing it to a repo with existing history needs --force." +
          "\n             For a routine re-publish use --stack <repo-url-or-path> instead.",
      );
    }

    console.log(
      `\n✓ snapshot ready: ${OUT}\n  next: follow docs/opensource-release.md §发布.`,
    );
  } catch (err) {
    rmSync(tmp, { recursive: true, force: true });
    rmSync(OUT, { recursive: true, force: true });
    console.error(`\n✗ ${err.message}`);
    process.exit(1);
  }
}

if (isEntrypoint(import.meta.url)) main();
