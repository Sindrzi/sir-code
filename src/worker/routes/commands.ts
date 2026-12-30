// The person's own slash commands and a project's, for the "/" menu and
// Plugins → Commands. The desktop service reads and writes the files
// (electron/commandFiles.mjs); the agent has no tool for this.

import { Hono, type Context } from 'hono'

import type { CommandList } from '../../shared/customCommands'
import { privateJson } from '../auth'
import type { AppContext } from '../env'
import { callService } from '../service'
import { folderOf } from './projectMemory'

export const commands = new Hono<AppContext>()

type Answer = Partial<CommandList> & { error?: string; path?: string }
const ask = async (c: Context<AppContext>, action: string, body: unknown): Promise<Answer | null> => {
  try {
    const response = await callService(c.env, `/commands${action}`, {
      json: body,
      signal: AbortSignal.timeout(10_000),
    })
    return response.ok ? ((await response.json()) as Answer) : null
  } catch {
    return null
  }
}

commands.get('/', async (c) => {
  const root = await folderOf(c)
  if (root === undefined) return c.json({ error: 'not_found', message: 'That chat is gone.' }, 404)
  const answer = await ask(c, '', { root })
  const list: CommandList = { commands: answer?.commands ?? [], skipped: answer?.skipped ?? [], root, ...(answer?.home ? { home: answer.home } : {}), ...(answer?.notOpen ? { notOpen: true } : {}), ...(answer?.commands ? {} : { offline: true }) }
  return privateJson(c, list)
})

for (const action of ['save', 'remove'] as const) {
  commands.post(`/${action}`, async (c) => {
    const root = await folderOf(c)
    if (root === undefined) return c.json({ error: 'not_found', message: 'That chat is gone.' }, 404)
    const { scope, name, content, path, previous } = await c.req.json<Record<string, unknown>>().catch(() => ({}) as Record<string, unknown>)
    const answer = await ask(c, `/${action}`, { root, scope, name, content, path, previous })
    if (!answer) return c.json({ error: 'offline', message: 'Open the Sir Code desktop app to change the commands on this computer.' }, 503)
    if (answer.error) return c.json({ error: 'command', message: answer.error }, 400)
    return privateJson(c, answer)
  })
}
