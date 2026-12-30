import { afterAll, expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'

import { formatSnapshot, runBrowserTool } from '../electron/browser-control.mjs'
import { sameOriginFetch } from '../electron/mcpConnect.mjs'
import { isOwnAddress, ownAddress } from '../electron/ownAddress.mjs'
import { createMask, formsOf } from '../electron/secretMask.mjs'
import { ALL_TOOLS } from '../src/worker/tools'
import { shortText, snapshotText, snippetText } from '../src/shared/tools/pages.mjs'

// No letters repeat, so neither end nor middle may be there.
const VALUE = 'k7Qp2Lx9Vb4Nt6Rz1Hw8Jd3Fy5Gm0Sc'.repeat(5)
const hide = createMask(() => formsOf({ name: 'K', value: VALUE })).text
const nothing = (text: string) => {
  for (let at = 0; at + 6 <= VALUE.length; at++) expect(text).not.toContain(VALUE.slice(at, at + 6))
  expect(text).toContain('[secret K]')
}
const drop = ownAddress('http://localhost:5173')
afterAll(() => void drop())

test('a page snapshot hides a long value before it shortens it', () => {
  const item = { selector: '#key', tag: 'input', text: `Key ${VALUE}`, value: VALUE, x: 1, y: 2, width: 3, height: 4 }
  const page = { title: 'T', url: 'https://example.com/', viewport: { width: 1, height: 1 }, scroll: { x: 0, y: 0 }, headings: [`h1: ${'x'.repeat(60)} ${VALUE}`], items: [item], truncated: false }
  nothing(snapshotText(page, hide))
  nothing(formatSnapshot({ title: 'T', url: 'u', headings: [`h1: ${VALUE}`], elements: [{ ref: '@q1', tag: 'input', name: `Key ${VALUE}`, value: VALUE, href: `https://example.com/${VALUE}` }], text: `${'y'.repeat(23_950)}${VALUE}` }, hide))
  nothing(shortText(`${'z'.repeat(480)}${VALUE}`, 500, hide))
  expect(snapshotText({ ...page, headings: ['h1: Hello'], items: [{ ...item, text: 'a'.repeat(200), value: '' }] }, hide)).toContain(`“${'a'.repeat(100)}”`)
})

test('a hit in a page is shown without the value around it', () => {
  nothing(snippetText({ before: `token ${VALUE} `, hit: 'found', after: ' here' }, hide))
  nothing(snippetText({ before: `t ${VALUE.slice(0, 70)}`, hit: VALUE.slice(70, 80), after: VALUE.slice(80) }, hide))
  expect(snippetText({ before: `${'a '.repeat(99)}see `, hit: 'found', after: ` here${' b'.repeat(99)}` }, hide)).toContain('see found here')
})

test('the browser extension does not use the tab that has the app itself', async () => {
  const sent: string[] = []
  const tabs = [{ id: 1, active: true, url: 'http://localhost:5173/chat' }, { id: 2, active: false, url: 'https://example.com/' }]
  const bridge = {
    async command(name: string) {
      sent.push(name)
      return name === 'tabs' ? { tabs } : { tab: tabs[1], found: true, text: 'fine' }
    },
  }
  const run = (name: string, input: object) => runBrowserTool(name, input, hide, bridge).then(({ output }: { output: string }) => output, (error: Error) => error.message)
  for (const [name, input] of [['click', { ref: '@q1' }], ['eval', { code: '1' }], ['text', { tab_id: 1 }], ['navigate', { url: 'http://127.0.0.1:5173/' }], ['navigate', { url: 'localhost:5173' }], ['tabs', { action: 'open', url: 'http://[::1]:5173' }]] as const) {
    expect([name, await run(name, input)]).toEqual([name, expect.stringContaining("Sir Code's own address")])
  }
  expect(sent.every((name) => name === 'tabs')).toBe(true)
  expect(await run('text', { tab_id: 2 })).toBe('fine')
})

test('an MCP server over HTTP cannot be the app itself', async () => {
  expect(await sameOriginFetch('http://localhost:5173/mcp', {}).catch((error: Error) => error.message)).toContain("Sir Code's own address")
})

test('only the app’s own port on this computer counts', () => {
  for (const address of ['http://localhost:5173/x', 'ws://127.0.0.1:5173', 'view-source:http://localhost:5173/', 'blob:http://localhost:5173/abc']) expect([address, isOwnAddress(address)]).toEqual([address, true])
  for (const address of ['http://localhost:3000', 'http://example.com:5173', 'about:blank', 'data:text/html,x', 'nonsense', undefined]) expect([address, isOwnAddress(address)]).toEqual([address, false])
})

test('a browser may look at a preview, a request may not', () => {
  const away = ownAddress(4999, { pages: '/preview/tok/' })
  const page = 'http://127.0.0.1:4999/preview/tok/home/me/a.html'
  expect([isOwnAddress(page), isOwnAddress(page, { look: true })]).toEqual([true, false])
  for (const address of ['http://127.0.0.1:4999/', 'http://127.0.0.1:4999/preview/other/a', 'http://127.0.0.1:4999/preview/tok/../../x', 'http://127.0.0.1:4999/preview/tok/%2e%2e/%2e%2e/x', 'http://localhost:5173/preview/tok/a']) expect([address, isOwnAddress(address, { look: true })]).toEqual([address, true])
  away()
})

test('no guide or tool sends the agent to an address of the app itself', () => {
  const said = [JSON.stringify(ALL_TOOLS), ...['toolGuide.ts', 'skills/sirCode.ts', 'skills/code.ts', 'skills/app.ts'].map((file) => readFileSync(new URL(`../src/worker/${file}`, import.meta.url), 'utf8'))].join('\n')
  expect(said).toContain('localhost:3000')
  expect(said).not.toMatch(/(?:localhost|127\.0\.0\.1):(?:5173|4319)/)
})
