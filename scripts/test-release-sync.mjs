// release-sync (add-desktop-release tasks 2.1/2.2). Pure-function tests: the
// asset→entry mapping (D3), the site-mirroring snapshot validation (the three
// break classes the download-center spec requires), merge idempotency, and
// semver ordering. The runner (gh/git/rsync) is exercised for real in task 5.1.

import test from "node:test";
import assert from "node:assert/strict";
import {
  mapAssetsToEntry,
  mergeSnapshot,
  validateSnapshot,
  compareSemver,
  laneMetadataNames,
  parseYmlVersion,
  parseYmlFileUrls,
  resolveLaneArtifact,
  lanePublishPlan,
  laneLinkCommands,
  buildChannelJson,
  parseDlListing,
  laneYmlTexts,
  assertFormalVersion,
} from "./release-sync.mjs";

const release = {
  tag_name: "v1.3.0",
  html_url: "https://github.com/FindDataTechnology/platform/releases/tag/v1.3.0",
  published_at: "2026-10-08T03:14:15Z",
  assets: [
    { name: "Platform-1.3.0-arm64.dmg", browser_download_url: "https://github.com/FindDataTechnology/platform/releases/download/v1.3.0/Platform-1.3.0-arm64.dmg" },
    { name: "Platform-1.3.0-x64.dmg", browser_download_url: "https://github.com/FindDataTechnology/platform/releases/download/v1.3.0/Platform-1.3.0-x64.dmg" },
    { name: "Platform.Setup.1.3.0.exe", browser_download_url: "https://github.com/FindDataTechnology/platform/releases/download/v1.3.0/Platform.Setup.1.3.0.exe" },
  ],
};

test("asset mapping: macos links the arm64 dmg + the Release page; windows links the exe; x64 rides along unlinked", () => {
  const entry = mapAssetsToEntry(release, {});
  assert.equal(entry.version, "1.3.0");
  assert.equal(entry.released_at, "2026-10-08");
  assert.deepEqual(entry.platforms.macos, {
    beta: false,
    filename: "Platform-1.3.0-arm64.dmg",
    official_url: null,
    github_url: "https://github.com/FindDataTechnology/platform/releases/tag/v1.3.0",
  });
  assert.deepEqual(entry.platforms.windows, {
    beta: false,
    filename: "Platform.Setup.1.3.0.exe",
    official_url: null,
    github_url: "https://github.com/FindDataTechnology/platform/releases/download/v1.3.0/Platform.Setup.1.3.0.exe",
  });
  assert.deepEqual(entry._syncOnlyAssets, ["Platform-1.3.0-x64.dmg"]);
});

test("asset mapping: space-form exe name is accepted too", () => {
  const spaced = {
    ...release,
    assets: [
      ...release.assets.filter((a) => !a.name.includes("exe")),
      { name: "Platform Setup 1.3.0.exe", browser_download_url: "https://github.com/FindDataTechnology/platform/releases/download/v1.3.0/Platform%20Setup%201.3.0.exe" },
    ],
  };
  const entry = mapAssetsToEntry(spaced, {});
  assert.equal(entry.platforms.windows.filename, "Platform Setup 1.3.0.exe");
});

test("asset mapping: --dl-live fills official urls from the dl base; beta flags land per platform", () => {
  const entry = mapAssetsToEntry(release, { dlLive: true, dlBase: "https://dl.finddatatech.cloud", beta: new Set(["windows"]) });
  assert.equal(entry.platforms.macos.official_url, "https://dl.finddatatech.cloud/platform/1.3.0/Platform-1.3.0-arm64.dmg");
  assert.equal(entry.platforms.windows.official_url, "https://dl.finddatatech.cloud/platform/1.3.0/Platform.Setup.1.3.0.exe");
  assert.equal(entry.platforms.macos.beta, false);
  assert.equal(entry.platforms.windows.beta, true);
});

test("asset mapping: missing assets fail naming them; non-semver tags refuse", () => {
  const partial = { ...release, assets: release.assets.filter((a) => !a.name.includes("exe")) };
  assert.throws(() => mapAssetsToEntry(partial, {}), /missing assets: Platform Setup 1\.3\.0\.exe \(or Platform\.Setup\.1\.3\.0\.exe\)/);
  // The x64 dmg is dl-host-only (_syncOnlyAssets): its absence is not a failure.
  const noDmg = { ...release, assets: release.assets.filter((a) => !a.name.includes("dmg")) };
  assert.throws(() => mapAssetsToEntry(noDmg, {}), /missing assets: Platform-1\.3\.0-arm64\.dmg/);
  assert.throws(() => mapAssetsToEntry({ ...release, tag_name: "main" }, {}), /not a v<semver> tag/);
});

