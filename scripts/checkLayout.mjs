// Opens every screen, menu and dialog at phone and desktop sizes and fails when
// something does not fit.
//
//   node scripts/checkLayout.mjs [base-url] [only]
//
// On a phone: no sideways scrolling, every control at least 44 px and inside
// the screen, and fields at 16 px (iOS zooms in on smaller ones). On the
// desktop: no sideways scrolling and no control outside the window. `only` runs
// the screens whose name contains it. Needs a running dev server (bun run dev)
// and Playwright with Chromium, like screenshots.mjs. The chats are made up,
// see layoutFixtures.mjs: nothing is read from or written to the database.

import { readFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import os from 'node:os'
import path from 'node:path'

import { fixtures, installFixtures, liveReplies, NOW } from './layoutFixtures.mjs'

const require = createRequire(import.meta.url)
const { chromium } = require('playwright')

const [base = 'http://localhost:5173', only = ''] = process.argv.slice(2)
const key = (await readFile(path.join(os.homedir(), '.sircode', 'local-key'), 'utf8')).trim()

const PHONE = 768
const SIZES = [
  [390, 844],
  [360, 740],
  [1440, 900],
  [1024, 700],
]
const SETTINGS = ['personalization', 'security', 'secrets', 'notifications', 'memory', 'browser', 'search', 'providers', 'voice', 'shortcuts', 'general', 'data']

const click = (selector) => (page) => page.locator(selector).locator('visible=true').first().click({ timeout: 4000 })
const button = (name) => (page) => page.getByRole('button', { name }).locator('visible=true').first().click({ timeout: 4000 })
/** It comes up on its own, a moment after the last key. */
const popup = (page) => page.getByRole('dialog').waitFor({ timeout: 5000 })
const phoneOnly = { phone: true }
const composer = (text) => (page) => page.getByLabel('Message', { exact: true }).fill(text)

// Each entry: name, address, steps to take there, and when it applies.
const SCREENS = [
  ['new chat', '/'],
  ['menu', '/c/long', [button('Open menu')], phoneOnly],
  ['menu, chat options', '/c/long', [button('Open menu'), button(/^Options for Move the billing/)], phoneOnly],
  ['rename chat', '/c/long', [button('Open menu'), button(/^Options for Move the billing/), click('[role=menuitem]:has-text("Rename")')], phoneOnly],
  ['move to project', '/c/long', [button('Open menu'), button(/^Options for Move the billing/), click('[role=menuitem]:has-text("Project")')], phoneOnly],
  ['delete chat', '/c/long', [button('Open menu'), button(/^Options for Move the billing/), click('[role=menuitem]:has-text("Delete")')], phoneOnly],
  ['chat', '/c/long'],
  ['chat, work shown', '/c/long', [click('button:has-text("Worked 9 steps")')]],
  ['chat, plan', '/c/long', [button(/^Open the plan/)]],
  ['chat, file preview', '/c/long', [click('button[title^="Enlarge"]')]],
  ['chat, edit message', '/c/long', [click('[aria-label="Edit message"]')]],
  ['chat, usage', '/c/long', [click('header [aria-haspopup=dialog]')]],
  ['usage report', '/c/long', [click('header [aria-haspopup=dialog]'), button(/What uses the most/)]],
  ['reply speed', '/c/long', [button(/tok\/s$/)]],
  ['permissions', '/c/long', [button(/^Tool permissions/)]],
  ['models menu', '/c/long', [click('button[title^="Layout Large"]')]],
  ['add menu', '/c/long', [button('Add to the message')], phoneOnly],
  ['effort', '/c/long', [button('Add to the message'), button(/^Thinking effort/)], phoneOnly],
  ['context', '/c/long', [button('Add to the message'), button(/^Context/)], phoneOnly],
  ['context, files', '/c/long', [button('Add to the message'), button(/^Context/), button(/^Files/)], phoneOnly],
  ['slash menu', '/c/long', [composer('/')]],
  ['mention menu', '/c/long', [composer('@')]],
  ['long draft', '/c/long', [composer('A line of text that is long enough to wrap on a phone.\n'.repeat(12))]],
  ['shell line', '/c/long', [composer('!git status')]],
  ['project memory', '/c/long', [composer('/memory'), (page) => page.keyboard.press('Enter')]],
  ['chat waits for approval', '/c/approval'],
  ['chat asks questions', '/c/questions'],
  ['chat asks for a secret', '/c/secret', [popup]],
  ['chat asks for a secret, wrong', '/c/secret', [popup, button('Add secret')]],
  ['chat asks for a secret, closed', '/c/secret', [popup, (page) => page.keyboard.press('Escape')]],
  ['chat waits for approval, secrets', '/c/approval-secret'],
  ['chat waits for a new tool', '/c/approval-tool'],
  ['chat waits for a changed tool', '/c/approval-tool-change'],
  ['chat waits for a tool changed too much to compare', '/c/approval-tool-big'],
  ['chat waits for an own tool', '/c/approval-own'],
  ['chat shows a plan', '/c/plan'],
  ['chat works, helpers and queue', '/c/busy'],
  ['chat works, draft', '/c/busy', [composer('One more thing')]],
  ['chat works, plan open', '/c/busy', [click('button:has-text("Plan1/3")')]],
  ['helper session', '/c/busy', [click('[aria-label="Subagents"] li:nth-child(2) button')]],
  ['helper waits for an own tool', '/c/busy', [click('[aria-label="Subagents"] li:last-child button')]],
  ['missing chat', '/c/none'],
  ['search', '/', [(page) => page.evaluate(() => window.dispatchEvent(new Event('sircode:open-search')))]],
  ['artifacts', '/artifacts'],
  ['plugins', '/plugins'],
  ['plugins, one', '/plugins', [click('main button:has(h3), button:has(h3), article button')], { optional: true }],
  ['plugins, commands', '/plugins?tab=commands'],
  ['new command', '/plugins?tab=commands', [button(/^New command|^Add command|^New$/)]],
  ['plugins, MCP servers', '/plugins?tab=mcp'],
  ['new MCP server', '/plugins?tab=mcp', [button(/^Add/)]],
  ['own tools', '/plugins?tab=own'],
  ['own tools of a project', '/plugins?tab=own', [(page) => page.getByRole('combobox', { name: 'Project' }).selectOption({ index: 1 })]],
  ['own tool, needs an OK', '/plugins?tab=own', [(page) => page.getByRole('combobox', { name: 'Project' }).selectOption({ index: 1 }), button('Review')]],
  ['own tool', '/plugins?tab=own', [button(/^shop-orders/)]],
  ['own tool, menu', '/plugins?tab=own', [button('More for shop-orders')]],
  ['own tool, test', '/plugins?tab=own', [button(/^shop-orders/), button(/^Test$/)]],
  ['own tool, missing secret', '/plugins?tab=own', [button('Add secret')]],
  ['edit own tool', '/plugins?tab=own', [button(/^shop-orders/), button('Edit')]],
  ['edit own program', '/plugins?tab=own', [button(/^monthly-report/), button('Edit')]],
  ['new own tool, wrong', '/plugins?tab=own', [button(/^New tool/), button('Save and test')]],
  ['scheduled', '/scheduled'],
  ['new scheduled task', '/scheduled', [button(/^New/)]],
  ['new rule', '/settings?tab=security', [button(/^(New|Add) (a )?rule/i)]],
  ['new secret', '/settings?tab=secrets', [button('Add secret')]],
  ['edit secret', '/settings?tab=secrets', [button('Edit MAIL')]],
  ['replace secret', '/settings?tab=secrets', [button('Replace the value of MAIL')]],
  ['delete secret', '/settings?tab=secrets', [button('Delete MAIL')]],
  ['remove all keys', '/settings?tab=providers', [button('Remove all keys')]],
  ['secret PIN', '/settings?tab=secrets', [button('Show OPENAI_API_KEY')]],
  ['secret shown', '/settings?tab=secrets', [button('Show OPENAI_API_KEY'), (page) => page.getByLabel('PIN', { exact: true }).fill('2468'), button('Continue')]],
  ['models', '/models'],
  ...SETTINGS.map((tab) => [`settings, ${tab}`, `/settings?tab=${tab}`]),
  ['new fact', '/settings?tab=memory', [button(/^(Add|New) (a )?fact/i)]],
  ['new note', '/settings?tab=memory', [button(/^(Add|New) (a )?note/i)]],
  ['projects', '/projects'],
  ['projects, options', '/projects', [button('Options for Shop front')]],
  ['new project', '/projects', [button(/^New project$/)]],
  ['new project, from Settings', '/settings?tab=general', [click('section:has(h2:text-is("Projects")) button:has-text("New project")')]],
  ['project', '/projects/shop'],
  ['project, archived', '/projects/shop', [button(/^Archived/)]],
  ['project, instructions', '/projects/shop?tab=instructions', [(page) => page.getByLabel('Project instructions').fill('Use TypeScript. Run the tests.')]],
  ['project, unsaved instructions', '/projects/shop?tab=instructions', [(page) => page.getByLabel('Project instructions').fill('Changed'), click('[role=tab]:has-text("Chats")')]],
  ['project, memory', '/projects/shop?tab=memory'],
  ['project, no folder', '/projects/notes?tab=memory'],
  ['project, secrets', '/projects/shop?tab=secrets'],
  ['project, edit', '/projects/shop', [button('Project options'), click('[role=menuitem]:has-text("Edit")')]],
  ['project, delete', '/projects/shop', [button('Project options'), click('[role=menuitem]:has-text("Delete")')]],
  ['project, no chats', '/projects/empty'],
  ['missing project', '/projects/none'],
  ['chat in a project', '/c/p1'],
  ['chat in a project, its menu', '/c/p1', [click('h1 button')], phoneOnly],
  ['new chat in a project', '/?project=shop'],
  ['new chat, project menu', '/?project=shop', [button(/^Project: Shop front/)]],
  ['menu, project options', '/c/long', [button('Open menu'), button('Options for Shop front')], phoneOnly],
  ['delete all chats', '/settings?tab=data', [button(/^Delete/)]],
]

/** Runs in the page; returns what does not fit. */
function inspect({ phone, minimum }) {
  const problems = []
  const wide = innerWidth
  const tall = innerHeight
  const say = (element, text) => {
    const name = (element.getAttribute('aria-label') || element.innerText || element.getAttribute('placeholder') || element.id || '').trim().replace(/\s+/g, ' ').slice(0, 50)
    problems.push(`${element.tagName.toLowerCase()} “${name}” ${text}`)
  }
  const mayScroll = 'pre, .table-wrap, .code-view, .katex-display, [role=tablist], [data-scroll-x]'
  const visible = (element) => element.checkVisibility({ opacityProperty: true, visibilityProperty: true })

  if (document.scrollingElement.scrollWidth > wide) problems.push(`the page is ${document.scrollingElement.scrollWidth} px wide`)
  for (const element of document.querySelectorAll('body *')) {
    if (element.scrollWidth <= element.clientWidth + 1 || !/auto|scroll/.test(getComputedStyle(element).overflowX)) continue
    if (visible(element) && !element.closest(mayScroll) && element.tagName !== 'TEXTAREA') say(element, `scrolls sideways (${element.scrollWidth} in ${element.clientWidth} px)`)
  }

  // Behind an open sheet or dialog nothing can be tapped.
  const layers = [...document.querySelectorAll('[aria-modal=true], [data-sheet]')].filter(visible)
  const top = layers.at(-1) ?? document
  const controls = [...top.querySelectorAll('button, a[href], input, select, textarea, summary, [role=switch], [role=slider], [role=tab], [tabindex="0"]')]
  for (const control of controls) {
    if (!visible(control) || control.type === 'file') continue
    const style = getComputedStyle(control)
    // A link or a chip inside a sentence is as tall as its line.
    if (style.display === 'inline' && control.parentElement.textContent.trim().length > control.textContent.trim().length) continue
    const target = control.matches('input[type=checkbox], input[type=radio]') ? (control.closest('label') ?? control) : control
    target.scrollIntoView({ block: 'center', inline: 'center' })
    const box = target.getBoundingClientRect()
    if (!box.width || !box.height) continue
    if (document.scrollingElement.scrollLeft) {
      say(control, 'pulls the page sideways')
      document.scrollingElement.scrollLeft = 0
    }
    const inScroller = target.closest(mayScroll)
    if (!inScroller && (box.left < -1 || box.right > wide + 1)) say(control, `is outside the screen (${Math.round(box.left)}–${Math.round(box.right)} of ${wide})`)
    if (box.height < tall && (box.top < -1 || box.bottom > tall + 1)) say(control, `is outside the screen (${Math.round(box.top)}–${Math.round(box.bottom)} of ${tall})`)
    if (!phone) continue
    if (box.width < minimum - 0.5 || box.height < minimum - 0.5) {
      // A small shape may still answer to taps around it.
      const [x, y] = [box.left + box.width / 2, box.top + box.height / 2]
      const reach = (stepX, stepY) => {
        let length = 0
        while (length < minimum && target.contains(document.elementFromPoint(x + stepX * length, y + stepY * length))) length++
        return length
      }
      const across = Math.max(box.width, reach(-1, 0) + reach(1, 0) - 1)
      const down = Math.max(box.height, reach(0, -1) + reach(0, 1) - 1)
      if (across < minimum - 1.5 || down < minimum - 1.5) say(control, `is ${Math.round(across)}×${Math.round(down)} px`)
    }
    if (control.matches('input:not([type=range], [type=checkbox], [type=radio]), select, textarea') && parseFloat(style.fontSize) < 16) say(control, `has ${style.fontSize} text`)
  }
  return problems
}

const LAYER = '[aria-modal=true], [data-sheet], [data-drawer]'

/** Opens a screen without loading the app again, by way of another page so that it starts fresh. */
async function visit(page, route) {
  // One layer at a time, as a person would; a layer that will not close is a failure.
  for (let presses = 0, open; (open = await page.locator(LAYER).count()); presses++) {
    if (presses === 6) {
      failures.push(`before ${route}: Escape does not close “${await page.locator(LAYER).last().getAttribute('aria-label')}”`)
      break
    }
    await page.keyboard.press('Escape')
    // On a busy computer the way out is slow: one press, then time to leave.
    await page.waitForFunction(([layer, before]) => document.querySelectorAll(layer).length < before, [LAYER, open], { timeout: 2500 }).catch(() => {})
  }
  // Unsaved text would ask before every way out.
  const undo = page.getByRole('button', { name: 'Undo changes' })
  if (await undo.count()) await undo.click()
  const [hop, heading] = route.startsWith('/artifacts') ? ['/models', 'Models'] : ['/artifacts', 'Artifacts']
  for (const next of [hop, route]) {
    await page.evaluate((to) => {
      history.pushState({ key: `${Math.random()}`, idx: history.length }, '', to)
      dispatchEvent(new PopStateEvent('popstate'))
    }, next)
    // The address changes at once, the page only when it is drawn.
    await page.getByRole('heading', { level: 1, name: heading, exact: true }).waitFor({ state: next === hop ? 'visible' : 'detached', timeout: 8000 })
  }
  // Drawn, and nothing more on its way: a late redraw would close what a step opens.
  await page.evaluate(
    () =>
      new Promise((done) => {
        let timer = setTimeout(done, 300)
        const seen = new MutationObserver(() => {
          clearTimeout(timer)
          timer = setTimeout(done, 300)
        })
        seen.observe(document.body, { subtree: true, childList: true })
        setTimeout(done, 3000)
      }),
  )
}

const browser = await chromium.launch()
const failures = []
let checked = 0

async function openApp([width, height], scheme) {
  const phone = width < PHONE
  const context = await browser.newContext({ viewport: { width, height }, colorScheme: scheme, reducedMotion: 'reduce', hasTouch: phone, isMobile: phone })
  const page = await context.newPage()
  await page.clock.setFixedTime(NOW)
  await page.addInitScript((value) => {
    localStorage.setItem('sircode.theme', 'system')
    sessionStorage.setItem('sircode.localKey', value)
  }, key)
  await page.addInitScript(installFixtures, { fixtures, live: liveReplies })
  await page.goto(base)
  await page.getByLabel('Message', { exact: true }).waitFor()
  return page
}

/** Swiping the menu, Escape, and the message box above an open keyboard. */
async function phoneBehaviour(size) {
  const page = await openApp(size, 'light')
  const say = (text) => failures.push(`phone @ ${size.join('×')}: ${text}`)
  const touch = await page.context().newCDPSession(page)
  const swipe = async (from, to, y) => {
    await touch.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: from, y }] })
    for (let step = 1; step <= 8; step++) await touch.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: from + ((to - from) * step) / 8, y }] })
    await touch.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
    await page.waitForTimeout(900)
  }
  const menuBecomes = (open) =>
    page.waitForFunction((want) => Boolean(document.querySelector('[data-drawer][aria-modal=true]')) === want, open, { timeout: 4000 }).then(() => true, () => false)
  await visit(page, '/c/approval')
  await swipe(120, 360, 330)
  if (!(await menuBecomes(true))) say('a swipe to the right does not open the menu')
  await swipe(280, 40, 330)
  if (!(await menuBecomes(false))) say('a swipe to the left does not close the menu')
  if (!(await page.locator('[data-drawer]').waitFor({ state: 'detached', timeout: 4000 }).then(() => true, () => false))) return say('a closed menu still covers the page')
  await page.getByRole('button', { name: 'Open menu' }).click()
  if (!(await menuBecomes(true))) say('the menu button does not open the menu')
  await page.keyboard.press('Escape')
  await page.waitForTimeout(900)
  if (!(await menuBecomes(false))) say('Escape does not close the menu')
  // A keyboard covers the lower part of the screen without resizing the page.
  const seen = Math.round(size[1] * 0.56)
  await page.evaluate((height) => {
    Object.defineProperty(visualViewport, 'height', { value: height })
    visualViewport.dispatchEvent(new Event('resize'))
  }, seen)
  await page.waitForTimeout(200)
  for (const name of ['Send', 'Stop', 'Allow', 'Message']) {
    const target = name === 'Message' ? page.getByLabel(name, { exact: true }) : page.getByRole('button', { name, exact: true })
    const box = (await target.count()) && (await target.boundingBox())
    if (box && box.y + box.height > seen) say(`${name} is under the keyboard`)
  }
  await page.context().close()
}

