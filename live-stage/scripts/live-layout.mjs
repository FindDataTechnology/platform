// 直播安全区布局切换 CLI：node live-layout.mjs <preset|当前>  [top bottom left right]
//   preset: douyin-phone / douyin-phone-tall / douyin-pc / full
//   也可直接给四个数字自定义，例如: node live-layout.mjs douyin-phone 180 700 44 44
const [preset, t, b, l, r] = process.argv.slice(2);
const body = {};
if (preset && preset !== "当前") body.preset = preset;
for (const [k, v] of [["top", t], ["bottom", b], ["left", l], ["right", r]]) {
  if (v !== undefined && v !== "") body[k] = Number(v);
}
const res = await fetch("http://127.0.0.1:8787/api/layout", {
  method: "POST",
  headers: { "content-type": "application/json" },
  body: JSON.stringify(body),
});
const j = await res.json();
console.log(JSON.stringify(j, null, 2));
