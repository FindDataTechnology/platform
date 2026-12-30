// ── verify-evidence — UI 类交付的证据要求（openspec: verify-evidence-required 1.1）──
//
// 病（用户 2026-12-16 两次点破）：verify note 只有脚本退出码，零截图零录屏；
// UI 面的"验收"只证明测试脚本退出 0，不证明用户能看到面板。本模块回答一个
// 问题：这个 change 的交付面是否要求可视化证据，以及它有没有提供。
//
// 纯函数：零 IO。调用方（gate / regate / tasks.yaml 校验）注入 whitelist 与
// acceptance 判据，得到 {required, ok, reason}。

/** UI 面的文件模式：前端组件/样式与用户可见路由片段。 */
export const UI_PATTERNS = Object.freeze([
  /(^|\/)web\/.*\.(tsx|jsx|css)$/i,
  /(^|\/)facet\/web\/.*\.(tsx|jsx|css)$/i,
  /(^|\/)edge\/routes\/.*\.caddy$/i,
]);

/** 判据里「可视化证据」的两种形态：截图或录屏。 */
const VISUAL_STEP = /(screenshot|record)\s*:\s*true/i;

// 平台维度（用户 2026-12-16：小程序/mac/windows/安卓/iOS 模拟器基建在并行处理）。
// 本模块只透传，不建基础设施——判据面先留好，接入是独立 change。
export const PLATFORMS = Object.freeze(["web", "android", "ios", "miniprogram", "desktop"]);

/**
 * 文件清单是否命中 UI 面。
 * @param files change 的改面（whitelist / changed files）
 * @returns {boolean}
 */
export function touchesUiFace(files = []) {
  if (!Array.isArray(files)) return false;
  return files.some((f) => typeof f === "string" && UI_PATTERNS.some((re) => re.test(f)));
}

/**
 * 一条 acceptance 判据是否携带可视化证据（kind=browser-steps 且 steps 里有
 * screenshot:true / record:true 的 shorthand）。
 */
export function hasVisualEvidence(item) {
  if (!item || typeof item !== "object") return false;
  if (String(item.kind ?? "") !== "browser-steps") return false;
  const steps = item.steps;
  if (!Array.isArray(steps) || steps.length === 0) return false;
  // shorthand 形态：- screenshot: true / - record: true（YAML 解析后是 {screenshot:true}）
  return steps.some((s) => {
    if (typeof s === "string") return VISUAL_STEP.test(s);
    if (s && typeof s === "object") return s.screenshot === true || s.record === true;
    return false;
  });
}

/**
 * 主判定：一个 change 是否要求可视化证据，以及它是否满足。
 * @param {{files?: string[], acceptance?: object[]|object}} p
 *   acceptance 可以是单卡判据数组，也可以是 {taskId: 判据数组} 的分卡形态。
 * @returns {{required: boolean, ok: boolean, reason: string|null, uiFiles: string[]}}
 */
export function requiresVisualEvidence({ files = [], acceptance = [] } = {}) {
  const uiFiles = (Array.isArray(files) ? files : []).filter(
    (f) => typeof f === "string" && UI_PATTERNS.some((re) => re.test(f)),
  );
  const required = uiFiles.length > 0;
  if (!required) return { required: false, ok: true, reason: null, uiFiles };

  // 汇总所有判据（分卡形态摊平；空数组 = 无判据 = 不满足）。
  const items = [];
  if (Array.isArray(acceptance)) items.push(...acceptance);
  else if (acceptance && typeof acceptance === "object") {
    for (const v of Object.values(acceptance)) if (Array.isArray(v)) items.push(...v);
  }
  if (items.some(hasVisualEvidence)) return { required: true, ok: true, reason: null, uiFiles };

  return {
    required: true,
    ok: false,
    reason: `UI 面 change（${uiFiles.slice(0, 3).join(", ")}${uiFiles.length > 3 ? " 等" : ""}）缺可视化证据判据：` +
      `tasks.yaml 需至少一条 kind=browser-steps 且 steps 含 screenshot:true 或 record:true 的判据`,
    uiFiles,
  };
}
