// What a phone may ask of this computer. Every route of the app's server is
// listed on purpose, also those refused; a test fails when one is missing.

/** `yes`; `bytes`: yes, and the body is a file; `shell`: only when the person allows commands; `no`. */
export const ROUTES = {
  'GET /auth/status': 'yes',
  'GET /health': 'yes',
  'GET /me': 'yes',
  'GET /models': 'yes',
  'POST /models/refresh': 'yes',
  // The computer's own; a phone gets the name and picture with /me.
  'GET /profile': 'no',
  'PUT /profile': 'no',
  'GET /settings': 'yes',
  'PUT /settings': 'no',
  'GET /tool-catalog': 'yes',
  'DELETE /account/conversations': 'no',

  'GET /conversations': 'yes',
  'GET /conversations/:id': 'yes',
  'PATCH /conversations/:id': 'yes',
  'DELETE /conversations/:id': 'yes',
  'GET /conversations/:id/usage': 'yes',
  'GET /conversations/:id/context': 'yes',
  'POST /conversations/:id/context': 'yes',
  'POST /conversations/:id/duplicate': 'yes',
  'POST /conversations/:id/approvals': 'yes',
  'GET /conversations/:id/goal': 'yes',
  'PUT /conversations/:id/goal': 'yes',
  'DELETE /conversations/:id/goal': 'yes',
  'POST /conversations/:id/goal/speaking': 'yes',
  'GET /conversations/:id/file': 'yes',
  'GET /conversations/:id/pictures/:pictureId': 'yes',
  'GET /conversations/known/:id': 'yes',
  // An imported chat starts in Ask, with no folder and no project.
  'POST /conversations/import': 'bytes',

  // Between this person's computers, and only the desktop app itself asks.
  'GET /sync/chats': 'no',
  'GET /sync/chats/:id': 'no',
  'PUT /sync/chats/:id': 'no',
  'POST /sync/chats/:id/copy': 'no',
  'POST /sync/chats/:id/bring': 'no',
  'DELETE /sync/chats/:id': 'no',
  'GET /sync/state/:place': 'no',
  'PUT /sync/state/:place': 'no',
  'DELETE /sync/state/:place': 'no',

  'POST /chat': 'yes',
  'POST /chat/stop': 'yes',
  'POST /chat/steer': 'yes',
  'GET /chat/running': 'yes',
  'GET /chat/live/:conversationId': 'yes',

  // Programs for a phone without a computer: only an agent without one has any (src/worker/cloud/door.ts).
  'POST /phone-jobs/:id/take': 'no',
  'POST /phone-jobs/:id/alive': 'no',
  'PUT /phone-jobs/:id/file': 'no',
  'POST /phone-jobs/:id/done': 'no',

  'GET /projects': 'yes',
  'GET /projects/:id': 'yes',
  'POST /projects': 'yes',
  'PATCH /projects/:id': 'yes',
  // Its chats would lose their folder and with it their limits.
  'DELETE /projects/:id': 'no',

  'POST /plans/:id': 'yes',
  'POST /questions/:id': 'yes',
  'POST /approvals/:id': 'yes',

  'GET /queue': 'yes',
  'POST /queue': 'yes',
  'DELETE /queue': 'yes',
  'POST /queue/reorder': 'yes',
  'POST /queue/resume': 'yes',
  'PATCH /queue/:id': 'yes',
  'DELETE /queue/:id': 'yes',

  'POST /tasks/detach': 'yes',
  'GET /subagents': 'yes',
  'GET /subagents/:id': 'yes',
  'POST /subagents/:id/approvals/:approvalId': 'yes',

  'GET /usage/report': 'yes',
  'GET /usage/limits': 'yes',
  'GET /search': 'yes',
  // On a computer the app window has them, with their keys.
  'GET /search-apis': 'no',
  'PUT /search-apis': 'no',
  'POST /search-apis/:id/test': 'no',
  'GET /mentions': 'yes',
  'GET /mentions/open': 'yes',
  'POST /mentions/upload': 'bytes',

  'GET /voice': 'yes',
  'PUT /voice': 'yes',
  'POST /voice/transcribe': 'bytes',
  'POST /voice/ready': 'yes',
  'POST /voice/stop': 'yes',
  'POST /voice/download': 'yes',
  'POST /voice/speak': 'yes',

  'GET /memory': 'yes',
  'POST /memory/facts': 'yes',
  'PATCH /memory/facts/:id': 'yes',
  'DELETE /memory/facts/:id': 'yes',
  'GET /memory/notes/:id': 'yes',
  'POST /memory/notes': 'yes',
  'PATCH /memory/notes/:id': 'yes',
  'DELETE /memory/notes/:id': 'yes',
  'GET /project-memory': 'yes',
  // The text of these files steers every reply, and only the computer edits it.
  'GET /project-memory/file': 'no',
  'PUT /project-memory/file': 'no',

  // Reading only: installing a skill changes what the agent is told to do.
  'GET /skills': 'yes',
  'GET /skills/text': 'yes',
  'PUT /skills/state': 'no',
  'POST /skills/look': 'no',
  'POST /skills/install': 'no',
  'POST /skills/remove': 'no',

  // Used from a phone, written on the computer.
  'GET /commands': 'yes',
  'POST /commands/save': 'no',
  'POST /commands/remove': 'no',

  // A lasting permission outlives the phone's access and its "never Auto".
  'GET /rules': 'yes',
  'POST /rules': 'no',
  'PUT /rules/:id': 'no',
  'DELETE /rules/:id': 'no',

  // The person's secrets: a value is shown, changed or deleted only with their PIN.
  'GET /secrets': 'yes',
  'POST /secrets': 'yes',
  'POST /secrets/decline': 'yes',
  'POST /secrets/unlock': 'yes',
  'POST /secrets/:id/reveal': 'yes',
  'PATCH /secrets/:id': 'yes',
  'POST /secrets/:id/delete': 'yes',
  'POST /secrets/forget': 'yes',
  // Takes no PIN, so it needs somebody at the computer.
  'POST /secrets/reset': 'no',

  // Keys and sign-ins stay on the computer.
  'GET /providers': 'no',
  'POST /providers': 'no',
  'POST /providers/catalog': 'no',
  'POST /providers/opencode/start': 'no',
  'POST /providers/opencode/poll': 'no',
  'DELETE /providers/opencode': 'no',
  'GET /providers/chatgpt': 'no',
  'GET /providers/claude': 'no',
  'PUT /providers/claude': 'no',
  'PUT /providers/chatgpt': 'no',
  'DELETE /providers/chatgpt': 'no',
  'POST /providers/:id/test': 'no',
  'DELETE /providers/:id': 'no',
  'GET /providers/keys': 'no',
  'POST /providers/keys/move': 'no',
  'DELETE /providers/keys': 'no',

  // A server is a program that starts on this computer.
  'GET /mcp': 'no',
  'POST /mcp/:action': 'no',
  // Seen and used from a phone. What may run on this computer is decided on it.
  'GET /own-tools': 'yes',
  'POST /own-tools/:action': 'no',

  'GET /checkpoints/:conversationId': 'yes',
  'POST /checkpoints/:conversationId/restore': 'yes',

  'GET /schedules': 'yes',
  'POST /schedules': 'yes',
  'PATCH /schedules/:id': 'yes',
  'DELETE /schedules/:id': 'yes',
  // A run takes the mode saved with the task, which may be Auto.
  'POST /schedules/:id/run': 'no',
  'POST /schedules/tick': 'no',

  'POST /shell': 'shell',
  // For the computer itself, when a phone is removed.
  'POST /shell/stop': 'no',
}

