// ── Cell-down shell ─────────────────────────────────────────────────────────
//
// A hosted cell is one replica on hostNetwork with strategy Recreate, so a
// rolling release leaves a window where the gateway cannot reach it. A browser
// asking for a PAGE must get a recoverable "starting up" document, not the
// gateway's programmatic JSON error. This module owns that document; it is
// fully self-contained (inline CSS, no /assets, no cell calls) because during
// the window the baked dist may be unreachable too.

/** Pick the shell language from Accept-Language: zh* → Chinese, else English. */
export function pickLang(acceptLanguage) {
  const first = String(acceptLanguage || "").split(",")[0]?.trim() || "";
  return /^zh\b/i.test(first) ? "zh" : "en";
}

const COPY = {
  zh: {
    title: "正在启动",
    body: "服务正在启动或刚完成一次更新，马上自动重试。",
    retry: "立即重试",
    countdown: (s) => `${s} 秒后自动刷新`,
    lang: "zh-CN",
  },
  en: {
    title: "Starting up",
    body: "The service is starting or just finished updating. Retrying automatically.",
    retry: "Retry now",
    countdown: (s) => `Reloading in ${s}s`,
    lang: "en",
  },
};

/**
 * Render the 503 shell. `retrySecs` drives both the meta refresh (works without
 * JS) and the visible countdown; the button reloads immediately.
 */
export function renderCellDownPage({ lang = "en", retrySecs = 5 } = {}) {
  const c = COPY[lang] ?? COPY.en;
  return `<!doctype html>
<html lang="${c.lang}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta http-equiv="refresh" content="${retrySecs}">
<title>${c.title}</title>
<style>
:root{color-scheme:light dark}
body{margin:0;min-height:100vh;display:flex;align-items:center;justify-content:center;
font-family:system-ui,-apple-system,"Segoe UI","PingFang SC","Microsoft YaHei",sans-serif;
background:#0f1115;color:#e6e8ec}
.card{max-width:34rem;padding:2.5rem 2rem;text-align:center}
.spinner{width:2.5rem;height:2.5rem;margin:0 auto 1.25rem;border:3px solid rgba(230,232,236,.25);
border-top-color:#6ea8fe;border-radius:50%;animation:spin 1s linear infinite}
@keyframes spin{to{transform:rotate(360deg)}}
@media (prefers-reduced-motion:reduce){.spinner{animation:none}}
h1{font-size:1.25rem;font-weight:600;margin:0 0 .5rem}
p{font-size:.95rem;line-height:1.6;color:#aab0bb;margin:0 0 1.25rem}
button{font:inherit;font-size:.875rem;padding:.5rem 1rem;border-radius:.5rem;
border:1px solid rgba(230,232,236,.25);background:transparent;color:#e6e8ec;cursor:pointer}
button:hover{background:rgba(230,232,236,.08)}
.small{margin-top:1rem;font-size:.75rem;color:#7d8494}
</style>
</head>
<body>
<main class="card" role="status" aria-live="polite">
<div class="spinner" aria-hidden="true"></div>
<h1>${c.title}</h1>
<p>${c.body}</p>
<button type="button" onclick="location.reload()">${c.retry}</button>
<div class="small">${c.countdown(retrySecs)}</div>
</main>
</body>
</html>`;
}
