// The chats of this computer for the sync, over the app's own server.

/** `request` is localRequest of electron/remote/request.mjs. */
export function localChats(request) {
  const ask = async (path, init) => {
    const response = await request(path, init)
    if (response.ok || response.status === 404) return response
    const said = await response.json().catch(() => null)
    throw Object.assign(new Error(said?.message ?? `The app answered ${response.status}.`), { code: said?.error })
  }
  const json = (method, value) => ({ method, headers: { 'content-type': 'application/json' }, body: Buffer.from(JSON.stringify(value)) })
  const at = (id) => `/sync/chats/${encodeURIComponent(id)}`
  return {
    list: async () => (await (await ask('/sync/chats')).json()).items,
    /** The chat as it travels, or null when it is not here. */
    async get(id) {
      const response = await ask(at(id))
      if (response.status !== 404) return Buffer.from(await response.arrayBuffer())
      await response.body?.cancel()
      return null
    },
    /** Its stamp afterwards. */
    put: async (id, bytes) => (await (await ask(at(id), { method: 'PUT', headers: { 'content-type': 'application/octet-stream' }, body: Buffer.from(bytes) })).json()).stamp,
    copy: async (id, title) => (await (await ask(`${at(id)}/copy`, json('POST', { title }))).json()).id,
    remove: async (id) => void (await (await ask(at(id), { method: 'DELETE' })).json()),
    state: async (place) => (await (await ask(`/sync/state/${place}`)).json()).items,
    remember: async (place, change) => void (await (await ask(`/sync/state/${place}`, json('PUT', change))).json()),
    forget: async (place) => void (await (await ask(`/sync/state/${place}`, { method: 'DELETE' })).json()),
  }
}
