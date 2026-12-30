import { expect, test } from 'bun:test'

import { chatModelIds, consoleUrl, expiresSoon, readDevice, readPoll } from '../src/worker/opencodeAccount'

const SERVER = 'https://opencode.ai/console'
const device = { device_code: 'secret', user_code: 'ABCD-EFGH', verification_uri_complete: '/console/device?user_code=ABCD-EFGH&client_id=sir-code', expires_in: 600, interval: 5 }

test('the page to approve on is resolved against the console', () => {
  expect(readDevice(SERVER, device)).toEqual({
    deviceCode: 'secret',
    userCode: 'ABCD-EFGH',
    url: 'https://opencode.ai/console/device?user_code=ABCD-EFGH&client_id=sir-code',
    expiresIn: 600,
    interval: 5,
  })
})

test('an answer that would open another site is refused', () => {
  expect(readDevice(SERVER, { ...device, verification_uri_complete: 'https://evil.example/device' })).toBeNull()
  expect(readDevice(SERVER, { ...device, verification_uri_complete: 'javascript:alert(1)' })).toBeNull()
  expect(readDevice(SERVER, { ...device, device_code: undefined })).toBeNull()
  expect(readDevice(SERVER, null)).toBeNull()
})

test('polling outcomes', () => {
  expect(readPoll({ error: 'authorization_pending' }, 0)).toEqual({ status: 'pending' })
  expect(readPoll({ error: 'slow_down' }, 0)).toEqual({ status: 'slow_down' })
  expect(readPoll({ error: 'access_denied' }, 0)).toEqual({ status: 'denied' })
  expect(readPoll({ error: 'expired_token' }, 0)).toEqual({ status: 'expired' })
  expect(readPoll({ error: 'invalid_grant' }, 0)).toEqual({ status: 'expired' })
  expect(readPoll({ access_token: 'a', refresh_token: 'r', expires_in: 60, org_id: 'o' }, 1_000)).toEqual({
    status: 'approved',
    token: { access: 'a', refresh: 'r', expiresAt: 61_000, orgId: 'o' },
  })
  // Anything unknown is an error, never a silent wait.
  expect(readPoll({}, 0)).toEqual({ status: 'error' })
})

test('tokens are renewed before they run out', () => {
  expect(expiresSoon(1_000_000, 0)).toBe(false)
  expect(expiresSoon(1_000_000, 950_000)).toBe(true)
})

test('only models that chat are offered', () => {
  const data = [
    { id: 'b', type: 'chat', api: { 'chat-completions': {} } },
    // Speaks another API; OpenCode translates.
    { id: 'a', type: 'chat', api: { messages: {} } },
    { id: 'embed', type: 'embedding', api: {} },
    { id: 'jev', type: 'decision' },
    { type: 'chat' },
  ]
  expect(chatModelIds({ data })).toEqual(['a', 'b'])
  expect(chatModelIds(null)).toEqual([])
})

test('the console address can only be changed to a safe one', () => {
  expect(consoleUrl(undefined)).toBe(SERVER)
  expect(consoleUrl('http://127.0.0.1:9000/console/')).toBe('http://127.0.0.1:9000/console')
  expect(consoleUrl('http://example.com')).toBe(SERVER)
})
