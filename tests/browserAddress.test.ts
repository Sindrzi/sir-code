import { describe, expect, test } from 'bun:test'

import { addressToUrl, BROWSER_START } from '../src/app/lib/browserAddress'

describe('addressToUrl', () => {
  test('empty goes to the start page', () => {
    expect(addressToUrl('  ')).toBe(BROWSER_START)
  })
  test('a bare domain gets https', () => {
    expect(addressToUrl('example.com')).toBe('https://example.com')
    expect(addressToUrl('docs.github.com/en')).toBe('https://docs.github.com/en')
  })
  test('a full URL and other schemes stay as typed', () => {
    expect(addressToUrl('http://example.com/a?b=1')).toBe('http://example.com/a?b=1')
    expect(addressToUrl('about:blank')).toBe('about:blank')
  })
  test('localhost and loopback get http', () => {
    expect(addressToUrl('localhost:5173')).toBe('http://localhost:5173')
    expect(addressToUrl('127.0.0.1:8080/x')).toBe('http://127.0.0.1:8080/x')
  })
  test('words become a search', () => {
    expect(addressToUrl('openai cookbook tool calling')).toBe('https://www.google.com/search?q=openai%20cookbook%20tool%20calling')
    expect(addressToUrl('typescript')).toBe('https://www.google.com/search?q=typescript')
  })
  test('a sentence with a dot in it is still a search', () => {
    expect(addressToUrl('what is node.js')).toBe('https://www.google.com/search?q=what%20is%20node.js')
  })
})
