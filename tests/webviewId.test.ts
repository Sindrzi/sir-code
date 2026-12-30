// When the app learns the number of a page in the browser.
import { expect, test } from 'bun:test'

import { askForId } from '../src/app/lib/webviewId'

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))
/** A webview that has its number from the given question on. */
const webview = (from: number, id = 7) => {
  const page = { asked: 0, ask: () => (++page.asked >= from ? id : null) }
  return page
}

test('a page that has its number is told at once, and only once', async () => {
  const page = webview(1)
  const told: number[] = []
  askForId(page.ask, (id) => told.push(id), 1)
  expect(told).toEqual([7])
  await wait(20)
  expect([told, page.asked]).toEqual([[7], 1])
})

test('one that gets it a moment later is asked again, until it has it', async () => {
  const page = webview(3)
  const told: number[] = []
  askForId(page.ask, (id) => told.push(id), 1)
  expect(told).toEqual([])
  await wait(40)
  expect([told, page.asked]).toEqual([[7], 3])
})

test('nobody asks any more once it is stopped, or after a while', async () => {
  const gone = webview(3)
  const told: number[] = []
  askForId(gone.ask, (id) => told.push(id), 1)()
  const never = webview(Infinity)
  askForId(never.ask, (id) => told.push(id), 1, 4)
  await wait(40)
  expect([told, gone.asked, never.asked]).toEqual([[], 1, 4])
})
