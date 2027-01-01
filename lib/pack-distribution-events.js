/**
 * pack.distribute 公开访问统计的事件类型白名单。
 * 页面 beacon、公开上报接口与台账统计共用，避免三处漂移。
 */
export const PACK_DISTRIBUTION_EVENT_TYPES = Object.freeze(["view", "qr_click", "copy_command"]);

export function isPackDistributionEventType(value) {
  return PACK_DISTRIBUTION_EVENT_TYPES.includes(String(value || ""));
}