test("validateSnapshot: the three site break classes are rejected with the offending entry named", () => {
  const entry = () => mapAssetsToEntry(release, {});
  const missing = mergeSnapshot(null, entry());
  delete missing.releases[0].released_at;
  assert.throws(() => validateSnapshot(missing), /"1\.3\.0".*released_at/);

  // linux is a real platform now; the unknown-key class is still pinned with a
  // key that is not distributed at all.
  const unknownKey = mergeSnapshot(null, entry());
  unknownKey.releases[0].platforms.haiku = { beta: false, github_url: "https://x.example/a" };
  assert.throws(() => validateSnapshot(unknownKey), /unknown platform key "haiku"/);

  const linkless = mergeSnapshot(null, entry());
  linkless.releases[0].platforms.windows.github_url = null;
  assert.throws(() => validateSnapshot(linkless), /windows.*neither an official_url nor a github_url/);
});

test("validateSnapshot: a well-formed merged snapshot passes (mirror of the live site file)", () => {
  const snap = mergeSnapshot({ schema: 1, releases: [] }, mapAssetsToEntry(release, {}));
  assert.deepEqual(validateSnapshot(snap), snap);
});

test("merge: newest-first ordering, same-version replace (re-runs converge), unknown fields dropped from the entry", () => {
  const v130 = mergeSnapshot(null, mapAssetsToEntry(release, {}));
  const bump = (name) => name.replaceAll("1.3.0", "1.4.0");
  const newer = mapAssetsToEntry(
    { ...release, tag_name: "v1.4.0", published_at: "2026-11-01T00:00:00Z", assets: release.assets.map((a) => ({ ...a, name: bump(a.name), browser_download_url: bump(a.browser_download_url) })) },
    {},
  );
  const snap = mergeSnapshot(v130, newer);
  assert.deepEqual(snap.releases.map((r) => r.version), ["1.4.0", "1.3.0"]);

  const rerun = mergeSnapshot(snap, mapAssetsToEntry(release, { beta: new Set(["windows"]) }));
  assert.equal(rerun.releases.length, 2); // no duplicate v1.3.0
  assert.equal(rerun.releases[1].version, "1.3.0");
  assert.equal(rerun.releases[1].platforms.windows.beta, true); // replaced wholesale
  assert.ok(!("_syncOnlyAssets" in rerun.releases[1])); // writer-internal field never lands
});

test("semver compare across patch/minor/major and prerelease suffixes", () => {
  assert.ok(compareSemver("1.10.0", "1.9.9") > 0);
  assert.ok(compareSemver("2.0.0", "1.99.99") > 0);
  assert.equal(compareSemver("1.3.0", "1.3.0"), 0);
  assert.ok(compareSemver("1.3.0", "1.3.0-beta.1") === 0); // suffixes ignored for ordering — same base version
});

// ── Lane publishing (harden-desktop-release-lane) ───────────────────────────

const WIN_YML = `version: 1.3.28
files:
  - url: Platform Setup 1.3.28.exe
    sha512: abc
    size: 10
path: Platform Setup 1.3.28.exe
sha512: abc
releaseDate: 2026-11-28T00:00:00.000Z
`;

test("lane metadata names: only latest*.yml, in any platform flavour", () => {
  assert.deepEqual(
    laneMetadataNames(["latest.yml", "latest-mac.yml", "latest-linux.yml", "Platform Setup 1.3.28.exe", "notes.txt"]),
    ["latest.yml", "latest-mac.yml", "latest-linux.yml"],
  );
});

test("yml parsing: version and file urls", () => {
  assert.equal(parseYmlVersion(WIN_YML), "1.3.28");
  assert.deepEqual(parseYmlFileUrls(WIN_YML), ["Platform Setup 1.3.28.exe"]);
});

test("lane artifact resolution: exact name, then dots-vs-spaces (bind-mount name drift)", () => {
  const assets = ["Platform.Setup.1.3.28.exe", "Platform-1.3.28-arm64.dmg"];
  assert.equal(resolveLaneArtifact("Platform.Setup.1.3.28.exe", assets), "Platform.Setup.1.3.28.exe");
  // the yml says spaces, the GitHub asset uses dots
  assert.equal(resolveLaneArtifact("Platform Setup 1.3.28.exe", assets), "Platform.Setup.1.3.28.exe");
  assert.equal(resolveLaneArtifact("Platform-1.3.28-arm64.dmg", assets), "Platform-1.3.28-arm64.dmg");
  assert.equal(resolveLaneArtifact("Platform Setup 9.9.9.exe", assets), null);
});

test("lane publish plan: maps every referenced url and fails loudly on an unservable one", () => {
  const plan = lanePublishPlan({
    assetNames: ["Platform.Setup.1.3.28.exe"],
    ymlTexts: { "latest.yml": WIN_YML },
  });
  assert.deepEqual(plan, [{ yml: "latest.yml", laneName: "Platform Setup 1.3.28.exe", assetName: "Platform.Setup.1.3.28.exe" }]);

  assert.throws(
    () => lanePublishPlan({ assetNames: ["Platform.Setup.1.3.28.exe"], ymlTexts: { "latest-mac.yml": "version: 1.3.28\nfiles:\n  - url: Platform-1.3.28-arm64.dmg\n" } }),
    /references "Platform-1\.3\.28-arm64\.dmg", which matches no release asset — lane would 404/,
  );
});

