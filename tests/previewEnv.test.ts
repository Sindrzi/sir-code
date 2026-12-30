import { afterAll, expect, test } from 'bun:test'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'

// @ts-expect-error a plain build script
import { openPreview } from '../scripts/previewEnv.mjs'

const folder = mkdtempSync(path.join(tmpdir(), 'sircode-preview-'))
afterAll(() => rmSync(folder, { recursive: true, force: true }))

test('a preview gets the local key and the model key from .env, not from the shell', () => {
  writeFileSync(path.join(folder, '.env'), 'OPENAI_API_KEY="from-file"\nUNRELATED=1\n')
  const env: Record<string, string> = { PATH: '/bin', OPENAI_API_KEY: 'meant-for-another-program', OPENAI_BASE_URL: 'https://elsewhere.test' }
  openPreview('a'.repeat(64), folder, env)
  expect(env).toEqual({ PATH: '/bin', OPENAI_API_KEY: 'from-file', SIRCODE_LOCAL_KEY: 'a'.repeat(64), CLOUDFLARE_INCLUDE_PROCESS_ENV: 'true' })
})
