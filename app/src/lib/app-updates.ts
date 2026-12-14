// In-app update check (add-mobile-distribution 3.1/3.2; per-ABI selection from
// slim-and-automate-android-release 2.3).
//
// Reads the public release manifest — no app store, no account, no silent
// install: the result is a version number and a URL the user opens in the
// system browser. A failed read is NOT an error the user must handle; it is a
// quiet "unknown", because a manifest outage must never make the settings
// screen unusable.
//
// The manifest used to carry one universal APK per version; it now carries
// `artifacts: [{ abi, filename, size, sha256, url }]`, because the universal
// package shipped every ABI's native libs (124.8MB). Entries written before
// that change have only the flat `url`/`size`/`sha256` — both shapes stay
// readable here, and the device's ABI decides which package the download
// button opens.

export const DEFAULT_MANIFEST_URL = "https://platform.finddatatech.cloud/dl/app/app-releases.json";

export interface ReleaseArtifact {
  abi: string;
  filename?: string;
  size?: number;
  sha256?: string;
  url: string;
}

export interface ReleaseEntry {
  version: string;
  released_at?: string;
  prerelease?: boolean;
  filename?: string;
  size?: number;
  sha256?: string;
  /** Always present after normalization: the package this device should get. */
  url: string;
  artifacts?: ReleaseArtifact[];
}

export interface UpdateCheck {
  status: "available" | "current" | "unknown";
  currentVersion: string;
  latest?: ReleaseEntry;
  /** Set when the check itself failed — recorded, never shown as a blocker. */
  error?: string;
}

// Install preference, not a device list: arm64-v8a is the dominant class today,
// armeabi-v7a is the old-device fallback. x86 ABIs can appear in a manifest but
// are emulator-only; they are never preferred over an ARM package.
const ABI_PREFERENCE = ["arm64-v8a", "armeabi-v7a", "x86_64", "x86"];

export function compareVersions(a: string, b: string): number {
  const pa = String(a).split(/[-+]/)[0].split(".").map(Number);
  const pb = String(b).split(/[-+]/)[0].split(".").map(Number);
  for (let i = 0; i < 3; i += 1) {
    if ((pa[i] ?? 0) !== (pb[i] ?? 0)) return (pa[i] ?? 0) - (pb[i] ?? 0);
  }
  return 0;
}

function artifactsOf(entry: ReleaseEntry): ReleaseArtifact[] {
  if (!Array.isArray(entry.artifacts)) return [];
  return entry.artifacts.filter((a): a is ReleaseArtifact => !!a && typeof a.url === "string" && a.url.length > 0);
}

/**
 * The artifact to hand this device: the first ABI it actually supports, arm64
 * first. With no device ABI list (iOS, or a caller that passes none) it falls
 * back to arm64 — the same package the manifest's flat back-compat fields point
 * at. A legacy `universal` entry still installs; it is only ever written for
 * releases that predate the split.
 */
export function pickArtifact(entry: ReleaseEntry, supportedAbis: string[] = []): ReleaseArtifact | null {
  const artifacts = artifactsOf(entry);
  if (!artifacts.length) return null;
  const wanted = supportedAbis.length > 0 ? ABI_PREFERENCE.filter((abi) => supportedAbis.includes(abi)) : ABI_PREFERENCE;
  for (const abi of wanted) {
    const hit = artifacts.find((a) => a.abi === abi);
    if (hit) return hit;
  }
  const universal = artifacts.find((a) => a.abi === "universal");
  if (universal) return universal;
  return artifacts[0] ?? null;
}

/**
 * Newest formal release in a manifest, or null. A new-shape entry (artifacts
 * only, no flat url) is normalized to carry the arm64 url so every consumer can
 * keep reading `latest.url`.
 */
export function newestRelease(manifest: unknown): ReleaseEntry | null {
  const releases = (manifest as { releases?: unknown })?.releases;
  if (!Array.isArray(releases)) return null;
  const formal = releases
    .filter((r): r is ReleaseEntry => {
      if (!r || typeof r !== "object") return false;
      const entry = r as ReleaseEntry;
      if (typeof entry.version !== "string" || entry.prerelease === true) return false;
      return (typeof entry.url === "string" && entry.url.length > 0) || artifactsOf(entry).length > 0;
    })
    .map((entry) => {
      if (typeof entry.url === "string" && entry.url.length > 0) return entry;
      const artifact = pickArtifact(entry);
      return artifact
        ? {
            ...entry,
            url: artifact.url,
            filename: entry.filename ?? artifact.filename,
            size: entry.size ?? artifact.size,
            sha256: entry.sha256 ?? artifact.sha256,
          }
        : entry;
    });
  if (!formal.length) return null;
  return formal.reduce((best, entry) => (compareVersions(entry.version, best.version) > 0 ? entry : best));
}

export function judgeUpdate(
  currentVersion: string,
  manifest: unknown,
  { supportedAbis = [] }: { supportedAbis?: string[] } = {},
): UpdateCheck {
  const latest = newestRelease(manifest);
  if (!latest) return { status: "unknown", currentVersion, error: "manifest carried no release" };
  const artifact = pickArtifact(latest, supportedAbis);
  const selected: ReleaseEntry = artifact
    ? {
        ...latest,
        url: artifact.url,
        filename: artifact.filename ?? latest.filename,
        size: artifact.size ?? latest.size,
        sha256: artifact.sha256 ?? latest.sha256,
      }
    : latest;
  return compareVersions(selected.version, currentVersion) > 0
    ? { status: "available", currentVersion, latest: selected }
    : { status: "current", currentVersion, latest: selected };
}

export async function checkForUpdate({
  currentVersion,
  manifestUrl = DEFAULT_MANIFEST_URL,
  fetchImpl = fetch,
  supportedAbis = [],
}: {
  currentVersion: string;
  manifestUrl?: string;
  fetchImpl?: typeof fetch;
  /** The device's ABIs (expo-device `supportedCpuArchitectures`); [] = unknown. */
  supportedAbis?: string[];
}): Promise<UpdateCheck> {
  try {
    const res = await fetchImpl(manifestUrl, { signal: AbortSignal.timeout(15_000) } as RequestInit);
    if (!res.ok) return { status: "unknown", currentVersion, error: `manifest HTTP ${res.status}` };
    return judgeUpdate(currentVersion, await res.json(), { supportedAbis });
  } catch (err) {
    // Silent by contract: the caller may log it, the UI shows nothing alarming.
    return { status: "unknown", currentVersion, error: String((err as Error)?.message ?? err) };
  }
}
