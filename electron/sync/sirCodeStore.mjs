// Another Sir Code as a place for chats (stores.mjs). Apart from the other
// places, because the cloud uses it too and has neither files nor a network of its own.

import { Changed, TooLarge } from './engine.mjs'

const NAME = /^[0-9a-f]{40}$/

/** Another Sir Code: the service of an account, or a computer in the same network (lan.mjs). `request` sends one and `headersFor` signs it. */
export function sirCodeStore({ base, where, request, headersFor = () => ({}) }) {
  const ask = async (file, method, headers = {}, body) => request(`${base}${file}`, { method, headers: { ...headers, ...(await headersFor(method, file, headers, body)) }, body }, where)
  let last = { etag: '', items: [] }
  return {
    async list() {
      const response = await ask('/chats', 'GET', last.etag ? { 'if-none-match': last.etag } : {})
      if (response.status === 304) return last.items
      if (!response.ok) throw Object.assign(new Error(`${where} did not list the chats (${response.status}).`), { offline: true })
      const items = (await response.json()).items.filter((entry) => NAME.test(entry?.name) && typeof entry.etag === 'string')
      last = { etag: response.headers.get('etag') ?? '', items }
      return items
    },
    async get(name) {
      const response = await ask(`/chats/${name}`, 'GET')
      if (response.status === 404) return (await response.body?.cancel(), null)
      if (!response.ok) throw new Error(`${where} did not give a chat (${response.status}).`)
      return { etag: response.headers.get('etag') ?? '', bytes: Buffer.from(await response.arrayBuffer()) }
    },
    async put(name, bytes, over) {
      if (!NAME.test(name)) throw new Error('This is not the name of a chat.')
      const response = await ask(`/chats/${name}`, 'PUT', { 'content-type': 'application/octet-stream', ...(over ? { 'if-match': over } : { 'if-none-match': '*' }) }, bytes)
      const said = await response.json().catch(() => null)
      if (response.status === 412) throw new Changed()
      if (response.status === 413 || response.status === 507) throw new TooLarge(said?.message ?? `This chat is too large for ${where}.`)
      if (!response.ok) throw new Error(said?.message ?? `${where} did not take a chat (${response.status}).`)
      return said.etag
    },
  }
}
