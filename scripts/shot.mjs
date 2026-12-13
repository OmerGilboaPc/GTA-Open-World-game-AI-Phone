// Dev tool: headless screenshots of the running game.
// usage: node scripts/shot.mjs <url> <out.png> [width] [height] [waitMs]
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { chromium } = require('playwright');
const [url, out, w = '1280', h = '600', wait = '8000'] = process.argv.slice(2);
const browser = await chromium.launch({
  args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist', '--enable-webgl'],
});
const page = await browser.newPage({ viewport: { width: +w, height: +h }, deviceScaleFactor: 1 });
const logs = [];
page.on('console', (m) => logs.push(`[${m.type()}] ${m.text()}`));
page.on('pageerror', (e) => logs.push(`[pageerror] ${e.message}`));
await page.goto(url, { waitUntil: 'load', timeout: 120000 });
await page.waitForTimeout(+wait);
await page.screenshot({ path: out });
const info = await page.evaluate(() => {
  const e = window.engine;
  if (!e) return null;
  const i = e.renderer.info;
  return { fps: e.fps?.toFixed(1), calls: i.render.calls, tris: i.render.triangles, geos: i.memory.geometries, tex: i.memory.textures, progs: i.programs?.length, tier: e.quality?.tier, scale: e.renderScale };
});
console.log(JSON.stringify(info));
console.log(logs.slice(0, 40).join('\n'));
await browser.close();
