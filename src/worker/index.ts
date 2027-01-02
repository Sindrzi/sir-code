import { Hono } from 'hono'

import { aiConfigured } from './ai'
import { proofFor, requireUser } from './auth'
import { reviveTasks } from './backgroundTasks'
import { sweepOnce } from './chatFiles'
import { requireDb } from './db'
import type { AppContext, Env } from './env'
import { moveKeys } from './keyStore'
import { account } from './routes/account'
import { approvals } from './routes/approvals'
import { chat } from './routes/chat'
import { chatFiles } from './routes/chatFiles'
import { checkpoints } from './routes/checkpoints'
import { context } from './routes/context'
import { commands } from './routes/commands'
import { conversations } from './routes/conversations'
import { goals } from './routes/goals'
import { mcp } from './routes/mcp'
import { ownTools } from './routes/ownTools'
import { memory } from './routes/memory'
import { projectMemory } from './routes/projectMemory'
import { phoneJobs } from './routes/phoneJobs'
import { plans } from './routes/plans'
import { mentions } from './routes/mentions'
import { projects } from './routes/projects'
import { providers } from './routes/providers'
import { questions } from './routes/questions'
import { queue } from './routes/queue'
import { schedules } from './routes/schedules'
import { rules } from './routes/rules'
import { search } from './routes/search'
import { searchApis } from './routes/searchApis'
import { secrets } from './routes/secrets'
import { skills } from './routes/skills'
import { tasks } from './routes/tasks'
import { shell } from './routes/shell'
import { sync } from './routes/sync'
import { subagents } from './routes/subagents'
import { voice } from './routes/voice'
import { usage } from './routes/usage'
import { revivePersistent } from './persistentRuns'
import { goOn } from './goOn'
import { recoverOnce } from './replyDrafts'
import { setAppFetch } from './wake'

const app = new Hono<AppContext>()

app.get('/api/auth/status', (c) => {
  c.header('Cache-Control', 'private, no-store')
  return c.json({ mode: 'local', database: Boolean(c.env.DB), ai: aiConfigured(c.env) })
})
app.get('/api/health', async (c) => {
  // The desktop app asks for a proof that this is its own server, not another one on the port.
  const challenge = c.req.query('challenge') ?? ''
  const key = c.env.SIRCODE_LOCAL_KEY
  c.header('Cache-Control', 'private, no-store')
  return c.json({ ok: true, ...(key && /^[0-9a-f]{64}$/.test(challenge) ? { proof: await proofFor(key, challenge) } : {}) })
})

const api = new Hono<AppContext>()
api.use('*', requireUser, requireDb)
// What an earlier run left unfinished is settled on the first request, and keys
// go from the database to the system's key manager.
api.use('*', async (c, next) => {
  const waitUntil = (promise: Promise<unknown>) => c.executionCtx.waitUntil(promise)
  waitUntil(reviveTasks({ env: c.env, db: c.get('db'), owner: c.get('user').sub, waitUntil }).catch((error) => console.error('Could not settle earlier tasks', error)))
  waitUntil(sweepOnce(c.get('db'), c.get('user').sub).catch((error) => console.error('Could not clear an unfinished import', error)))
  waitUntil(moveKeys(c.env, c.get('db'), c.get('user').sub).catch((error) => console.error('Could not move the keys:', error instanceof Error ? error.message : 'failed')))
  // Awaited: a chat that is opened has to show the reply the last run left in it.
  const cut = await recoverOnce(c.get('db'), c.get('user').sub).catch((error) => (console.error('Could not bring back interrupted replies', error), []))
  if (c.env.CLOUD && cut.length) waitUntil(goOn({ env: c.env, db: c.get('db'), owner: c.get('user').sub, waitUntil }, cut, c.env.CLOUD.paused()))
  // After that, as the reply it goes on from has to be in its chat.
  waitUntil(revivePersistent({ env: c.env, db: c.get('db'), owner: c.get('user').sub, waitUntil }).catch((error) => console.error('Could not go on with persistent work', error)))
  await next()
})
api.route('/', account)
api.route('/conversations', conversations)
api.route('/conversations', context)
api.route('/conversations', goals)
api.route('/conversations', chatFiles)
api.route('/projects', projects)
api.route('/providers', providers)
api.route('/memory', memory)
api.route('/project-memory', projectMemory)
api.route('/skills', skills)
api.route('/commands', commands)
api.route('/mcp', mcp)
api.route('/own-tools', ownTools)
api.route('/chat', chat)
api.route('/checkpoints', checkpoints)
api.route('/usage', usage)
api.route('/approvals', approvals)
api.route('/rules', rules)
api.route('/questions', questions)
api.route('/plans', plans)
api.route('/subagents', subagents)
api.route('/queue', queue)
api.route('/schedules', schedules)
api.route('/search', search)
api.route('/search-apis', searchApis)
api.route('/secrets', secrets)
api.route('/voice', voice)
api.route('/tasks', tasks)
api.route('/shell', shell)
api.route('/mentions', mentions)
api.route('/sync', sync)
api.route('/phone-jobs', phoneJobs)
app.route('/api', api)

app.onError((error, c) => {
  console.error(error)
  return c.json({ error: 'Something went wrong.' }, 500)
})
app.notFound((c) => (c.req.path.startsWith('/api/') ? c.json({ error: 'Not found.' }, 404) : c.env.ASSETS.fetch(c.req.raw)))

setAppFetch((request, env, ctx) => app.fetch(request, env, ctx))

export default {
  fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    return Promise.resolve(app.fetch(request, env, ctx))
  },
}
