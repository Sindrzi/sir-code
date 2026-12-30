// Cloudflare Workers AI and the OCR APIs, over the real routes and the real
// file service, with a stand-in for the providers.
import { afterAll, beforeAll, beforeEach, expect, test } from 'bun:test'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { Hono } from 'hono'
import sharp from 'sharp'

// @ts-expect-error plain ESM module of the desktop service
import { startAgentService } from '../electron/agent-service.mjs'
import { connectionsFor, runApiTool } from '../src/worker/apiTools'
import { ensureSchema } from '../src/worker/db'
import type { AppContext, Env } from '../src/worker/env'
import { providers } from '../src/worker/routes/providers'
import { ALL_TOOLS, runTool } from '../src/worker/tools'
import { memoryD1 } from './d1'
import { TEST_KEY } from './localKeyFixture'

const dir = realpathSync(mkdtempSync(path.join(tmpdir(), 'sircode-cf-')))
const root = path.join(dir, 'repo')
let service: { port: number; close(): Promise<void> }
let stand: ReturnType<typeof Bun.serve>
let env: Env
let db: ReturnType<typeof memoryD1>
let png: Buffer
type Seen = { path: string; headers: Headers; json?: any; form?: FormData }
let seen: Seen[] = []
let answer: (seen: Seen) => Response | undefined = () => undefined

beforeAll(async () => {
  mkdirSync(root, { recursive: true })
  png = await sharp({ create: { width: 900, height: 600, channels: 3, background: '#336699' } }).png().toBuffer()
  writeFileSync(path.join(root, 'ref.png'), png)
  writeFileSync(path.join(root, 'doc.pdf'), '%PDF-1.4 stand-in')
  service = await startAgentService({ key: TEST_KEY, root, port: 0, home: path.join(dir, 'home'), host: { preview: async () => true } })
  stand = Bun.serve({
    port: 0,
    async fetch(request) {
      const url = new URL(request.url)
      const type = request.headers.get('content-type') ?? ''
      const entry: Seen = { path: url.pathname + url.search, headers: request.headers }
      if (type.includes('application/json')) entry.json = await request.json()
      else if (type.includes('multipart/form-data')) entry.form = await request.formData()
      seen.push(entry)
      return answer(entry) ?? new Response('no', { status: 404 })
    },
  })
})
afterAll(async () => {
  stand.stop(true)
  await service.close()
  rmSync(dir, { recursive: true, force: true })
})
beforeEach(async () => {
  seen = []
  db = memoryD1()
  await ensureSchema(db)
  env = { SIRCODE_FILES_URL: `http://127.0.0.1:${service.port}`, SIRCODE_LOCAL_KEY: TEST_KEY, DB: db } as unknown as Env
  answer = () => undefined
})

const at = () => `http://127.0.0.1:${stand.port}`
const cfBase = () => `${at()}/client/v4/accounts/acc/ai/v1`
const models = { success: true, result: [{ name: '@cf/meta/llama-9', task: { name: 'Text Generation' } }] }

async function connect(body: object) {
  const hono = new Hono<AppContext>()
  hono.use('*', async (c, next) => {
    c.set('db', db)
    c.set('user', { sub: 'me' } as never)
    await next()
  })
  hono.route('/providers', providers)
  const response = await hono.request('/providers', { method: 'POST', body: JSON.stringify(body), headers: { 'content-type': 'application/json' } }, env)
  return { status: response.status, body: (await response.json()) as any }
}
const cloudflare = () => {
  answer = (entry) => (entry.path.includes('/ai/models/search') ? Response.json(models) : undefined)
  return connect({ provider: 'cloudflare', apiKey: 'token', baseUrl: cfBase(), kind: 'image' })
}
const run = (name: string, input: object) => runApiTool(env, 'me', name, input, root) as Promise<{ output?: string; error?: string }>
const picture = () => png.toString('base64')

test('a Cloudflare connection is one for replies, listed from its model search', async () => {
  const { status, body } = await cloudflare()
  expect(status).toBe(200)
  expect(body.connection).toMatchObject({ provider: 'cloudflare', kind: 'chat', models: ['@cf/meta/llama-9'] })
  expect(seen.at(-1)!.path).toContain('/client/v4/accounts/acc/ai/models/search?')
  expect(seen.at(-1)!.headers.get('authorization')).toBe('Bearer token')
})

