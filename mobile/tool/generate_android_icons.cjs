// Usage: node mobile/tool/generate_android_icons.cjs <path-to-@resvg/resvg-js>
// Rasterize the existing vector logo; no generated artwork or remote assets.
const fs = require('node:fs');
const path = require('node:path');
const { Resvg } = require(process.argv[2] || '@resvg/resvg-js');
const root = path.resolve(__dirname, '../..');
const logo = fs.readFileSync(path.join(root, 'src-tauri/app-icon.svg'), 'utf8');
const res = path.join(root, 'mobile/android/app/src/main/res');
const write = (file, data) => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, data);
};
const png = (svg, size) => new Resvg(svg, { fitTo: { mode: 'width', value: size } }).render().asPng();
// 108dp adaptive canvas: fit all foreground artwork inside the central 66dp.
const artwork = logo.replace(/<svg[^>]*>|<\/svg>/g, '')
  .replace(/<rect width="1024"[^>]*\/>/, '');
const foreground = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1024 1024"><g transform="translate(179.2 179.2) scale(.65)">${artwork}</g></svg>`;
for (const [density, size, adaptive] of [
  ['mdpi', 48, 108], ['hdpi', 72, 162], ['xhdpi', 96, 216],
  ['xxhdpi', 144, 324], ['xxxhdpi', 192, 432],
]) {
  write(path.join(res, `mipmap-${density}/ic_launcher.png`), png(logo, size));
  write(path.join(res, `drawable-${density}/ic_launcher_foreground.png`), png(foreground, adaptive));
}
write(path.join(res, 'drawable/ic_launcher_background.xml'), `<?xml version="1.0" encoding="utf-8"?>
<shape xmlns:android="http://schemas.android.com/apk/res/android" android:shape="rectangle">
    <gradient android:startColor="#FF5F6D" android:endColor="#FFC371" android:angle="315" />
</shape>
`);
write(path.join(res, 'mipmap-anydpi-v26/ic_launcher.xml'), `<?xml version="1.0" encoding="utf-8"?>
<adaptive-icon xmlns:android="http://schemas.android.com/apk/res/android">
    <background android:drawable="@drawable/ic_launcher_background" />
    <foreground android:drawable="@drawable/ic_launcher_foreground" />
</adaptive-icon>
`);
// Play applies its own corner mask, so the store icon has a square background.
write(path.join(root, 'store/play/icon-512.png'), png(logo.replace('rx="228"', ''), 512));
