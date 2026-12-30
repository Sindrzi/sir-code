// Screenshots of every screen, for checking UI changes by eye.
//
//   node scripts/screenshots.mjs <out-dir> [base-url] [chat-id]
//
// Needs a running dev server (bun run dev) and Playwright with Chromium on the
// machine; it is not a project dependency. Each screen is taken in the dark and
// light themes at 1440x900 and 420x860.

import { mkdir, readFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import os from 'node:os'
import path from 'node:path'

const require = createRequire(import.meta.url)
const { chromium } = require('playwright')

const [outDir, base = 'http://localhost:5173', chatId] = process.argv.slice(2)
if (!outDir) {
  console.error('usage: node scripts/screenshots.mjs <out-dir> [base-url] [chat-id]')
  process.exit(1)
}
await mkdir(outDir, { recursive: true })

const screens = [
  ['chat', '/'],
  ...(chatId ? [['conversation', `/c/${chatId}`]] : []),
  ['artifacts', '/artifacts'],
  ['plugins', '/plugins'],
  ['models', '/models'],
  ['settings', '/settings'],
]

// A tab needs this computer's key; see electron/local-key.mjs.
const key = (await readFile(path.join(os.homedir(), '.sircode', 'local-key'), 'utf8')).trim()

const browser = await chromium.launch()
for (const [width, height, size] of [
  [1440, 900, 'wide'],
  [420, 860, 'narrow'],
]) {
  for (const scheme of ['dark', 'light']) {
    const page = await browser.newPage({ viewport: { width, height }, colorScheme: scheme })
    // The app keeps its own theme choice; follow the system for these shots.
    await page.addInitScript((value) => {
      localStorage.setItem('sircode.theme', 'system')
      sessionStorage.setItem('sircode.localKey', value)
    }, key)
    for (const [name, route] of screens) {
      await page.goto(base + route, { waitUntil: 'networkidle' })
      await page.waitForTimeout(800)
      await page.screenshot({ path: path.join(outDir, `${name}-${size}-${scheme}.png`) })
    }
    await page.goto(base + '/', { waitUntil: 'networkidle' })
    await page.keyboard.press('Control+K')
    await page.waitForTimeout(500)
    await page.screenshot({ path: path.join(outDir, `palette-${size}-${scheme}.png`) })
    await page.keyboard.type('gma')
    await page.waitForTimeout(600)
    await page.screenshot({ path: path.join(outDir, `palette-query-${size}-${scheme}.png`) })
    await page.close()
  }
}
await browser.close()
console.log(`saved to ${outDir}`)