test('the account id must be filled in', async () => {
  const { status, body } = await connect({ provider: 'cloudflare', apiKey: 'token' })
  expect(status).toBe(400)
  expect(body.error).toContain('Account ID')
})

test('a picture from Cloudflare takes the settings that were given, and no others', async () => {
  await cloudflare()
  answer = () => Response.json({ success: true, result: { image: picture() } })
  const made = await run('generate_image', { prompt: 'a fox', steps: 6 })
  expect(made.error).toBeUndefined()
  expect(seen.at(-1)!.path).toBe('/client/v4/accounts/acc/ai/run/@cf/black-forest-labs/flux-1-schnell')
  expect(seen.at(-1)!.json).toEqual({ prompt: 'a fox', steps: 6 })
  expect(made.output).toContain('flux-1-schnell')

  await run('generate_image', { prompt: 'a fox', model: '@cf/leonardo/phoenix-1.0', steps: 20, guidance: 3, seed: 7, width: 640, height: 480, negative_prompt: 'fog', extra: { num_images: 1, nested: { a: 1 } } })
  expect(seen.at(-1)!.json).toEqual({ prompt: 'a fox', num_steps: 20, guidance: 3, seed: 7, width: 640, height: 480, negative_prompt: 'fog', num_images: 1 })
})

test('reference pictures go to FLUX.2 as a form, shrunk under 512 pixels', async () => {
  await cloudflare()
  answer = () => Response.json({ success: true, result: { image: picture() } })
  const made = await run('generate_image', { prompt: 'same, at night', reference_images: ['ref.png', 'ref.png'], seed: 3, path: 'out/night.png' })
  expect(made.error).toBeUndefined()
  const { path: asked, form } = seen.at(-1)!
  expect(asked).toEndWith('/ai/run/@cf/black-forest-labs/flux-2-klein-4b')
  expect(form!.get('prompt')).toBe('same, at night')
  expect(form!.get('seed')).toBe('3')
  for (const name of ['input_image_0', 'input_image_1']) {
    const sent = await sharp(Buffer.from(await (form!.get(name) as File).arrayBuffer())).metadata()
    expect(Math.max(sent.width!, sent.height!)).toBeLessThan(512)
  }
  expect(existsSync(path.join(root, 'out/night.png'))).toBe(true)
})

test('a model that answers with the picture itself is read too', async () => {
  await cloudflare()
  answer = () => new Response(new Uint8Array(png), { headers: { 'content-type': 'image/png' } })
  const made = await run('generate_image', { prompt: 'a fox', model: '@cf/stabilityai/stable-diffusion-xl-base-1.0', path: 'raw.png' })
  expect(made.error).toBeUndefined()
  expect(readFileSync(path.join(root, 'raw.png')).equals(png)).toBe(true)
})

test('Cloudflare’s own reason reaches the person', async () => {
  await cloudflare()
  answer = () => Response.json({ success: false, errors: [{ message: 'width is not allowed' }] }, { status: 400 })
  expect((await run('generate_image', { prompt: 'a fox', width: 10 })).error).toContain('width is not allowed')
})

test('an image API of the person still comes first, and takes settings and references', async () => {
  await cloudflare()
  await connect({ provider: 'custom', apiKey: 'k', baseUrl: `${at()}/v1`, kind: 'image', models: ['sharp-model'] })
  answer = () => Response.json({ data: [{ b64_json: picture() }] })
  await run('generate_image', { prompt: 'a fox', steps: 9, width: 512, height: 512 })
  expect(seen.at(-1)!.path).toBe('/v1/images/generations')
  expect(seen.at(-1)!.json).toEqual({ model: 'sharp-model', prompt: 'a fox', n: 1, size: '512x512', steps: 9 })
  await run('generate_image', { prompt: 'edit it', reference_images: ['ref.png'] })
  expect(seen.at(-1)!.path).toBe('/v1/images/edits')
  expect(seen.at(-1)!.form!.get('image')).toBeInstanceOf(File)
})

test('references need an API, and nothing is made without one', async () => {
  const made = await run('generate_image', { prompt: 'x', reference_images: ['ref.png'] })
  expect(made.error).toContain('reference')
  expect(seen).toEqual([])
})

