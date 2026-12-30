// What a refusal of a provider becomes for the person, for each kind of key:
// the built-in one, their own, a sign-in with OpenCode and one with ChatGPT.
import { afterEach, beforeEach, expect, test } from 'bun:test'

import { complete, resolveModel, type ModelTarget } from '../src/worker/ai'
import { chatgptError } from '../src/worker/chatgpt'
import { ensureSchema } from '../src/worker/db'
import type { Env } from '../src/worker/env'
import { memoryD1 } from './d1'
import { DEV, ZEN } from './modelFixture'

const KEY = 'made-up-key-0001'
const OLD_CREDITS = 'This app is out of API credits.'
const OLD_PAUSED = 'The API key is paused or disabled.'
let answer: () => Response
let server: ReturnType<typeof Bun.serve>
let env: Env
beforeEach(async () => {
  server = Bun.serve({
    port: 0,
    fetch: (request) => {
      const { pathname } = new URL(request.url)
      if (pathname === '/api.json') return Response.json(DEV)
      return request.method === 'GET' ? Response.json(ZEN) : answer()
    },
  })
  const db = memoryD1()
  await ensureSchema(db)
  const origin = `http://127.0.0.1:${server.port}`
  env = { DB: db, OPENAI_API_KEY: KEY, OPENAI_BASE_URL: `${origin}/v1`, MODELS_CATALOG_URL: `${origin}/api.json`, OPENCODE_CONSOLE_URL: `${origin}/console` } as Env
  const add = (id: string, name: string, provider: string, path: string, account = '') =>
    db
      .prepare(`INSERT INTO ai_connections (id, owner_sub, name, kind, provider, base_url, api_key, models, key_hint, account, created_at, models_at) VALUES (?, 'me', ?, 'chat', ?, ?, ?, '["big-pickle","kimi-k3"]', '', ?, 1, 1)`)
      .bind(id, name, provider, origin + path, account ? '' : KEY, account)
      .run()
  await add('zen', 'OpenCode pay-as-you-go', 'opencode-zen', '/inference/openai/v1')
  await add('go', 'OpenCode Go', 'opencode', '/inference/go/openai/v1')
  await add('own', 'My OpenRouter', 'openrouter', '/v1')
  await add('signed', 'OpenCode', 'opencode', '/inference/openai/v1', 'opencode')
  await db.prepare(`INSERT INTO opencode_accounts (owner_sub, access_token, refresh_token, expires_at, updated_at) VALUES ('me', ?, 'r', ?, 1)`).bind(KEY, Date.now() + 3_600_000).run()
})
afterEach(() => server.stop(true))

const says = (status: number, body: unknown) => (answer = () => (typeof body === 'string' ? new Response(body, { status }) : Response.json(body, { status })))
async function errorOf(id: string) {
  const model = (await resolveModel(env, 'me', id)) as ModelTarget
  try {
    for await (const _ of complete(env, { model, messages: [{ role: 'user', content: 'Hi' }] }));
  } catch (error) {
    return error as { code: string; message: string }
  }
  throw new Error('It did not fail.')
}
const OWN = { 'p:zen/kimi-k3': 'OpenCode pay-as-you-go', 'p:go/kimi-k3': 'OpenCode Go', 'p:own/kimi-k3': 'My OpenRouter', 'p:signed/kimi-k3': 'OpenCode' }

test('an empty balance is that of the provider the person pays', async () => {
  says(402, { error: { message: 'Insufficient balance' } })
  for (const [id, name] of Object.entries(OWN)) {
    const { code, message } = await errorOf(id)
    expect([id, code, message]).toEqual([id, 'no_credits', `Your balance at ${name} is empty or too low. Add credit there, or choose another model.`])
  }
  expect(await errorOf('glm-5.3')).toMatchObject({ code: 'no_credits', message: OLD_CREDITS })
})

