#!/usr/bin/env node
// 夹具：snapshot-lineage-second-source 1.1 —— 在役基线三源回落（F5）
//
// 要证的两条（proposal「判据」节）：
//   A. pod 不可达 ⇒ 用 ② 快照提交注释成功判出，且 detail 标 source=snapshot-commit
//   B. 三源皆无 ⇒ 仍拒（exit 2，判不出不是通过）
// 外加 C：② 也没有时，③ ArgoCD deployed 镜像 tag 能兜住（源不空转）。
//
// 为什么放在 change 目录：本簇白名单只含 scripts/check-snapshot-base-lineage.mjs 与本目录；
// 单测车道（UNIT_DIRS）也不收 openspec/，覆盖闸把它列为「never unit-run」。跑法：
//   node --test openspec/changes/snapshot-lineage-second-source/test-lineage-fallback.mjs
//
// 夹具不是「造个形状糊弄过去」：CLI 三条臂都走真的 spawn（真 git、真判据、真退出码），
// 只把 kubectl/gh/argocd 换成受控替身；gh 的 commits JSON 形状取自
// https://api.github.com/repos/FindDataTechnology/platform/commits（2026-12-14 实取，
// 首条 `snapshot: paas gitee/main 0a71b12d2`），ArgoCD 字段取 Application status 标准面。

import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import {
  baseFromSnapshotCommits,
  firstResolved,
  parseSnapshotBaseFromMessage,
  platformImageFromArgoStatus,
} from "../../../scripts/check-snapshot-base-lineage.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(HERE, "../../..");
const SCRIPT = path.join(REPO, "scripts/check-snapshot-base-lineage.mjs");
const HEAD = execFileSync("git", ["-C", REPO, "rev-parse", "HEAD"], { encoding: "utf8" }).trim();
const SHORT = HEAD.slice(0, 7);

// ── 纯函数臂 ────────────────────────────────────────────────────────────────

test("快照注释：两种真实形态都解析得出 base，HEAD 占位解析不出", () => {
  assert.equal(parseSnapshotBaseFromMessage("snapshot: paas gitee/main 0a71b12d2"), "0a71b12d2");
  assert.equal(parseSnapshotBaseFromMessage("snapshot: paas gitee/main f497592f4 — 收编"), "f497592f4");
  assert.equal(parseSnapshotBaseFromMessage("snapshot: paas 6d50007 — 老契约（无 ref 槽）"), "6d50007");
  assert.equal(
    parseSnapshotBaseFromMessage("Platform v1.4.0 — 发布 (snapshot of gitee/main e4437d7)"),
    "e4437d7",
  );
  assert.equal(parseSnapshotBaseFromMessage("snapshot: paas gitee/main HEAD — stuff"), null);
  assert.equal(parseSnapshotBaseFromMessage("docs: unrelated"), null);
});

