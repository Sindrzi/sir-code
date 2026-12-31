// The app's view of the prompt queue. The agent changes the same rows through
// its queue tools; these routes let the Queued panel load, edit, reorder and
// remove them. Every route is scoped to the signed-in owner and one of their
// conversations.

import { Hono, type Context } from 'hono'

import type { InputImage } from '../../shared/types'
import type { AppContext } from '../env'
import { isClientId } from '../db'
import {
  addPromptToQueue,
  checkPrompt,
  clearPromptQueue,
  editPromptInQueue,
  isQueueImage,
  isQueuePaused,
  listPromptQueue,
  movePromptInQueue,
  removePromptFromQueue,
  reorderPromptQueue,
  resumeQueue,
  type QueuedPrompt,
} from '../queue'

export const queue = new Hono<AppContext>()

type Body = {
  id?: unknown
  conversationId?: unknown
  content?: unknown
  images?: unknown
  approvals?: unknown
  position?: unknown
  ids?: unknown
}

const ownsConversation = async (db: D1Database, owner: string, conversationId: string) =>
  Boolean(
    await db
      .prepare(`SELECT 1 FROM conversations WHERE owner_sub = ? AND id = ?`)
      .bind(owner, conversationId)
      .first(),
  )

/** Every answer is the whole queue as it is now. */
const answer = async (c: Context<AppContext>, conversationId: string, items: QueuedPrompt[]) => {
  c.header('Cache-Control', 'private, no-store')
  return c.json({ items, paused: items.length > 0 && (await isQueuePaused(c.get('db'), c.get('user').sub, conversationId)) })
}

const imagesFrom = (value: unknown): InputImage[] | null => {
  if (value === undefined) return []
  if (!Array.isArray(value)) return null
  const images = value.filter(isQueueImage)
  return images.length === value.length ? images : null
}

queue.get('/', async (c) => {
  const owner = c.get('user').sub
  const conversationId = c.req.query('conversationId') ?? ''
  if (!conversationId) return c.json({ error: 'conversation', message: 'Say which chat.' }, 400)
  if (!(await ownsConversation(c.get('db'), owner, conversationId))) {
    return c.json({ error: 'not_found', message: 'This chat is not here any more.' }, 404)
  }
  const items = await listPromptQueue(c.get('db'), owner, conversationId)
  return answer(c, conversationId, items)
})

queue.post('/', async (c) => {
  const owner = c.get('user').sub
  const body = await c.req.json<Body>().catch(() => ({}) as Body)
  const conversationId = typeof body.conversationId === 'string' ? body.conversationId : ''
  const content = typeof body.content === 'string' ? body.content : ''
  const images = imagesFrom(body.images)
  if (!conversationId) return c.json({ error: 'conversation', message: 'Say which chat.' }, 400)
  if (body.id !== undefined && !isClientId(body.id)) return c.json({ error: 'id', message: 'Invalid message id.' }, 400)
  if (images === null) return c.json({ error: 'images', message: 'Invalid images.' }, 400)
  if (body.position !== undefined && (typeof body.position !== 'number' || !Number.isFinite(body.position))) {
    return c.json({ error: 'position', message: 'Position must be a number.' }, 400)
  }
  if (!(await ownsConversation(c.get('db'), owner, conversationId))) {
    return c.json({ error: 'not_found', message: 'This chat is not here any more.' }, 404)
  }
  const position = body.position === undefined ? undefined : Math.trunc(body.position as number)
  try {
    const items = await addPromptToQueue(
      c.get('db'),
      owner,
      conversationId,
      await checkPrompt(c.env, c.get('db'), owner, conversationId, content, { position }),
      images,
      position,
      body.approvals === 'ask' ? 'ask' : 'person',
      body.id as string | undefined,
    )
    return answer(c, conversationId, items)
  } catch (error) {
    return c.json({ error: 'queue', message: error instanceof Error ? error.message : 'Could not queue that message.' }, 400)
  }
})