test('a refusal has the reason of the provider, whatever its shape', async () => {
  for (const body of [{ error: { message: 'Not in your country.' } }, { error: 'Not in your country.' }, { message: 'Not in your\n country.' }, { detail: 'Not in your country.' }]) {
    says(403, body)
    for (const [id, name] of Object.entries(OWN)) expect((await errorOf(id)).message).toBe(`${name} refused this request: Not in your country.`)
    expect((await errorOf('glm-5.3')).message).toBe('The built-in API refused this request: Not in your country.')
  }
  says(403, '<html>')
  expect((await errorOf('p:own/kimi-k3')).message).toBe('My OpenRouter refused this request and gave no reason. Try another model, or check the key at the provider.')
})

test('a key is called paused or disabled only when the provider says so', async () => {
  for (const error of [{ message: 'This API key is disabled.' }, { message: 'Your key has been paused' }, { code: 'key_disabled' }]) {
    says(403, { error })
    for (const id of ['p:own/kimi-k3', 'glm-5.3']) expect(await errorOf(id)).toMatchObject({ code: 'key_disabled', message: OLD_PAUSED })
  }
  for (const message of ['Image input for this key is disabled.', 'The key is not disabled, the region is blocked.', 'Your organization paused this model.', 'This API key is disabled for image models.', 'This key is disabled, because a payment failed.']) {
    says(403, { error: { message } })
    expect((await errorOf('p:own/kimi-k3')).message).toContain(message)
  }
})

test('no key or token is in a reason', async () => {
  const jwt = 'eyJhbGciOiJub25lIn0.eyJzdWIiOiJtYWRlLXVwIn0.c2lnbmF0dXJl'
  for (const secret of [KEY, 'sk-proj-made_up-1234567890', 'oc_sk_1a2b3c4d5e6f_madeup', 'sk-or-v1-0123456789abcdef', 'gsk_madeup1234567890', jwt, 'a1b2c3d4e5f6a7b8c9d0e1f2a3b4c5d6']) {
    for (const status of [400, 403]) {
      says(status, { error: { message: `Key ${secret} may not do this.` } })
      const { message } = await errorOf('p:own/kimi-k3')
      expect(message).toContain('Key ••• may not do this.')
      expect(message).not.toContain(secret.slice(0, 12))
    }
  }
  // Cut off in the middle, a key would no longer look like one.
  says(403, { error: { message: `${'word '.repeat(30)}${KEY}` } })
  expect((await errorOf('p:own/kimi-k3')).message).not.toContain('made-up')
  // The model that was asked stays.
  says(403, { error: { message: 'kimi-k3 is gated at 127.0.0.1.' } })
  expect((await errorOf('p:own/kimi-k3')).message).toContain('kimi-k3 is gated at 127.0.0.1.')
})

test('a free OpenCode model that refuses other apps says so', async () => {
  says(403, { error: { message: 'Free models need the OpenCode client.' } })
  for (const id of ['p:zen/big-pickle', 'p:signed/big-pickle']) {
    const { code, message } = await errorOf(id)
    expect([code, message]).toEqual(['model_not_allowed', "Big Pickle works only in OpenCode's own apps. Choose another model. OpenCode said: Free models need the OpenCode client."])
  }
  // Go serves its free models to other apps, and a paid one is refused for another reason.
  for (const id of ['p:go/big-pickle', 'p:zen/kimi-k3']) expect((await errorOf(id)).message).not.toContain('own apps')
  says(403, '')
  expect((await errorOf('p:zen/big-pickle')).message).toBe("Big Pickle works only in OpenCode's own apps. Choose another model.")
  for (const reason of ['Not in your country.', 'OpenCode is not available in your region.']) {
    says(403, { error: { message: reason } })
    expect((await errorOf('p:zen/big-pickle')).message).toBe(`OpenCode pay-as-you-go refused this request: ${reason}`)
  }
  says(403, { error: { message: 'This API key is disabled.' } })
  expect((await errorOf('p:zen/big-pickle')).message).toBe(OLD_PAUSED)
})

test('a ChatGPT sign-in is never told about credits or a key of the app', () => {
  for (const status of [402, 403]) {
    const { message } = chatgptError(status, { message: 'Token sk-proj-made_up-1234567890 is blocked' })
    expect([OLD_CREDITS, OLD_PAUSED]).not.toContain(message)
    expect(message).not.toContain('sk-proj')
  }
  expect(chatgptError(403, { message: 'Workspace policy' }).message).toBe('OpenAI refused this ChatGPT account: Workspace policy')
})