// An id has no dots, percent signs or slashes, so nothing in its place can
// lead the server to another route.
const ID = '[A-Za-z0-9_-]{1,200}'
export const tableOf = (routes) =>
  Object.entries(routes).map(([route, kind]) => {
    const [method, path] = route.split(' ')
    return { method, kind, pattern: new RegExp(`^${path.replace(/:\w+/g, ID)}$`) }
  })
const TABLE = tableOf(ROUTES)

/** The kind of a route; `no` for everything that is not listed. */
export function routeKind(method, path, table = TABLE) {
  if (typeof method !== 'string' || typeof path !== 'string' || path.includes('#')) return 'no'
  const [name] = path.split('?', 1)
  const kinds = table.filter((route) => route.method === method && route.pattern.test(name)).map((route) => route.kind)
  return kinds.length && !kinds.includes('no') ? kinds[0] : 'no'
}

/** Whether a phone may call this. `path` starts after "/api" and may carry a query. */
export function allowed(method, path, { allowShell = false } = {}) {
  const kind = routeKind(method, path)
  return kind === 'shell' ? allowShell === true : kind !== 'no'
}

/**
 * Requests that say "ask" even when the phone names no mode: a direction joins
 * a reply that may be in Auto, a goal starts them, and a queued or scheduled prompt runs later in
 * a mode chosen elsewhere. Running a task now takes no mode,
 * so that route is refused.
 */
