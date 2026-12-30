import { afterAll, beforeAll, expect, test } from 'bun:test'
import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import sharp from 'sharp'

// @ts-expect-error plain ESM module of the desktop service
import { startAgentService } from '../electron/agent-service.mjs'
import { followCommand, startCommand } from '../src/worker/backgroundTasks'
import type { Env } from '../src/worker/env'
import { runTool } from '../src/worker/tools'
import { TEST_KEY } from './localKeyFixture'

const dir = realpathSync(mkdtempSync(path.join(tmpdir(), 'sircode-output-')))
const root = path.join(dir, 'repo')
const env = { SIRCODE_LOCAL_KEY: TEST_KEY } as Env
let service: { port: number; close(): Promise<void> }

beforeAll(async () => {
  service = await startAgentService({ key: TEST_KEY, root, port: 0, home: path.join(dir, 'home') })
  env.SIRCODE_FILES_URL = `http://127.0.0.1:${service.port}`
})
afterAll(async () => {
  await service.close()
  rmSync(dir, { recursive: true, force: true })
})

const binary = async (body: object) =>
  (await (
    await fetch(`${env.SIRCODE_FILES_URL}/binary`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-sircode-key': TEST_KEY }, body: JSON.stringify({ root, ...body }) })
  ).json()) as Record<string, unknown>

test('a command whose result goes to a file is not cut', async () => {
  const input = { command: `node -e "process.stdout.write('x'.repeat(100000)+'EN'+'D')"` }
  const run = async (full: boolean) => {
    const started = await startCommand(env, input, root, { timeoutMs: 20_000, keep: false, allowOutside: false, full })
    return (await followCommand(env, (started as { id: string }).id)).output
  }
  expect(await run(true)).toContain('END')
  const short = await run(false)
  expect(short).not.toContain('END')
  expect(short).toContain('[cut:')
})

test('a long saved result is written whole', async () => {
  const content = 'ż'.repeat(1_500_000)
  const written = await runTool(env, 'write_file', { path: '.sircode/outputs/a.txt', content, overwrite: true }, root, 'me')
  expect(written.error).toBeUndefined()
  expect(readFileSync(path.join(root, '.sircode/outputs/a.txt'), 'utf8')).toBe(content)
})

test('pictures of any shape fit what a decision model takes', async () => {
  for (const [width, height] of [[64, 64], [3000, 2000], [400, 3000], [1920, 1080], [2000, 20], [640, 480]]) {
    const png = await sharp({ create: { width, height, channels: 3, background: 'blue' } }).png().toBuffer()
    writeFileSync(path.join(root, 'p.png'), png)
    const { dataUrl, scaleX, scaleY } = (await binary({ action: 'decision-image', path: 'p.png' })) as { dataUrl: string; scaleX: number; scaleY: number }
    const meta = await sharp(Buffer.from(dataUrl.split(',')[1], 'base64')).metadata()
    for (const side of [meta.width, meta.height]) {
      expect(side).toBeGreaterThanOrEqual(280)
      expect(side).toBeLessThanOrEqual(1568)
    }
    expect(meta.width * meta.height).toBeLessThanOrEqual(2_458_624)
    // The part that holds the picture keeps its shape.
    const ratio = (meta.width / scaleX) / (meta.height / scaleY)
    if (Math.min(width, height) > 100) expect(ratio / (width / height)).toBeCloseTo(1, 1)
  }
})

test('a picture outside the folder needs permission', async () => {
  writeFileSync(path.join(dir, 'out.png'), await sharp({ create: { width: 300, height: 300, channels: 3, background: 'red' } }).png().toBuffer())
  expect((await binary({ action: 'decision-image', path: '../out.png' })).outside).toBe(path.join(dir, 'out.png'))
  expect(typeof (await binary({ action: 'decision-image', path: '../out.png', allowOutside: true })).dataUrl).toBe('string')
})
