import { readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { chromium } from '@playwright/test'

const publicFolder = resolve(import.meta.dirname, '../public')

/** The picture beside a shared link, in the colors of .vitepress/theme/style.css */
const html = `<!doctype html>
<style>
  *, ::before, ::after { box-sizing: border-box; margin: 0; }
  body {
    display: grid; grid-template-columns: 1fr 440px; gap: 64px; align-items: center;
    width: 1200px; height: 630px; padding: 0 72px;
    color: #25231f; background: #fffdf9; font: 26px/1.4 'Liberation Sans', sans-serif;
  }
  .name { display: flex; gap: 16px; align-items: center; font-size: 34px; font-weight: 700; }
  .name svg { width: 56px; height: 56px; }
  h1 { margin-top: 36px; font-size: 68px; line-height: 1.08; letter-spacing: -0.03em; }
  .station { position: relative; padding: 0 0 36px 44px; }
  .station:last-child { padding: 0 0 0 44px; }
  .station::before {
    position: absolute; top: 16px; left: 0; width: 20px; height: 20px;
    border: 4px solid #1d4f7c; border-radius: 50%; content: '';
  }
  .station:last-child::before { background: #1d4f7c; }
  .station:not(:last-child)::after {
    position: absolute; top: 36px; bottom: -16px; left: 8px; width: 4px; background: #1d4f7c; content: '';
  }
  .bubble {
    width: fit-content; padding: 10px 24px; color: #fff; background: #1d4f7c;
    border-radius: 28px 28px 28px 8px;
  }
  .screen { padding: 28px; border: 2px solid #cdc5b7; border-radius: 20px; }
  .screen b { font-size: 30px; }
  .row { display: flex; justify-content: space-between; margin: 14px 0 24px; }
  .button {
    display: inline-block; padding: 10px 26px; color: #fff; background: #1d4f7c;
    border-radius: 12px; font-weight: 700;
  }
</style>
<div>
  <p class="name">${readFileSync(join(publicFolder, 'icon.svg'), 'utf8')} IntentFlow</p>
  <h1>Your App’s Own Screens, Opened by Asking</h1>
</div>
<div>
  <div class="station"><p class="bubble">I would like two lattes</p></div>
  <div class="station">
    <div class="screen">
      <b>Your Order</b>
      <p class="row"><span>2 × Latte</span><span>$9.00</span></p>
      <span class="button">Place Order</span>
    </div>
  </div>
</div>`

const browser = await chromium.launch()
const page = await browser.newPage({ viewport: { width: 1200, height: 630 } })
await page.setContent(html)
await page.screenshot({ path: join(publicFolder, 'preview.png') })
await browser.close()
