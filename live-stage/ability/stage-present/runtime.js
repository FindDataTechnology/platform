// stage-present（在场呈现）浏览器端运行时 —— 频道无关
// 只做四件事：
//   1) 读 /ability/stage-present/profiles.json，取某个频道（live / meeting / …）的当前布局预设
//   2) 把安全区内缩写成 CSS 变量 --safe-top/bottom/left/right，并打 data-channel / data-layout 标记
//   3) 把 .safe > .canvas 的设计稿整体等比缩放到当前安全区（保证永远不切字）
//   4) 文本兜底：data-fit 的框装不下就逐 2px 缩字号
// 用法：
//   <script src="/ability/stage-present/runtime.js"></script>
//   <script>StagePresent.init({ channel: "meeting" })</script>
//   window.LAYOUT 是它的旧别名（直播页兼容），等价于 StagePresent
(function () {
  const root = document.documentElement;
  let cfg = null;
  let timer = null;
  let opts = { channel: "live", src: "/ability/stage-present/profiles.json", pollMs: 1000, debugParam: "safe" };

  function flatten(channel, canvas, name, p, all) {
    return {
      version: "1.0.0",
      channel,
      preset: name,
      title: p.title || name,
      desc: p.desc || "",
      top: p.top || 0,
      bottom: p.bottom || 0,
      left: p.left || 0,
      right: p.right || 0,
      canvas: { w: canvas.w, h: canvas.h },
      presets: Object.fromEntries(
        Object.entries(all || {}).map(([k, v]) => [k, { title: v.title, top: v.top, bottom: v.bottom, left: v.left, right: v.right }])
      ),
    };
  }

  function apply(c) {
    if (!c) return;
    const prev = cfg && cfg.preset;
    const prevChannel = cfg && cfg.channel;
    cfg = c;
    root.style.setProperty("--safe-top", (c.top || 0) + "px");
    root.style.setProperty("--safe-bottom", (c.bottom || 0) + "px");
    root.style.setProperty("--safe-left", (c.left || 0) + "px");
    root.style.setProperty("--safe-right", (c.right || 0) + "px");
    root.style.setProperty("--canvas-w", c.canvas.w + "px");
    root.style.setProperty("--canvas-h", c.canvas.h + "px");
    root.setAttribute("data-channel", c.channel || "");
    root.setAttribute("data-layout", c.preset || "custom");
    if (document.body) document.body.setAttribute("data-preset", c.preset || "custom");
    if (prev !== c.preset || prevChannel !== c.channel) {
      window.dispatchEvent(new CustomEvent("layoutchange", { detail: c }));
      document.querySelectorAll("[data-fit]").forEach((el) => fitText(el));
    }
    scaleCanvas();
  }

  // 文本兜底：把文字缩到刚好装进固定高度里
  function fitText(el) {
    if (!el) return;
    const min = parseInt(el.dataset.fitMin || "0", 10) || 0;
    const base = parseInt(el.dataset.fitBase || "", 10) || parseFloat(getComputedStyle(el).fontSize) || 48;
    let fs = base;
    el.style.fontSize = fs + "px";
    const floor = min || Math.round(base * 0.62);
    let guard = 0;
    while (el.scrollHeight > el.clientHeight + 1 && fs > floor && guard++ < 60) {
      fs -= 2;
      el.style.fontSize = fs + "px";
    }
    if (el.scrollHeight > el.clientHeight + 1 && guard >= 60) {
      el.style.display = "-webkit-box";
      el.style.webkitLineClamp = String(Math.max(1, Math.floor(el.clientHeight / (fs * 1.35))));
      el.style.webkitBoxOrient = "vertical";
      el.style.overflow = "hidden";
    }
  }

  // 设计画布整体缩放：.safe > .canvas（data-design-w / data-design-h）按当前安全区等比缩，绝不切字
  function scaleCanvas() {
    if (!cfg) return;
    const wrap = document.querySelector(".safe > .canvas");
    if (!wrap) return;
    const safeW = cfg.canvas.w - (cfg.left || 0) - (cfg.right || 0);
    const safeH = cfg.canvas.h - (cfg.top || 0) - (cfg.bottom || 0);
    const dw = Number(wrap.dataset.designW || 992);
    const dh = Number(wrap.dataset.designH || 1090);
    const s = Math.min(1, safeW / dw, safeH / dh);
    wrap.style.transform = "scale(" + s.toFixed(4) + ")";
    wrap.style.marginTop = Math.max(0, Math.round((safeH - dh * s) / 2)) + "px";
    wrap.style.marginLeft = Math.max(0, Math.round((safeW - dw * s) / 2)) + "px";
    wrap.dataset.scale = s.toFixed(3);
  }

  // 校准用：地址带 ?safe=1 时画出安全区虚线框
  function debugBox(c) {
    if (!c || !document.body) return;
    if (!new RegExp("[?&]" + opts.debugParam + "=1").test(location.search)) return;
    const old = document.getElementById("__safebox");
    if (old) old.remove();
    const box = document.createElement("div");
    box.id = "__safebox";
    box.style.cssText =
      "position:absolute;z-index:9999;pointer-events:none;left:" + (c.left || 0) + "px;right:" + (c.right || 0) +
      "px;top:" + (c.top || 0) + "px;bottom:" + (c.bottom || 0) + "px;border:3px dashed rgba(255,214,10,.9);border-radius:8px";
    document.body.appendChild(box);
    const tag = document.createElement("div");
    tag.textContent = "SAFE · " + c.channel + " / " + (c.preset || "custom");
    tag.style.cssText =
      "position:absolute;left:" + (c.left || 0) + "px;top:" + Math.max(0, (c.top || 0) - 34) + "px;color:#ffd60a;font:600 22px/1 sans-serif";
    document.body.appendChild(tag);
  }

  async function loop() {
    try {
      const r = await fetch(opts.src + "?t=" + Date.now(), { cache: "no-store" });
      const j = await r.json();
      const ch = (j.channels || {})[opts.channel];
      if (ch && ch.profiles) {
        const name = ch.current || Object.keys(ch.profiles)[0];
        const p = ch.profiles[name] || Object.values(ch.profiles)[0];
        apply(flatten(opts.channel, ch.canvas || { w: 1080, h: 1920 }, name, p, ch.profiles));
        debugBox(cfg);
      }
    } catch (e) {}
    timer = setTimeout(loop, opts.pollMs);
  }

  const StagePresent = {
    version: "1.0.0",
    init(o) {
      opts = Object.assign({}, opts, o || {});
      if (timer) clearTimeout(timer);
      loop();
      return StagePresent;
    },
    get: () => cfg,
    fit: fitText,
    fitAll: (sel) => document.querySelectorAll(sel || "[data-fit]").forEach((el) => fitText(el)),
    scale: scaleCanvas,
    apply,
  };
  window.StagePresent = StagePresent;
  window.LAYOUT = StagePresent;                       // 旧别名（直播页沿用）
  window.LAYOUT_SCALE = scaleCanvas;
})();
