// The real Claude Code of this computer with a stand-in for Anthropic's API and
// a made-up key, for the tests of Claude Agent. Nothing reaches Anthropic.
import { execFileSync } from 'node:child_process'
import { chmodSync, mkdirSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import path from 'node:path'

export type Block = { type: 'text'; text: string } | { type: 'thinking'; thinking: string } | { type: 'tool_use'; id: string; name: string; input: unknown }
type Body = { model: string; system?: unknown; tools?: { name: string }[]; messages: { role: string; content: unknown }[]; stream?: boolean }

/** Where Claude Code is, or '' when this computer has none: then the tests that need it are left out. */
export const realClaude = (() => {
  if (process.platform === 'win32') return ''
  try {
    const at = execFileSync('sh', ['-c', 'command -v claude'], { encoding: 'utf8' }).trim()
    return /Claude Code/.test(execFileSync(at, ['--version'], { encoding: 'utf8', env: { PATH: process.env.PATH, HOME: '/nonexistent' } })) ? at : ''
  } catch {
    return ''
  }
})()

/** Answers each request of Claude Code with the next entry of `script`; requests without tools, such as titles, get "ok". */
export async function claudeApi() {
  const script: ((body: Body) => Block[] | Promise<Block[]>)[] = []
  const seen: Body[] = []
  let count = 0
  const server = createServer((req, res) => {
    let raw = ''
    req.on('data', (part) => (raw += part)).on('end', async () => {
      if (!req.url?.startsWith('/v1/messages') || req.url.includes('count_tokens')) {
        res.writeHead(req.url?.includes('count_tokens') ? 200 : 404, { 'content-type': 'application/json' })
        return res.end(req.url?.includes('count_tokens') ? '{"input_tokens":5}' : '{"type":"error","error":{"type":"not_found_error","message":"no"}}')
      }
      const body = JSON.parse(raw) as Body
      const main = Boolean(body.tools?.length)
      if (main) seen.push(body)
      const blocks = main && script.length ? await script.shift()!(body) : [{ type: 'text' as const, text: 'ok' }]
      const stop_reason = blocks.some((block) => block.type === 'tool_use') ? 'tool_use' : 'end_turn'
      const usage = { input_tokens: 10, output_tokens: 1, cache_creation_input_tokens: 20, cache_read_input_tokens: 100 }
      const message = { id: `msg_${++count}`, type: 'message', role: 'assistant', model: body.model, stop_sequence: null, usage }
      if (!body.stream) {
        res.writeHead(200, { 'content-type': 'application/json' })
        return res.end(JSON.stringify({ ...message, content: blocks, stop_reason }))
      }
      res.writeHead(200, { 'content-type': 'text/event-stream' })
      const event = (type: string, data: object) => res.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`)
      event('message_start', { message: { ...message, content: [], stop_reason: null } })
      blocks.forEach((block, index) => {
        if (block.type === 'text') {
          event('content_block_start', { index, content_block: { type: 'text', text: '' } })
          for (const text of block.text.match(/.{1,8}/gs) ?? []) event('content_block_delta', { index, delta: { type: 'text_delta', text } })
        } else if (block.type === 'thinking') {
          event('content_block_start', { index, content_block: { type: 'thinking', thinking: '', signature: '' } })
          event('content_block_delta', { index, delta: { type: 'thinking_delta', thinking: block.thinking } })
          event('content_block_delta', { index, delta: { type: 'signature_delta', signature: 'c2ln' } })
        } else {
          event('content_block_start', { index, content_block: { type: 'tool_use', id: block.id, name: block.name, input: {} } })
          event('content_block_delta', { index, delta: { type: 'input_json_delta', partial_json: JSON.stringify(block.input) } })
        }
        event('content_block_stop', { index })
      })
      event('message_delta', { delta: { stop_reason, stop_sequence: null }, usage: { output_tokens: 12 } })
      event('message_stop', {})
      res.end()
    })
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  return { url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, script, seen, close: () => void (server.closeAllConnections(), server.close()) }
}

/** A start file for Claude Code that leads it to the stand-in, with a setup of its own in `folder`. */
export function claudeStarter(folder: string, url: string): { file: string; config: string } {
  const config = path.join(folder, 'config')
  mkdirSync(config, { recursive: true })
  const file = path.join(folder, 'claude')
  const quoted = (text: string) => `'${text.replaceAll("'", `'\\''`)}'`
  writeFileSync(
    file,
    `#!/bin/sh\nexec env -i PATH="$PATH" HOME=${quoted(folder)} CLAUDE_CONFIG_DIR=${quoted(config)} ANTHROPIC_BASE_URL=${quoted(url)} ANTHROPIC_API_KEY=sk-ant-made-up CLAUDE_CODE_ENTRYPOINT=sdk-ts CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC=1 ${quoted(realClaude)} "$@"\n`,
  )
  chmodSync(file, 0o755)
  return { file, config }
}

/** What the last message told the model, as one text. */
export const lastSaid = (body: Body) => JSON.stringify(body.messages.at(-1)?.content ?? '')
