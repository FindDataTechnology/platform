// Static asset warm (openspec: copilot-cold-boot D4).
//
// A freshly scheduled pod pays a DISK-cold read for the SPA bundle on its first
// visit — measured 12.3s for the entry chunk on a just-started pod vs ~2s warm.
// Reading the shell's own first-paint assets once after the listener is up moves
// that cost off the first human. Best-effort by contract: any failure is a log
// line, never a boot failure.
//
// What it warms: index.html plus the /assets/* files it references (the entry
// JS/CSS chunks), which is what a cold first paint actually reads.
import { readFile } from "node:fs/promises";
import path from "node:path";

export async function warmStaticAssets(distDir, { log = (line) => console.log(line), limit = 4 } = {}) {
  try {
    const html = await readFile(path.join(distDir, "index.html"), "utf8");
    const urls = [...new Set([...html.matchAll(/(?:src|href)="(\/assets\/[^"]+)"/g)].map((m) => m[1]))].slice(0, limit);
    let bytes = 0;
    for (const url of urls) {
      try {
        bytes += (await readFile(path.join(distDir, url.replace(/^\/+/, "")))).length;
      } catch {
        /* a listed-but-missing asset is not a boot problem */
      }
    }
    log(`[static-warm] read ${urls.length} first-paint asset(s) (${bytes} bytes) from ${distDir}`);
    return { files: urls.length, bytes };
  } catch (err) {
    log(`[static-warm] skipped (${err?.message || err})`);
    return null;
  }
}