/** Letters typed one by one must all land in the field they are typed into. */
async function dialogTyping(size) {
  const page = await openApp(size, 'light')
  await visit(page, '/settings?tab=memory')
  await page.getByRole('button', { name: /^(Add|New) (a )?fact/i }).locator('visible=true').first().click()
  await page.waitForTimeout(500)
  for (const [label, word] of [['Fact topic', 'hello'], ['Fact value', 'world']]) {
    const field = page.getByLabel(label)
    await field.click()
    await page.keyboard.type(word, { delay: 80 })
    const got = await field.inputValue()
    if (got !== word) failures.push(`typing @ ${size.join('×')}: "${word}" became "${got}" in ${label}`)
  }
  await page.context().close()
}

/** Each size is shared by this many windows; a screen starts fresh in any of them. */
const WINDOWS = only ? 1 : 2

async function run([width, height], scheme, turn) {
  const phone = width < PHONE
  const page = await openApp([width, height], scheme)
  for (const [name, route, steps = [], when = {}] of SCREENS.filter((_, index) => index % WINDOWS === turn)) {
    if (!name.includes(only) || (when.phone && !phone)) continue
    const where = `${name} @ ${width}×${height} ${scheme}`
    try {
      await visit(page, route)
      for (const step of steps) {
        await step(page)
        await page.waitForTimeout(350)
      }
      checked++
      const look = () => page.evaluate(inspect, { phone, minimum: 44 })
      let problems = await look()
      // Something may still be sliding into place.
      for (let again = 0; problems.length && again < 8; again++) {
        await page.waitForTimeout(500)
        problems = await look()
      }
      for (const problem of new Set(problems)) failures.push(`${where}: ${problem}`)
    } catch (error) {
      if (!when.optional) failures.push(`${where}: ${String(error.message).split('\n').slice(0, 3).join(' ')}`)
    }
  }
  await page.context().close()
}

// The layout is the same in both themes, so the desktop is checked in one.
await Promise.all([
  ...SIZES.flatMap((size) => (size[0] < PHONE ? ['light', 'dark'] : ['light']).flatMap((scheme) => Array.from({ length: WINDOWS }, (_, turn) => run(size, scheme, turn)))),
  ...(only ? [] : SIZES.filter(([width]) => width < PHONE).map(phoneBehaviour)),
  ...(only && only !== 'typing' ? [] : [SIZES[0], SIZES.at(-1)].map(dialogTyping)),
])
await browser.close()
for (const failure of failures) console.log(failure)
console.log(failures.length ? `\n${failures.length} problems on ${checked} screens` : `${checked} screens fit`)
process.exit(failures.length ? 1 : 0)
