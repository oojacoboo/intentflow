import { readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { chromium } from '@playwright/test'

const publicFolder = resolve(import.meta.dirname, '../public')
const font = readFileSync(
  fileURLToPath(
    import.meta
      .resolve('@fontsource-variable/schibsted-grotesk/files/schibsted-grotesk-latin-wght-normal.woff2'),
  ),
  'base64',
)

/** The picture beside a shared link, in the colors and the type of .vitepress/theme/style.css */
const html = `<!doctype html>
<style>
  @font-face {
    font-family: 'Schibsted Grotesk Variable'; font-weight: 400 900;
    src: url(data:font/woff2;base64,${font}) format('woff2');
  }
  *, ::before, ::after { box-sizing: border-box; margin: 0; }
  body {
    display: grid; grid-template-columns: 1fr 432px; gap: 48px; align-items: center;
    width: 1200px; height: 630px; padding: 0 72px;
    color: #13220f; background: #c8f438; font: 700 30px/1.3 'Schibsted Grotesk Variable';
  }
  .name { display: flex; gap: 16px; align-items: center; font-size: 36px; letter-spacing: -0.015em; }
  .name svg { width: 60px; height: 60px; }
  h1 { margin-top: 40px; font-size: 68px; line-height: 1.04; letter-spacing: -0.03em; text-wrap: balance; }
  .title, .body { padding: 20px 32px; color: #eff8e0; background: #13220f; }
  .title { border-radius: 30px 30px 5px 5px; }
  .body { margin-top: 12px; padding: 32px; border-radius: 5px 5px 0 30px; }
  .row { display: flex; justify-content: space-between; font-size: 36px; letter-spacing: -0.015em; }
  .button {
    width: 208px; margin: 32px 0 0 auto; padding: 14px 0;
    color: #13220f; background: #c8f438; border-radius: 10px; font-size: 26px; text-align: center;
  }
  /* The tail of the mark, in the units of its file */
  .tail { display: block; width: 125px; height: 78px; margin: -1px 0 0 auto; fill: #13220f; }
</style>
<div>
  <p class="name">${readFileSync(join(publicFolder, 'mark-on-lime.svg'), 'utf8')} IntentFlow</p>
  <h1>Your App’s Own Screens, Opened by Asking</h1>
</div>
<div>
  <p class="title">Your Order</p>
  <div class="body">
    <p class="row"><span>2 × Latte</span><span>$9.00</span></p>
    <p class="button">Place Order</p>
  </div>
  <svg class="tail" viewBox="36 46 24 15">
    <path d="M60 46C60 54 53 59 42 60.6C37.4 61.35 35.1 56.5 38.4 53.3C41.7 50.1 43.5 49.5 43.5 46Z" />
  </svg>
</div>`

const browser = await chromium.launch()
const page = await browser.newPage({ viewport: { width: 1200, height: 630 } })
await page.setContent(html)
await page.evaluate(() => document.fonts.ready)
await page.screenshot({ path: join(publicFolder, 'preview.png') })
await browser.close()
