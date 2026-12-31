import { expect, test } from 'bun:test'

// @ts-expect-error plain ESM module of the desktop app
import { createPageNotices } from '../electron/pageNotices.mjs'

const make = () => {
  const sent: any[] = []
  let time = 0
  const notices = createPageNotices({ send: (notice: unknown) => (sent.push(notice), true), agents: (id: number) => id === 9, now: () => time })
  return { sent, notices, later: () => (time += 20_000) }
}
const page = (id: number, session = {}) => ({ id, session })

test('a site asks once, and its notifications show only after a yes', async () => {
  const { sent, notices, later } = make()
  const one = page(1)
  expect(notices.show(one, 'https://a.test', { n: 1, title: 'early' })).toBe(false)
  const both = [notices.request(one, 'https://a.test'), notices.request(one, 'https://a.test')]
  expect(sent).toHaveLength(1)
  expect(sent[0].text).toBe('a.test wants to show notifications.')
  notices.answer(sent[0].key, true)
  expect(await Promise.all(both)).toEqual(['granted', 'granted'])
  expect(notices.show(one, 'https://a.test', { n: 2, title: 'Done', body: 'x'.repeat(900) })).toBe(true)
  expect(sent[1]).toMatchObject({ kind: 'note', page: 1, n: 2, host: 'a.test', title: 'Done' })
  expect(sent[1].body).toHaveLength(500)
  for (let i = 0; i < 6; i++) notices.show(one, 'https://a.test', { title: 'again' })
  expect(sent.filter((notice) => notice.kind === 'note')).toHaveLength(5)
  later()
  expect(notices.show(one, 'https://a.test', { title: 'again' })).toBe(true)
  // Another profile, such as a private tab, has not been asked.
  expect(notices.state(page(2), 'https://a.test')).toBe('default')
})

test('an agent’s page is refused, and a closed page waits for nothing', async () => {
  const { sent, notices } = make()
  expect(await notices.request(page(9), 'https://a.test')).toBe('denied')
  expect(sent).toEqual([])
  const asked = notices.ask('a.test wants to know your location.', 3)
  notices.drop(3)
  expect(await asked).toBe(false)
  expect(sent.at(-1)).toEqual({ kind: 'gone', page: 3 })
})
