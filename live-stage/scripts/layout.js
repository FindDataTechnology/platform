// 直播频道薄包装：真正的实现在 /ability/stage-present/runtime.js（频道无关）
// 保留 window.LAYOUT / window.LAYOUT_SCALE 旧 API，老页面和探针脚本不用改
(function () {
  window.StagePresent.init({ channel: "live" });
})();
