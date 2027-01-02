// The service's side of Claude Agent: its card in the settings, and the replies
// that the Worker runs through it (claude-agent.mjs, src/worker/claudeAgent.ts).
//
//   GET  /claude-agent            the state, models and commands; ?again=1 looks anew
//   POST /claude-agent/settings   a path chosen by hand, or the folders it trusts
//   POST /claude-agent/reply      one reply; answers with lines of JSON as they come
//   POST /claude-agent/cloud      starts a session in Claude's cloud, or writes to one
//   POST /claude-agent/<reply>/answer | steer | finish | stop

import path from 'node:path'

const MAX_BODY = 60_000_000

/** What the person chose, in ~/.sircode/claude-agent.json. `write` keeps the file whole when two come at once. */
export function createClaudeSettings({ file, read, write, env = process.env }) {
  const load = () => {
    try {
      const value = JSON.parse(read(file))
      return value && typeof value === 'object' && !Array.isArray(value) ? value : {}
    } catch {
      return {}
    }
  }
  return {
    /** Off in public builds until Anthropic has allowed it in writing. */
    enabled: () => env.SIRCODE_CLAUDE_AGENT === '1' || load().enabled === true,
    path: () => (typeof load().path === 'string' ? load().path : ''),
    trusts: (folder) => Array.isArray(load().trusted) && load().trusted.includes(path.resolve(folder)),
    async change(changes) {
      const now = load()
      if (typeof changes.path === 'string') now.path = changes.path.trim()
      if (typeof changes.trust === 'string' && changes.trust) now.trusted = [...new Set([...(Array.isArray(now.trusted) ? now.trusted : []), path.resolve(changes.trust)])]
      await write(file, JSON.stringify(now, null, 2))
    },
  }
}

export function createClaudeAgentRoutes({ agent, cloud, settings, respond, mask, rootOf, log }) {
  return async (req, res, address) => {
    if (!settings.enabled()) return respond(res, 200, { enabled: false })
    if (req.method === 'GET') return respond(res, 200, { enabled: true, path: settings.path(), ...(await agent.status(address.searchParams.get('again') === '1')) })
    if (req.method !== 'POST') return respond(res, 404, { error: 'Not found.' })
    let raw = ''
    for await (const chunk of req) {
      raw += chunk
      if (raw.length > MAX_BODY) return respond(res, 413, { error: 'Too large.' })
    }
    let body
    try {
      body = raw ? JSON.parse(raw) : {}
    } catch {
      return respond(res, 400, { error: 'Invalid JSON.' })
    }
    if (address.pathname === '/claude-agent/settings') {
      await settings.change(body ?? {})
      return respond(res, 200, { enabled: true, path: settings.path(), ...(await agent.status(true)) })
    }
    if (address.pathname === '/claude-agent/cloud') {
      const cwd = rootOf(body?.root)
      if (!cwd || typeof body?.message !== 'string' || !body.message.trim()) return respond(res, 200, { error: 'That project folder is not open in the desktop app. Reopen the project first.' })
      const { state, path: file } = await agent.status()
      if (state !== 'ready') return respond(res, 200, { error: 'Claude Code is not ready. Look under Settings → AI providers.' })
      const gone = new AbortController()
      res.on('close', () => gone.abort())
      const call = { file, cwd, signal: gone.signal }
      return respond(res, 200, mask(body.id ? await cloud.send({ ...call, id: String(body.id), message: body.message }) : await cloud.start({ ...call, task: body.message })))
    }
    if (address.pathname === '/claude-agent/reply') {
      const cwd = rootOf(body?.root)
      if (!cwd || typeof body?.reply !== 'string' || !Array.isArray(body.prompt)) return respond(res, 200, { error: 'That project folder is not open in the desktop app. Reopen the project to give Claude Agent access.' })
      res.writeHead(200, { 'content-type': 'application/x-ndjson; charset=utf-8', 'cache-control': 'no-store' })
      res.flushHeaders()
      // Nobody listens any more: the app was closed, or the reply is over there.
      res.on('close', () => void agent.run(body.reply)?.stop())
      const emit = (event) => void (res.writable && res.write(`${JSON.stringify(mask(event))}\n`))
      try {
        await agent.reply({ ...body, cwd, trusted: settings.trusts(cwd) }, emit)
      } catch (error) {
        log(`claude agent: ${error?.message ?? error}`)
        emit({ type: 'end', code: 'failed', detail: String(error?.message ?? error).slice(0, 500) })
      }
      return res.end()
    }
    const [, reply, action] = /^\/claude-agent\/([\w-]{1,100})\/(answer|steer|finish|stop)$/.exec(address.pathname) ?? []
    const run = reply ? agent.run(reply) : null
    if (!action) return respond(res, 404, { error: 'Not found.' })
    if (!run) return respond(res, 200, { error: 'gone' })
    if (action === 'steer') return respond(res, 200, { ok: run.steer(body.content) })
    if (action === 'finish') return respond(res, 200, { ok: (run.finish(), true) })
    if (action === 'stop') return respond(res, 200, { ok: (await run.stop(), true) })
    try {
      return respond(res, 200, await run.answer(String(body.id), body))
    } catch (error) {
      if (error?.outside) return respond(res, 200, { outside: error.outside, keys: error.keys })
      return respond(res, 200, { refused: error?.message ?? 'That is not possible.' })
    }
  }
}
