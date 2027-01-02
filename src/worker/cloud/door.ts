// What the person's own phone may ask of an app without a computer. It starts from
// what a phone may ask of a computer (electron/remote/routes.mjs). There the
// computer decides over keys, settings and permissions; here there is no
// computer, so the person does all that on the phone. What needs a computer is
// refused, and what only the service itself asks.

import { ROUTES, routeKind, tableOf } from '../../../electron/remote/routes.mjs'

const YES = [
  'GET /profile', 'PUT /profile', 'PUT /settings', 'DELETE /account/conversations', 'DELETE /projects/:id',
  'PUT /skills/state', 'POST /rules', 'PUT /rules/:id', 'DELETE /rules/:id',
  'GET /providers', 'POST /providers', 'POST /providers/catalog', 'POST /providers/:id/test', 'DELETE /providers/:id',
  'POST /providers/opencode/start', 'POST /providers/opencode/poll', 'DELETE /providers/opencode',
  'GET /providers/keys', 'DELETE /providers/keys',
  'GET /search-apis', 'PUT /search-apis', 'POST /search-apis/:id/test',
  // A guest's chats on their way into an account (src/app/remote/bring.ts).
  'GET /sync/chats', 'GET /sync/chats/:id', 'POST /sync/chats/:id/bring',
  'POST /phone-jobs/:id/take', 'POST /phone-jobs/:id/alive', 'PUT /phone-jobs/:id/file', 'POST /phone-jobs/:id/done',
]
/** Programs, folders and waits of a computer. */
const NO = /^\w+ \/(?:shell|schedules|secrets|commands\/|own-tools|voice\/download|checkpoints\/:conversationId\/restore)/

const TABLE = tableOf(Object.fromEntries(Object.entries(ROUTES).map(([route, kind]) => [route, YES.includes(route) ? 'yes' : NO.test(route) ? 'no' : kind])))

/** Whether the phone may ask this. `path` starts after "/api" and may carry a query. */
export const mayAsk = (method: string, path: string): boolean => routeKind(method, path, TABLE) !== 'no'