test("最近提交里跳过非快照（docs/merge），命中第一条可解析的快照", () => {
  const hit = baseFromSnapshotCommits([
    { sha: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa", message: "docs: unrelated\n\nbody" },
    { sha: "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb", message: "snapshot: paas gitee/main 0a71b12d2" },
    { sha: "cccccccccccccccccccccccccccccccccccccccc", message: "snapshot: paas gitee/main 1111111" },
  ]);
  assert.deepEqual(hit, { base: "0a71b12d2", snapshotSha: "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb" });
  assert.equal(baseFromSnapshotCommits([{ sha: "x", message: "docs" }]), null);
});

test("ArgoCD summary.images：只认 repo 尾段恰为 platform 的 sha- tag", () => {
  const status = {
    sync: { revision: "deadbeefcafebabe" },
    summary: {
      images: [
        "ccr.ccs.tencentyun.com/yizuo/platform-demo:sha-aaaaaaa",
        "ccr.ccs.tencentyun.com/yizuo/facet:sha-bbbbbbb",
        "ccr.ccs.tencentyun.com/yizuo/platform:sha-6d50007",
      ],
    },
  };
  const img = platformImageFromArgoStatus(status);
  assert.equal(img.tag, "sha-6d50007");
  assert.equal(img.snapshotSha, "6d50007");
  assert.equal(img.revision, "deadbeefcafebabe");
  // digest 钉住 = 没有 tag ⇒ 映射不回提交，该源必须判不出而不是猜一个
  assert.equal(
    platformImageFromArgoStatus({ summary: { images: ["ccr.ccs.tencentyun.com/yizuo/platform@sha256:abc"] } }),
    null,
  );
});

test("回落链：按序取第一个有 base 的源；全无时保留三条失败", () => {
  const ok = firstResolved([
    { source: "pod-build-info", read: () => ({ error: "pod 不可达" }) },
    { source: "snapshot-commit", read: () => ({ base: "0a71b12d2", detail: "fixture" }) },
    { source: "argocd", read: () => ({ error: "不该走到这里" }) },
  ]);
  assert.equal(ok.source, "snapshot-commit");
  assert.equal(ok.base, "0a71b12d2");
  assert.equal(ok.failures.length, 1);

  const none = firstResolved([
    { source: "pod-build-info", read: () => ({ error: "a" }) },
    { source: "snapshot-commit", read: () => ({ error: "b" }) },
    { source: "argocd", read: () => { throw new Error("c"); } },
  ]);
  assert.equal(none.base, null);
  assert.deepEqual(none.failures.map((f) => f.source), ["pod-build-info", "snapshot-commit", "argocd"]);
});

// ── CLI 臂（真 spawn：真 git / 真判据 / 真退出码，只替换 kubectl/gh/argocd）──

function makeBin(files) {
  const dir = mkdtempSync(path.join(tmpdir(), "lineage-bin-"));
  for (const [name, body] of Object.entries(files)) {
    const p = path.join(dir, name);
    writeFileSync(p, body);
    chmodSync(p, 0o755);
  }
  return dir;
}

function runGate(binDir, args, env = {}) {
  return spawnSync(process.execPath, [SCRIPT, ...args], {
    cwd: REPO,
    encoding: "utf8",
    timeout: 60_000,
    env: {
      ...process.env,
      PATH: `${binDir}:${process.env.PATH}`,
      // 本 checkout 真有 refs/remotes/github/main（一个更老的快照）。夹具要的是「② 没有可达来源」，
      // 不关掉本地 ref 回落就永远测不到「三源皆无」那一臂。
      SNAPSHOT_MIRROR_REFS: "",
      ...env,
    },
  });
}

const kubectlPodDown = `#!/bin/sh
echo "Error from server: pod platform is not ready (fixture)" >&2
exit 1
`;

const argocdAbsent = `#!/bin/sh
echo "argocd: not logged in (fixture)" >&2
exit 1
`;

test("A. pod 不可达 → ② 快照提交注释判出，detail 标 source=snapshot-commit", () => {
  const bin = makeBin({
    kubectl: kubectlPodDown,
    argocd: argocdAbsent,
    gh: `#!/bin/sh
if [ "$1" = "api" ]; then
  cat <<'JSON'
[{"sha":"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa","commit":{"message":"docs: unrelated"}},
 {"sha":"bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb","commit":{"message":"snapshot: paas gitee/main ${HEAD} — fixture"}}]
JSON
  exit 0
fi
exit 1
`,
  });
  try {
    const r = runGate(bin, ["--deployed-from-pod", "platform", "--candidate", HEAD]);
    assert.equal(r.status, 0, `stderr: ${r.stderr}`);
    assert.match(r.stdout, /source=snapshot-commit/);
    assert.match(r.stdout, /lineage {2}✓/);
  } finally {
    rmSync(bin, { recursive: true, force: true });
  }
});

test("B. 三源皆无 → 仍拒（exit 2，判不出不是通过）", () => {
  const bin = makeBin({
    kubectl: kubectlPodDown,
    argocd: argocdAbsent,
    gh: `#!/bin/sh
echo "gh: HTTP 403 rate limited (fixture)" >&2
exit 1
`,
  });
  try {
    const r = runGate(bin, ["--deployed-from-pod", "platform", "--candidate", HEAD]);
    assert.equal(r.status, 2, `stdout: ${r.stdout}\nstderr: ${r.stderr}`);
    assert.match(r.stderr, /三源都取不到/);
    assert.match(r.stderr, /0/);
    assert.doesNotMatch(r.stdout, /lineage {2}✓/);
  } finally {
    rmSync(bin, { recursive: true, force: true });
  }
});

test("C. ②/① 都断、③ ArgoCD 镜像 tag 兜住 → source=argocd", () => {
  const argoJson = JSON.stringify({
    status: {
      sync: { revision: "ffffffffffffffffffffffffffffffffffffffff" },
      summary: {
        images: [
          "ccr.ccs.tencentyun.com/yizuo/platform-demo:sha-aaaaaaa",
          `ccr.ccs.tencentyun.com/yizuo/platform:sha-${SHORT}`,
        ],
      },
    },
  });
  const bin = makeBin({
    kubectl: `#!/bin/sh
case "$*" in
  *"get application"*) cat "$ARGO_FIXTURE"; exit 0;;
  *) echo "Error from server: pod platform is not ready (fixture)" >&2; exit 1;;
esac
`,
    argocd: argocdAbsent,
    gh: `#!/bin/sh
case "$*" in
  *contents/BUILD-INFO.json*) printf '{"baseCommit":"%s"}' "${HEAD}"; exit 0;;
  *) echo "gh: HTTP 403 rate limited (fixture)" >&2; exit 1;;
esac
`,
    // ARGO_FIXTURE 是**路径**（假 kubectl 用 cat 读它），不是 JSON 内容。
    "argo.json": argoJson,
  });
  try {
    const r = runGate(bin, ["--deployed-from-pod", "platform", "--candidate", HEAD], {
      ARGO_FIXTURE: path.join(bin, "argo.json"),
    });
    assert.equal(r.status, 0, `stderr: ${r.stderr}`);
    assert.match(r.stdout, /source=argocd/);
    assert.match(r.stdout, new RegExp(`镜像 sha-${SHORT}`));
  } finally {
    rmSync(bin, { recursive: true, force: true });
  }
});