const ALWAYS_ASKS = /^\/(?:chat\/steer|conversations\/[^/]+\/goal|queue(?:\/[^/]+)?|schedules(?:\/[^/]+)?)$/
/** Changes to a saved task that leave what it does, where and when as it was. */
const TASK = /^\/schedules\/[^/]+$/
const HARMLESS = ['name', 'enabled']
/** What starts something, or names the folder that later replies work in (src/worker/phoneFolders.ts). */
const STARTS = /^\/(?:chat(?:\/steer)?|conversations\/[^/]+\/goal|shell|projects|schedules(?:\/[^/]+)?)$/

/**
 * What later replies work in or are told. One of them may run in Auto, started
 * on the computer, so a phone cannot change these for what is already there.
 */
const COMPUTER_ONLY = [
  [/^\/projects\/[^/]+$/, ['path', 'instructions']],
  [/^\/conversations\/[^/]+$/, ['workdir', 'projectId']],
]

/** Whether the body names such a field. Read as the server reads it; throws when it is not JSON. */
export function onlyOnComputer(path, text) {
  const [name] = path.split('?', 1)
  const fields = COMPUTER_ONLY.find(([route]) => route.test(name))?.[1]
  if (!fields) return false
  const body = JSON.parse(text)
  return Boolean(body) && typeof body === 'object' && fields.some((field) => Object.hasOwn(body, field))
}

/**
 * The body as it goes on to the app. `neverAuto` puts "ask" wherever it chose
 * Auto: a chat's mode at any depth, and a plan approved into Auto. `startedBy`
 * marks what the phone starts, so removing the phone can stop it. It also keeps
 * a secret from being used in Auto without a question, and a phone from naming
 * a folder the computer does not know. A yes says that it came
 * from a phone, because some things are only allowed at the computer. Throws when
 * the body is not JSON.
 */
export function forPhone(path, text, { neverAuto, startedBy }) {
  const [name] = path.split('?', 1)
  const starts = STARTS.test(name) && Boolean(startedBy)
  const answers = name.startsWith('/approvals/')
  if (!neverAuto && !starts && !answers) return text
  const plan = name.startsWith('/plans/')
  const mode = /^\/conversations\/[^/]+\/approvals$/.test(name)
  const softer = (key, value) => (neverAuto && (value === 'auto' || value === 'all') && (key === 'approvals' || (plan && key === 'decision') || (mode && key === 'mode')) ? 'ask' : value)
  const body = JSON.parse(text, softer)
  if (body && typeof body === 'object') {
    if (answers) body.fromPhone = true
    if (neverAuto && /^\/secrets(?:\/[^/]+)?$/.test(name) && body.withoutAsking) {
      // A new secret asks; one that is there keeps what was chosen on the computer.
      if (name === '/secrets') body.withoutAsking = false
      else delete body.withoutAsking
    }
    if (neverAuto && ALWAYS_ASKS.test(name) && !(TASK.test(name) && Object.keys(body).every((key) => HARMLESS.includes(key)))) body.approvals = 'ask'
    // A queued prompt keeps the mode it was queued in, but not when this phone sends it.
    if (neverAuto && name === '/chat' && body.queued !== undefined) body.neverAuto = true
    if (starts) body.startedBy = startedBy
  }
  return JSON.stringify(body)
}