// A drag in the app sends the complete order, which is simpler and safer than
// applying several moves one at a time.
queue.post('/reorder', async (c) => {
  const owner = c.get('user').sub
  const body = await c.req.json<Body>().catch(() => ({}) as Body)
  const conversationId = typeof body.conversationId === 'string' ? body.conversationId : ''
  const ids = Array.isArray(body.ids) ? body.ids.filter((value): value is string => typeof value === 'string') : null
  // An id given twice would leave two places for one prompt.
  if (!conversationId || !ids || new Set(ids).size !== ids.length) return c.json({ error: 'queue', message: 'Invalid queue order.' }, 400)
  if (!(await ownsConversation(c.get('db'), owner, conversationId))) {
    return c.json({ error: 'not_found', message: 'This chat is not here any more.' }, 404)
  }
  const items = await reorderPromptQueue(c.get('db'), owner, conversationId, ids)
  return answer(c, conversationId, items)
})

// Goes on after a stop. The queue belongs to the chat, so this is for every window.
queue.post('/resume', async (c) => {
  const owner = c.get('user').sub
  const body = await c.req.json<Body>().catch(() => ({}) as Body)
  const conversationId = typeof body.conversationId === 'string' ? body.conversationId : ''
  if (!(await ownsConversation(c.get('db'), owner, conversationId))) {
    return c.json({ error: 'not_found', message: 'This chat is not here any more.' }, 404)
  }
  await resumeQueue(c.get('db'), owner, conversationId).run()
  return answer(c, conversationId, await listPromptQueue(c.get('db'), owner, conversationId))
})

queue.patch('/:id', async (c) => {
  const owner = c.get('user').sub
  const itemId = c.req.param('id')
  const body = await c.req.json<Body>().catch(() => ({}) as Body)
  const conversationId = typeof body.conversationId === 'string' ? body.conversationId : ''
  if (!conversationId) return c.json({ error: 'conversation', message: 'Say which chat.' }, 400)
  if (!(await ownsConversation(c.get('db'), owner, conversationId))) {
    return c.json({ error: 'not_found', message: 'This chat is not here any more.' }, 404)
  }
  try {
    if (body.content !== undefined) {
      if (typeof body.content !== 'string') return c.json({ error: 'content', message: 'The prompt must be text.' }, 400)
      const content = await checkPrompt(c.env, c.get('db'), owner, conversationId, body.content, { itemId })
      const items = await editPromptInQueue(c.get('db'), owner, conversationId, itemId, content, body.approvals === 'ask' ? 'ask' : 'person')
      if (!items) return c.json({ error: 'not_found', message: 'That queued prompt is no longer here.' }, 404)
      return answer(c, conversationId, items)
    }
    if (body.position !== undefined) {
      if (typeof body.position !== 'number' || !Number.isFinite(body.position)) {
        return c.json({ error: 'position', message: 'Position must be a number.' }, 400)
      }
      const items = await movePromptInQueue(c.get('db'), owner, conversationId, itemId, body.position)
      if (!items) return c.json({ error: 'not_found', message: 'That queued prompt is no longer here.' }, 404)
      return answer(c, conversationId, items)
    }
    return c.json({ error: 'queue', message: 'Nothing to change.' }, 400)
  } catch (error) {
    return c.json({ error: 'queue', message: error instanceof Error ? error.message : 'Could not change that prompt.' }, 400)
  }
})

queue.delete('/:id', async (c) => {
  const owner = c.get('user').sub
  const itemId = c.req.param('id')
  const conversationId = c.req.query('conversationId') ?? ''
  if (!conversationId) return c.json({ error: 'conversation', message: 'Say which chat.' }, 400)
  if (!(await ownsConversation(c.get('db'), owner, conversationId))) {
    return c.json({ error: 'not_found', message: 'This chat is not here any more.' }, 404)
  }
  const items = await removePromptFromQueue(c.get('db'), owner, conversationId, itemId)
  if (!items) return c.json({ error: 'not_found', message: 'That queued prompt is no longer here.' }, 404)
  return answer(c, conversationId, items)
})

queue.delete('/', async (c) => {
  const owner = c.get('user').sub
  const conversationId = c.req.query('conversationId') ?? ''
  if (!conversationId) return c.json({ error: 'conversation', message: 'Say which chat.' }, 400)
  if (!(await ownsConversation(c.get('db'), owner, conversationId))) {
    return c.json({ error: 'not_found', message: 'This chat is not here any more.' }, 404)
  }
  await clearPromptQueue(c.get('db'), owner, conversationId)
  return answer(c, conversationId, [])
})