test("lane link commands: hardened names with spaces, hard links not copies, no duplicate pairs", () => {
  const links = [
    { laneName: "Platform Setup 1.3.28.exe", assetName: "Platform.Setup.1.3.28.exe" },
    { laneName: "Platform Setup 1.3.28.exe", assetName: "Platform.Setup.1.3.28.exe" },
  ];
  const cmds = laneLinkCommands({ dlRoot: "/srv/dl", version: "1.3.28", links });
  assert.equal(cmds.length, 1);
  assert.equal(cmds[0], "ln -f '/srv/dl/platform/1.3.28/Platform.Setup.1.3.28.exe' '/srv/dl/platform/lane/Platform Setup 1.3.28.exe'");
});

test("channel.json carries the lane version a reconciler compares against", () => {
  const entry = mapAssetsToEntry(release, {});
  const json = buildChannelJson(entry, "v1.3.0", "2026-11-28T00:00:00.000Z");
  assert.deepEqual(json, {
    version: "1.3.0",
    tag: "v1.3.0",
    released_at: "2026-10-08",
    published_at: "2026-11-28T00:00:00.000Z",
  });
});

test("dl listing parser: skips blanks, keeps name/size/sha512", () => {
  const text = "Platform.Setup.1.3.27.exe\t261884107\tabc==\n\nPlatform-1.3.27-arm64.dmg\t332658120\tdef==\n";
  assert.deepEqual(parseDlListing(text), [
    { file: "Platform.Setup.1.3.27.exe", size: 261884107, sha512: "abc==" },
    { file: "Platform-1.3.27-arm64.dmg", size: 332658120, sha512: "def==" },
  ]);
});

test("lane yml texts: one file per artifact kind, and a version dir with none fails loudly", () => {
  const texts = laneYmlTexts({
    version: "1.3.27",
    entries: [
      { file: "Platform.Setup.1.3.27.exe", size: 10, sha512: "aaa" },
      { file: "Platform-1.3.27-arm64.dmg", size: 20, sha512: "bbb" },
      { file: "Platform-1.3.27-x64.dmg", size: 21, sha512: "ccc" },
      { file: "Platform-1.3.27-x64.AppImage", size: 30, sha512: "ddd" },
    ],
  });
  assert.deepEqual(Object.keys(texts).sort(), ["latest-linux.yml", "latest-mac.yml", "latest.yml"]);
  assert.match(texts["latest.yml"], /url: Platform\.Setup\.1\.3\.27\.exe/);
  assert.match(texts["latest-mac.yml"], /url: Platform-1\.3\.27-arm64\.dmg/);
  assert.match(texts["latest-linux.yml"], /url: Platform-1\.3\.27-x64\.AppImage/);
  assert.throws(() => laneYmlTexts({ version: "1.3.27", entries: [{ file: "notes.txt", size: 1, sha512: "x" }] }), /nothing to publish to the lane/);
});

test("formal-version gate: pre-release and non-semver tags are refused before any lane write", () => {
  assert.throws(() => assertFormalVersion("1.3.29-test"), /pre-release versions must not reach the lane/);
  assert.throws(() => assertFormalVersion("1.3"), /not a formal MAJOR\.MINOR\.PATCH/);
  assert.doesNotThrow(() => assertFormalVersion("1.3.28"));
});

test("linux joins the snapshot when the release carries an AppImage, and is omitted otherwise", () => {
  const withApp = {
    ...release,
    assets: [...release.assets, { name: "Platform-1.3.0-x64.AppImage", browser_download_url: "https://gh/a.AppImage" }],
  };
  const entry = mapAssetsToEntry(withApp, { dlLive: true, dlBase: "https://dl" });
  assert.equal(entry.platforms.linux.filename, "Platform-1.3.0-x64.AppImage");
  assert.equal(entry.platforms.linux.official_url, "https://dl/platform/1.3.0/Platform-1.3.0-x64.AppImage");
  assert.deepEqual(validateSnapshot(mergeSnapshot(null, entry)).releases[0].platforms.linux.beta, false);

  // An older tag without one must not fail — it simply has no linux row.
  assert.equal(mapAssetsToEntry(release, {}).platforms.linux, undefined);
});

test("the AppImage is matched by its real name (x86_64, not x64)", () => {
  const rel = {
    ...release,
    assets: [...release.assets, { name: "Platform-1.3.0-x86_64.AppImage", browser_download_url: "https://gh/a.AppImage" }],
  };
  const entry = mapAssetsToEntry(rel, { dlLive: true, dlBase: "https://dl" });
  assert.equal(entry.platforms.linux?.filename, "Platform-1.3.0-x86_64.AppImage",
    "electron-builder uses the Debian arch; matching x64 silently drops Linux");
});
