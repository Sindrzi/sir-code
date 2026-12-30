import { afterAll, expect, test } from 'bun:test'
import net from 'node:net'
import { fileURLToPath } from 'node:url'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'

// @ts-expect-error plain ESM module of the desktop service
import { ask, packet, readPackets } from '../electron/apiGen.mjs'

const field = (text: string) => Buffer.concat([Buffer.from([text.length >> 8, text.length & 255]), Buffer.from(text)])
type Job = { id: string; type: string; token: string; instruction?: string; prompt?: string; adminKey?: string; target?: string }
let jobs: Job[] = []
/** What the page answers a job with. */
let page: (job: Job) => object[] = () => []

// A broker and the page behind it in one, speaking just enough MQTT.
const broker = net.createServer((socket) => {
  let rest = Buffer.alloc(0)
  socket.on('error', () => {})
  socket.on('data', (chunk) => {
    const read = readPackets(Buffer.concat([rest, chunk]))
    rest = Buffer.from(read.rest)
    for (const { command, body } of read.packets as { command: number; body: Buffer }[]) {
      if (command === 16) socket.write(packet(32, Buffer.from([0, 0])))
      else if (command === 130) socket.write(packet(144, Buffer.from([0, 1, 0])))
      else if (command === 48) {
        const job = JSON.parse(body.subarray(2 + body.readUInt16BE(0)).toString()) as Job
        jobs.push(job)
        const events = [{ id: 'someone else', type: 'error', message: 'not ours' }, ...page(job).map((event) => ({ id: job.id, ...event }) as object)]
        const out = Buffer.concat(events.map((event) => packet(48, Buffer.concat([field('t/res'), Buffer.from(JSON.stringify(event))]))))
        // In two pieces, as a network may deliver it.
        socket.write(out.subarray(0, 7))
        setTimeout(() => socket.write(out.subarray(7)), 5)
      }
    }
  })
})
await new Promise<void>((resolve) => broker.listen(0, '127.0.0.1', resolve))
afterAll(() => void broker.close())
const run = (type: string, params: object = {}, more: object = {}) => ask({ topic: 't', token: 'k', type, params, connect: () => net.connect((broker.address() as net.AddressInfo).port, '127.0.0.1'), ...more })

test('a ping is answered, and carries the token', async () => {
  jobs = []
  page = () => [{ type: 'pong' }]
  await run('ping')
  expect(jobs.map((job) => [job.type, job.token])).toEqual([['ping', 'k']])
})

test('several texts arrive in parts, and the summary closes them', async () => {
  page = () => [
    { type: 'text', task: 1, part: 1, parts: 1, text: 'second', complete: true },
    { type: 'text', task: 0, part: 2, parts: 2, text: 'world', complete: true },
    { type: 'text', task: 0, part: 1, parts: 2, text: 'hello ' },
    { type: 'textResult', chunk: 1, chunks: 1, complete: true, texts: [{ task: 0 }, { task: 1 }] },
  ]
  expect((await run('text', { instruction: 'greet' })).texts.map((entry: { text: string }) => entry.text)).toEqual(['hello world', 'second'])
  expect(jobs.at(-1)?.instruction).toBe('greet')
  page = () => [{ type: 'textResult', complete: true, texts: [{ task: 0 }] }]
  await expect(run('text', { instruction: 'x' })).rejects.toThrow('did not arrive')
})

test('every image of a batch is gathered, and only https passes', async () => {
  page = () => [
    { type: 'image', index: 1, url: 'https://example.com/b.png' },
    { type: 'image', index: 9, url: 'file:///etc/passwd' },
    { type: 'result', chunk: 1, chunks: 1, complete: true, images: [{ index: 0, url: 'https://example.com/a.png' }, { index: 2, url: 'javascript:alert(1)' }] },
  ]
  const answer = await run('generate', { prompt: 'a fox', token: 'mine', id: 'mine' }, { adminKey: 'boss' })
  expect(answer.images.map((image: { url: string }) => image.url)).toEqual(['https://example.com/a.png', 'https://example.com/b.png'])
  expect(jobs.at(-1)).toMatchObject({ prompt: 'a fox', token: 'k', adminKey: 'boss', id: answer.request })
})

test('a dry run, the agent, split statistics and a lost answer', async () => {
  page = () => [{ type: 'preview', chunk: 1, chunks: 1, complete: true, jobs: [{ prompt: 'a fox, oil' }] }]
  expect((await run('generate', { prompt: 'a fox', dryRun: true })).preview).toEqual([{ prompt: 'a fox, oil' }])
  page = () => [{ type: 'agentPlan', plan: { items: 2 } }, { type: 'progress' }, { type: 'agentResult', url: 'https://example.com/plate.png', rounds: 1 }]
  expect(await run('agent', { instruction: 'a plate' })).toMatchObject({ url: 'https://example.com/plate.png', plan: { items: 2 } })
  page = () => [{ type: 'stats', part: 1, parts: 2, image: 1 }, { type: 'stats', part: 2, parts: 2, complete: true, text: 2 }]
  expect(await run('stats')).toMatchObject({ image: 1, text: 2 })
  page = () => [{ id: 'old', type: 'image', index: 0, url: 'https://example.com/old.png', resent: true }, { type: 'resent', count: 1 }]
  expect((await run('resend', { target: 'old' })).images.map((image: { url: string }) => image.url)).toEqual(['https://example.com/old.png'])
})

test('the page’s error and its silence are told', async () => {
  page = () => [{ type: 'error', message: 'bad token', hint: 'Check it.' }]
  await expect(run('ping')).rejects.toThrow('bad token Check it.')
  page = () => []
  await expect(run('ping', {}, { timeoutMs: 100 })).rejects.toThrow('api-gen page open')
  await expect(run('launch')).rejects.toThrow('no request')
  await expect(ask({ topic: '', token: '', type: 'ping' })).rejects.toThrow('topic and the token')
})

test('the server offers every part of the page', async () => {
  const client = new Client({ name: 'test', version: '1' })
  await client.connect(new StdioClientTransport({ command: process.execPath, args: [fileURLToPath(new URL('../electron/apiGenMcp.mjs', import.meta.url))] }))
  expect((await client.listTools()).tools.map((tool) => tool.name)).toEqual(['ping', 'image', 'text', 'agent', 'manage'])
  const answer = await client.callTool({ name: 'ping', arguments: {} })
  expect(answer.isError).toBe(true)
  await client.close()
})
