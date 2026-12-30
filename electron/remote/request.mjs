// One request from a phone, performed on the app's own server with the local
// key. Plain `http` rather than `fetch`: fetch gives up on a reply that is
// silent for five minutes, and a chat may wait longer for the person.

import http from 'node:http'
import { Readable } from 'node:stream'

import { KEY_HEADER } from '../local-key.mjs'

/** `origin` is the app's address; every request goes there and nowhere else. */
export const localRequest =
  ({ origin, key }) =>
  (path, { method = 'GET', headers = {}, body, signal } = {}) =>
    new Promise((resolve, reject) => {
      // The path is only ever appended, and what the parser makes of it must
      // still be the app: the key below must not reach another server.
      const url = new URL(`${origin}/api${path}`)
      if (!path.startsWith('/') || url.origin !== origin || !url.pathname.startsWith('/api/') || url.username || url.password) throw new Error('This request does not go to Sir Code')
      const request = http.request(
        url,
        {
          method,
          signal,
          headers: { ...headers, ...(method === 'GET' ? {} : { 'content-length': body?.length ?? 0 }), origin, [KEY_HEADER]: key },
        },
        (response) => {
          const { statusCode: status = 502 } = response
          const empty = [204, 205, 304].includes(status)
          if (empty) response.resume()
          const named = Object.entries(response.headers).filter(([, value]) => typeof value === 'string')
          resolve(new Response(empty ? null : Readable.toWeb(response), { status, headers: Object.fromEntries(named) }))
        },
      )
      request.on('error', reject)
      request.end(method === 'GET' ? undefined : body)
    })
