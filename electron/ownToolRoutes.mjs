// The person's own tools over the local service, for the Worker. Every body is
// JSON and may name the chat's folder; one the app has not opened is ignored.

import path from 'node:path'

import { OwnToolError } from '../src/shared/ownTools.ts'

const MAX_BODY = 6_000_000

export function createOwnToolRoutes({ ownTools, allowed, defaultRoot, respond }) {
  const actions = {
    list: ({ place }, at) => ownTools.list({ ...at, place }),
    usable: async (_, at) => ({ tools: await ownTools.usable(at) }),
    propose: (input, at) => ownTools.propose(input, at),
    save: ({ name, source, tool, script, previous, distrust }, at) => ownTools.save({ name, source, tool, script, previous, distrust: distrust === true }, at),
    allow: ({ id, digest }, at) => ownTools.allow(id, digest, at),
    enable: ({ id, on }, at) => ownTools.enable(id, on === true, at),
    trust: ({ id, on }, at) => ownTools.trust(id, on === true, at),
    remove: ({ id, digest }, at) => ownTools.remove(id, digest, at),
    copy: ({ id }, at) => ownTools.copy(id, at),
    show: ({ id }, at) => ownTools.show(id, at),
    stop: ({ callId }) => ({ stopped: typeof callId === 'string' && callId !== '' && ownTools.stop(callId) }),
  }

  return async (req, res, address) => {
    const name = address.pathname.slice('/own-tools/'.length)
    if (req.method !== 'POST') return respond(res, 404, { error: 'Not found.' })
    let raw = ''
    for await (const chunk of req) {
      raw += chunk
      if (raw.length > MAX_BODY) return respond(res, 413, { error: 'Too large.' })
    }
    let input
    try {
      input = JSON.parse(raw)
    } catch {
      return respond(res, 400, { error: 'Invalid JSON.' })
    }
    if (!input || typeof input !== 'object') return respond(res, 400, { error: 'Invalid JSON.' })
    const folder = typeof input.root === 'string' && input.root.trim() ? path.resolve(input.root.trim()) : undefined
    const at = { root: folder && allowed.has(folder) ? folder : undefined }
    if (name === 'call') {
      if (folder && !at.root) return respond(res, 200, { error: 'That project folder is not open in the desktop app. Reopen the project to give the tools access.' })
      // A reply that was stopped hangs up, and the tool stops with it.
      const gone = new AbortController()
      res.once('close', () => !res.writableEnded && gone.abort())
      const answer = await ownTools.call(
        {
          id: input.id, digest: input.digest, action: input.action, input: input.input, place: input.place,
          approved: input.approved === 'all' ? 'all' : Array.isArray(input.approved) ? input.approved : [],
          // Outside Auto each use needs a yes, whatever the secret allows.
          always: input.asks === true,
          timeoutMs: Number.isFinite(input.timeoutMs) && input.timeoutMs > 0 ? Math.max(1_000, input.timeoutMs) : undefined,
          full: input.full === true, plan: input.plan === true, startedBy: typeof input.startedBy === 'string' ? input.startedBy : '', signal: gone.signal, callId: typeof input.callId === 'string' ? input.callId : undefined,
        },
        { ...at, cwd: at.root ?? defaultRoot },
      )
      return res.destroyed ? undefined : respond(res, 200, answer)
    }
    if (!Object.hasOwn(actions, name)) return respond(res, 404, { error: 'Not found.' })
    try {
      return respond(res, 200, { ...(folder && !at.root ? { notOpen: true } : {}), ...(await actions[name](input, at)) })
    } catch (error) {
      if (error instanceof OwnToolError) return respond(res, 200, { error: error.message, ...(error.field ? { field: error.field } : {}) })
      throw error
    }
  }
}
