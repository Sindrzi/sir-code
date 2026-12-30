import { describe, expect, test } from 'bun:test'
import { AI_PROVIDERS, DEFAULT_MODEL, SUMMARY_MODEL, MODELS, OPENCODE_GO_API_URL, normalizeProviderId } from '../src/shared/config'

describe('built-in models', () => {
  test('lists DeepSeek first, the free SubQ Savant model and no Beam Free', () => {
    expect(MODELS.map((m) => m.id)).toEqual(['deepseek-v4.1-flash', 'subq-savant-1.4-free', 'glm-5.3', 'glm-5.3-flash'])
  })
  test('defaults to DeepSeek V4.1 Flash', () => {
    expect(DEFAULT_MODEL).toBe('deepseek-v4.1-flash')
  })
  test('chat summaries use a model the API actually offers', () => {
    expect(MODELS.map((m) => m.id) as string[]).toContain(SUMMARY_MODEL)
  })
  test('the built-in API is OpenCode Go', () => {
    expect(OPENCODE_GO_API_URL).toBe('https://opencode.ai/zen/go/v1')
  })
})

describe('providers', () => {
  test('Freebuff is not offered', () => {
    expect(AI_PROVIDERS.some((p) => (p.id as string) === 'freebuff')).toBe(false)
  })
  test('unknown or legacy provider ids read as custom', () => {
    expect(normalizeProviderId('freebuff')).toBe('custom')
    expect(normalizeProviderId(42)).toBe('custom')
    expect(normalizeProviderId('openrouter')).toBe('openrouter')
  })
})