test('OCR.space reads a picture made small enough for its free plan', async () => {
  const added = await connect({ provider: 'ocrspace', apiKey: 'free-key', baseUrl: at() })
  expect(added.body.connection).toMatchObject({ kind: 'ocr', models: [] })
  expect(await connectionsFor(env, 'me', 'image')).toEqual([])
  answer = () => Response.json({ ParsedResults: [{ ParsedText: 'Zażółć' }], IsErroredOnProcessing: false })
  const read = await run('image_ocr', { path: 'ref.png', engine: 'ocrspace', lang: 'pol+eng', table: true })
  expect(read.output).toContain('Zażółć')
  const { path: asked, headers, form } = seen.at(-1)!
  expect(asked).toBe('/parse/image')
  expect(headers.get('apikey')).toBe('free-key')
  expect(form!.get('language')).toBe('pol')
  expect(form!.get('isTable')).toBe('true')
  expect(form!.get('OCREngine')).toBe('2')
  expect(String(form!.get('base64Image'))).toStartWith('data:image/')
})

test('OCR.space’s refusal is told', async () => {
  await connect({ provider: 'ocrspace', apiKey: 'k', baseUrl: at() })
  answer = () => Response.json({ IsErroredOnProcessing: true, ErrorMessage: ['File failed validation.'] })
  expect((await run('image_ocr', { path: 'ref.png', engine: 'ocrspace' })).error).toContain('File failed validation.')
})

test('Cloudflare’s vision model reads the region asked for, when chosen', async () => {
  await cloudflare()
  answer = () => Response.json({ choices: [{ message: { content: 'HELLO' } }] })
  expect((await run('image_ocr', { path: 'ref.png', engine: 'cloudflare', x: 10, y: 10, width: 300, height: 100 })).output).toContain('HELLO')
  const sent = seen.at(-1)!.json.messages[0].content[1].image_url.url as string
  expect(await sharp(Buffer.from(sent.slice(sent.indexOf(',') + 1), 'base64')).metadata()).toMatchObject({ width: 300, height: 100 })
  expect(seen.at(-1)!.path).toBe('/client/v4/accounts/acc/ai/v1/chat/completions')
  expect(seen.at(-1)!.json.model).toBe('@cf/meta/llama-4-scout-17b-16e-instruct')
  expect(seen.at(-1)!.json.messages[0].content[1].image_url.url).toStartWith('data:image/')
  expect((await run('image_ocr', { path: 'doc.pdf', engine: 'cloudflare' })).error).toContain('PDF')
})

test('Mistral reads a PDF page by page', async () => {
  answer = () => Response.json({ data: [{ id: 'mistral-small' }] })
  await connect({ provider: 'mistral', apiKey: 'm', baseUrl: `${at()}/v1` })
  answer = () => Response.json({ pages: [{ markdown: '# One' }, { markdown: 'Two' }] })
  const read = await run('image_ocr', { path: 'doc.pdf', engine: 'mistral' })
  expect(read.output).toContain('# One\n\nTwo')
  expect(seen.at(-1)!.path).toBe('/v1/ocr')
  expect(seen.at(-1)!.json.document.document_url).toStartWith('data:application/pdf;base64,')
})

test('a service that is not connected is refused, naming those that are', async () => {
  expect((await run('image_ocr', { path: 'ref.png', engine: 'ocrspace' })).error).toContain('ocr.space')
  await cloudflare()
  expect((await run('image_ocr', { path: 'ref.png', engine: 'mistral' })).error).toContain('Connected: cloudflare')
})

test('image_ocr is one tool: on this computer unless a service is chosen', async () => {
  await connect({ provider: 'ocrspace', apiKey: 'k', baseUrl: at() })
  expect(ALL_TOOLS.filter((tool) => /^(image_ocr|ocr_api)$/.test(tool.function.name)).map((tool) => tool.function.name)).toEqual(['image_ocr'])
  answer = () => Response.json({ ParsedResults: [{ ParsedText: 'from the service' }] })
  const read = await runTool(env, 'image_ocr', { path: 'ref.png', engine: 'ocrspace' }, root, 'me')
  expect(read.output).toContain('from the service')
  expect(seen).toHaveLength(1)
  // A region of a blank picture, read here: nothing leaves.
  writeFileSync(path.join(root, 'blank.png'), await sharp({ create: { width: 200, height: 60, channels: 3, background: '#ffffff' } }).png().toBuffer())
  await runTool(env, 'image_ocr', { path: 'blank.png', engine: 'local' }, root, 'me')
  expect(seen).toHaveLength(1)
}, 120_000)
