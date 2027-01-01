import { expect, test } from 'bun:test'

import { RefusedAddress, createOutbound, refusal } from '../src/worker/cloud/outbound'

const own = ['cloud.sir-code.dev']

test('only the public web can be asked', () => {
  for (const url of [
    'http://localhost/', 'http://a.localhost/', 'http://127.0.0.1/', 'http://2130706433/', 'http://0x7f.1/', 'http://0/', 'http://10.1.2.3/', 'http://172.16.0.1/', 'http://172.31.9.9/',
    'http://192.168.1.1/', 'http://169.254.169.254/latest/meta-data', 'http://100.64.0.1/', 'http://224.0.0.1/', 'http://255.255.255.255/', 'http://[::1]/', 'http://[::]/', 'http://[fe80::1]/', 'http://[fd00::1]/',
    'http://[::ffff:127.0.0.1]/', 'http://[::ffff:8.8.8.8]/', 'http://[64:ff9b::a00:1]/', 'http://[2002:a00:1::]/', 'http://metadata.google.internal/', 'http://printer.local/', 'http://router/', 'http://localhost./',
    'https://cloud.sir-code.dev/api/x', 'https://CLOUD.sir-code.dev./x', 'https://x.cloud.sir-code.dev/', 'https://example.com:8080/', 'http://example.com:22/', 'https://ann:secret@example.com/', 'https://ann@example.com/', 'ftp://example.com/', 'file:///etc/passwd', 'nonsense',
  ]) expect([url, refusal(url, { own })]).toEqual([url, expect.any(String)])
  for (const url of ['https://example.com/', 'http://example.com/', 'http://example.com:443/', 'https://8.8.8.8/', 'http://172.32.0.1/', 'https://[2606:4700::1111]/', 'https://sir-code.dev/', 'https://internal.example.com/']) expect([url, refusal(url, { own })]).toEqual([url, null])
  expect(refusal('http://example.com/v1', { secure: true })).toContain('https://')
  expect(refusal('https://example.com/v1', { secure: true })).toBeNull()
})

/** Answers from a table of pages, and keeps what it was asked. */
function web(pages: Record<string, () => Response>, before?: () => void) {
  const asked: { url: string; method: string; headers: Record<string, string>; body: unknown }[] = []
  const go = createOutbound({
    own: () => own,
    before,
    send: async (url, init) => {
      expect(init?.redirect).toBe('manual')
      asked.push({ url: String(url), method: init?.method ?? 'GET', headers: Object.fromEntries(new Headers(init?.headers)), body: init?.body })
      return pages[String(url)]!()
    },
  })
  return { go, asked }
}
const to = (location: string, status = 302) => () => new Response(null, { status, headers: { location } })

test('a public page cannot lead to a refused address', async () => {
  for (const target of ['http://169.254.169.254/', 'http://localhost/', 'https://cloud.sir-code.dev/', 'https://a:b@example.com/', 'https://example.com:8443/', 'file:///etc/passwd']) {
    const { go, asked } = web({ 'https://example.com/': to(target) })
    await expect(go('https://example.com/')).rejects.toBeInstanceOf(RefusedAddress)
    expect(asked.length).toBe(1)
  }
})

test('keys stay with the origin they were for', async () => {
  const { go, asked } = web({ 'https://example.com/a': to('/b', 307), 'https://example.com/b': to('https://other.example.org/c', 307), 'https://other.example.org/c': () => new Response('ok') })
  const response = await go('https://example.com/a', { method: 'POST', body: '{}', headers: { authorization: 'Bearer k', cookie: 'a=1', 'x-api-key': 'k', 'content-type': 'application/json' } })
  expect(await response.text()).toBe('ok')
  expect(asked[1]!.headers.authorization).toBe('Bearer k')
  expect(asked[2]!.headers).toEqual({ 'content-type': 'application/json' })
  expect(asked[2]).toMatchObject({ method: 'POST', body: '{}' })
})

test('a moved form is asked for with GET, and a loop ends', async () => {
  const { go, asked } = web({ 'https://example.com/a': to('/b', 303), 'https://example.com/b': () => new Response('ok'), 'https://example.com/loop': to('/loop') })
  await go('https://example.com/a', { method: 'POST', body: 'x', headers: { 'content-type': 'text/plain' } })
  expect(asked[1]).toEqual({ url: 'https://example.com/b', method: 'GET', headers: {}, body: undefined })
  await expect(go('https://example.com/loop')).rejects.toThrow('too many times')
  expect((await go('https://example.com/loop', { redirect: 'manual' })).status).toBe(302)
})

test('each hop is paid for', async () => {
  let left = 2
  const { go } = web({ 'https://example.com/a': to('/b'), 'https://example.com/b': to('/c'), 'https://example.com/c': () => new Response('ok') }, () => {
    if (!left--) throw new Error('spent')
  })
  await expect(go('https://example.com/a')).rejects.toThrow('spent')
})
