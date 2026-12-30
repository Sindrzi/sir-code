import { expect, test } from 'bun:test'
import { needsApproval } from '../src/shared/config'

test('reading a page with http_request asks nothing', () => {
  expect(needsApproval('http_request', { url: 'https://x' })).toBe(false)
  expect(needsApproval('http_request', { method: 'get' })).toBe(false)
  expect(needsApproval('http_request', { method: 'HEAD' })).toBe(false)
  expect(needsApproval('http_request', null)).toBe(false)
  expect(needsApproval('http_request', '{"url":"https://x","method":"GET"}')).toBe(false)
  expect(needsApproval('http_request', '{"method":"DELETE"}')).toBe(true)
})
test('a request that can change something still asks', () => {
  expect(needsApproval('http_request', { method: 'POST' })).toBe(true)
})
test('other tools keep their own rule', () => {
  expect(needsApproval('run_command', {})).toBe(true)
  expect(needsApproval('read_file', {})).toBe(false)
})
