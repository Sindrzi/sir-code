// GET  /api/conversations/:id/file                 the whole chat as a file
// POST /api/conversations/import                   one such file, as a new chat
// GET  /api/conversations/known/:id                whether a chat of that id is here, itself or imported
// GET  /api/conversations/:id/pictures/:pictureId  a picture an imported chat brought along

import { Hono } from 'hono'

import { ChatFileError, pictureData, readChatFile, tooLargeFile } from '../../shared/chatFile'
import { fromBase64 } from '../apiTools'
import { privateJson } from '../auth'
import { exportChat, importChat, mostChatFile } from '../chatFiles'
import { keptPicture } from '../mentionSources'
import type { AppContext } from '../env'

export const chatFiles = new Hono<AppContext>()

chatFiles.get('/known/:id', async (c) => {
  const known = c.req.param('id')
  const row = await c.get('db').prepare(`SELECT 1 FROM conversations WHERE owner_sub = ? AND (id = ? OR imported_from = ?) LIMIT 1`).bind(c.get('user').sub, known, known).first()
  return privateJson(c, { here: Boolean(row) })
})

chatFiles.get('/:id/file', async (c) => {
  try {
    const found = await exportChat(c.env, c.get('db'), c.get('user').sub, c.req.param('id'))
    if (!found) return c.json({ error: 'not_found', message: 'This chat no longer exists.' }, 404)
    return c.body(found.file, 200, {
      'content-type': 'application/json; charset=utf-8',
      'content-disposition': 'attachment',
      'cache-control': 'private, no-store',
      'x-content-type-options': 'nosniff',
      ...(found.missingPictures ? { 'x-sircode-missing-pictures': String(found.missingPictures) } : {}),
    })
  } catch (error) {
    if (error instanceof ChatFileError) return c.json({ error: 'too_large', message: error.message }, 413)
    throw error
  }
})

/** The body as text, read only as far as a file may go. Null when it is longer. */
export async function bodyText(request: Request, most: number): Promise<string | null> {
  if (Number(request.headers.get('content-length') ?? 0) > most) return null
  if (!request.body) return ''
  const reader = request.body.getReader()
  const decoder = new TextDecoder()
  const parts: string[] = []
  let size = 0
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    size += value.byteLength
    if (size > most) {
      await reader.cancel()
      return null
    }
    parts.push(decoder.decode(value, { stream: true }))
  }
  parts.push(decoder.decode())
  return parts.join('')
}

chatFiles.post('/import', async (c) => {
  try {
    const most = mostChatFile(c.env)
    const text = await bodyText(c.req.raw, most)
    if (text === null) return c.json({ error: 'too_large', message: tooLargeFile(most) }, 413)
    return privateJson(c, { conversation: await importChat(c.env, c.get('db'), c.get('user').sub, readChatFile(text)) })
  } catch (error) {
    if (error instanceof ChatFileError) return c.json({ error: 'file', message: error.message }, 400)
    console.error('Could not import a chat', error)
    return c.json({ error: 'import', message: 'This chat could not be saved, and nothing of it was kept. Try again.' }, 500)
  }
})

chatFiles.get('/:id/pictures/:pictureId', async (c) => {
  const picture = pictureData(await keptPicture(c.get('db'), c.get('user').sub, c.req.param('id'), c.req.param('pictureId')))
  if (!picture) return c.json({ error: 'not_found', message: 'This picture is not here.' }, 404)
  return c.body(fromBase64(picture.base64) as Uint8Array<ArrayBuffer>, 200, { 'content-type': picture.mediaType, 'cache-control': 'private, max-age=86400', 'x-content-type-options': 'nosniff' })
})
