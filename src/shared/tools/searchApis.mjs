// Paid web-search APIs, configured in Settings.
//
// A search tries every enabled entry in the order the person arranged: one
// provider, several keys, whichever answers first. When none of them gives a
// result, the caller's built-in search is used, so search keeps working with no
// APIs configured. Where the entries and their keys are kept is the caller's:
// files and the system's key manager on a computer (electron/search-apis.mjs),
// an account's own database elsewhere (src/worker/cloud/accountApp.ts). An
// entry has its key or, in `ref`, the name it has in the key manager; with
// both, the key is the newer one.

import { oneLine, readPage, searchEvidence, SEARCH_PROVIDERS, searchWith } from './pages.mjs'

const MAX_ENTRIES = 12
const MAX_KEY = 512
const TOTAL_BUDGET = 60_000

const isProvider = (value) => typeof value === 'string' && Object.hasOwn(SEARCH_PROVIDERS, value)

const describe = (entry, index) => `${SEARCH_PROVIDERS[entry.provider].name}${entry.label ? ` (${entry.label})` : ` #${index + 1}`}`

const sanitize = (entry) => ({
  id: entry.id,
  provider: entry.provider,
  label: entry.label,
  cx: entry.cx,
  enabled: entry.enabled,
  hasKey: Boolean(entry.key || entry.ref),
  keyHint: entry.key ? entry.key.slice(-4) : entry.hint,
})

/** `existing` are the saved entries, or null while the file itself is read. */
function validate(raw, existing) {
  if (!Array.isArray(raw)) throw new Error('The search API list is not valid.')
  if (raw.length > MAX_ENTRIES) throw new Error(`You can add up to ${MAX_ENTRIES} search APIs.`)
  const byId = new Map((existing ?? []).map((entry) => [entry.id, entry]))
  const ids = new Set()
  const keys = new Set()
  return raw.map((item, index) => {
    if (!item || typeof item !== 'object') throw new Error(`Search API ${index + 1} is not valid.`)
    if (!isProvider(item.provider)) throw new Error(`Search API ${index + 1} has an unknown provider.`)
    const provider = item.provider
    let id = typeof item.id === 'string' && /^[A-Za-z0-9_-]{6,64}$/.test(item.id) ? item.id : crypto.randomUUID()
    while (ids.has(id)) id = crypto.randomUUID()
    ids.add(id)
    const known = existing ? byId.get(id) : { provider, key: '', ref: oneLine(item.ref, 200), hint: oneLine(item.hint, 4) }
    const previous = known?.provider === provider ? known : null
    const typedKey = typeof item.key === 'string' ? item.key.trim() : ''
    const key = typedKey || previous?.key || ''
    // A new key gets a name in the key manager again when it is saved.
    const ref = typedKey && existing ? '' : (previous?.ref ?? '')
    if (!key && !ref) throw new Error(`Add an API key for ${SEARCH_PROVIDERS[provider].name}.`)
    if (key && (key.length < 8 || key.length > MAX_KEY || /\s/.test(key))) throw new Error(`The ${SEARCH_PROVIDERS[provider].name} API key is not valid.`)
    if (key && keys.has(`${provider}:${key}`)) throw new Error(`That ${SEARCH_PROVIDERS[provider].name} key is already in the list.`)
    keys.add(`${provider}:${key}`)
    const label = oneLine(item.label, 60)
    const cx = provider === 'google' ? oneLine(item.cx, 200) : ''
    if (provider === 'google' && !/^[\w:-]{3,200}$/.test(cx)) {
      throw new Error('Google also needs the Programmable Search Engine ID (cx).')
    }
    return { id, provider, label, key, ref, hint: key ? key.slice(-4) : (previous?.hint ?? ''), cx, enabled: item.enabled !== false }
  })
}

async function readConfig(store) {
  try {
    const text = await store.read()
    if (text === null) return []
    const raw = JSON.parse(text)
    if (!raw || !Array.isArray(raw.entries)) throw new Error('The search API settings file has no entries list.')
    return validate(raw.entries, null)
  } catch (error) {
    if (error instanceof Error && error.message.startsWith('You can add')) throw error
    throw new Error(`Could not read the search API settings: ${error?.message ?? error}`)
  }
}

/** `leaving` names entries of the key manager that could not be deleted yet. */
const writeConfig = (store, entries, leaving = []) => store.write(`${JSON.stringify({ version: 1, entries, ...(leaving.length ? { leaving } : {}) }, null, 2)}\n`)

async function readLeaving(store) {
  const { leaving } = await store.read().then((text) => JSON.parse(text ?? '{}')).catch(() => ({}))
  return Array.isArray(leaving) ? leaving.filter((ref) => typeof ref === 'string') : []
}

/**
 * `store` keeps the text of the settings: `read` gives null when there is none,
 * `write` replaces it whole, `tidy` clears up after an earlier run. `keys` is
 * the key manager, or none, and `keyRef` names a key there. `fallback` is the
 * built-in search.
 *
 * @param {{
 *   store: { read(): Promise<string | null>, write(text: string): Promise<void>, tidy?(): Promise<void> },
 *   fallback: (ask: { query: string, max: number, depth: 'auto' | 'deep' }) => Promise<any>,
 *   keyRef: (name: string, id: string) => string,
 *   keys?: { status(): Promise<{ kind: string }>, get(ref: string): Promise<string | null>, set(ref: string, value: string): Promise<unknown>, remove(ref: string): Promise<unknown> } | null,
 *   log?: (line: string) => void,
 *   fetchImpl?: typeof fetch,
 *   readPage?: (url: string) => Promise<string>,
 * }} options
 */
export function createSearchApis({ store: settings, fallback, keyRef, keys = null, log = () => {}, fetchImpl = fetch, readPage: readPageImpl }) {
  const readPageFn = readPageImpl ?? ((url) => readPage(url, fetchImpl))

  const redact = (error, entry) => {
    let message = String(error?.message ?? error ?? 'Search failed.')
    if (entry?.key) message = message.split(entry.key).join('[key]')
    return message.replace(/\s+/g, ' ').slice(0, 400)
  }

  async function list() {
    const entries = await readConfig(settings)
    return { entries: entries.map(sanitize), max: MAX_ENTRIES }
  }

  // One change of the file at a time.
  let last = Promise.resolve()
  /** @template T @param {() => Promise<T>} work @returns {Promise<T>} */
  const inTurn = (work) => {
    const next = last.then(work)
    last = next.catch(() => {})
    return next
  }

  const keyOf = async (entry) => {
    if (entry.key) return entry.key
    const key = await keys?.get(entry.ref)
    if (!key) throw new Error("Its key is not in the system's key manager any more. Type it in again.")
    return key
  }
  /** The entry with its key in the key manager, or as it was when that does not take it. */
  async function moved(entry) {
    if (!entry.key || !keys || (await keys.status()).kind === 'none') return entry
    const ref = entry.ref || keyRef(`${SEARCH_PROVIDERS[entry.provider].name}${entry.label ? ` ${entry.label}` : ''}`, entry.id)
    try {
      await keys.set(ref, entry.key)
      return { ...entry, key: '', ref }
    } catch {
      return { ...entry, ref }
    }
  }
  /** Saves the entries. What only the old ones named goes from the key manager afterwards; the number of those still in there. */
  async function store(entries, existing) {
    const named = new Set(entries.map((entry) => entry.ref))
    const old = [...new Set([...(await readLeaving(settings)), ...existing.map((entry) => entry.ref)])].filter((ref) => ref && !named.has(ref))
    await writeConfig(settings, entries, old)
    const left = []
    for (const ref of old) if (!(await keys?.remove(ref).then(() => true, () => false))) left.push(ref)
    if (left.length < old.length) await writeConfig(settings, entries, left)
    if (left.length) log('[search] an old key could not be deleted from the key manager yet')
    return left.length
  }

  /** Moves keys out of the settings file and ends what an earlier run left, at the start of the app. */
  const moveKeys = () =>
    inTurn(async () => {
      await settings.tidy?.()
      const existing = await readConfig(settings)
      if (!keys || (!existing.some((entry) => entry.key) && !(await readLeaving(settings)).length)) return
      const entries = []
      for (const entry of existing) entries.push(await moved(entry))
      await store(entries, existing)
    })
  /** Forgets every search API, together with the keys of the providers. */
  const forgetAll = () => inTurn(async () => store([], await readConfig(settings).catch(() => [])))

  const save = (input) => inTurn(() => saveNow(input))
  async function saveNow(input) {
    const existing = await readConfig(settings).catch(() => [])
    let entries = validate(input, existing)
    // A key that was typed again is compared with those in the key manager, as far as they open.
    for (const typed of entries.filter((entry) => entry.key && !entry.ref)) {
      for (const other of entries) {
        if (other === typed || other.key || other.provider !== typed.provider || other.hint !== typed.hint) continue
        if ((await keyOf(other).catch(() => null)) === typed.key) throw new Error(`That ${SEARCH_PROVIDERS[typed.provider].name} key is already in the list.`)
      }
    }
    const kept = []
    for (const entry of entries) kept.push(await moved(entry))
    entries = kept
    if (!entries.length && existing.length) {
      // Removing everything is allowed: search returns to the built-in system.
      log('[search] all paid search APIs removed; using the built-in search')
    }
    await store(entries, existing)
    return { entries: entries.map(sanitize), max: MAX_ENTRIES }
  }

  const run = ({ provider, key, cx }, query, max, depth) => searchWith(provider, key, query, { cx, max, depth, fetchImpl })
  /** Reads the key for this one use, into the entry, so an error can be cleared of it. */
  const withKey = async (entry) => void (entry.key = await keyOf(entry))

  async function test(id) {
    const entries = await readConfig(settings)
    const entry = entries.find((item) => item.id === id)
    if (!entry) throw new Error('That search API is no longer saved.')
    const started = Date.now()
    try {
      await withKey(entry)
      const results = await run(entry, 'OpenAI', 3)
      return {
        ok: true,
        provider: entry.provider,
        name: describe(entry, entries.indexOf(entry)),
        count: results.length,
        ms: Date.now() - started,
      }
    } catch (error) {
      return {
        ok: false,
        provider: entry.provider,
        name: describe(entry, entries.indexOf(entry)),
        error: redact(error, entry),
        ms: Date.now() - started,
      }
    }
  }

  async function search(input) {
    const query = typeof input?.query === 'string' ? input.query.trim() : ''
    if (!query) throw new Error('A search query is required.')
    const max = Math.min(10, Math.max(1, Number(input?.max) || Number(input?.max_results) || 6))
    const depth = input?.depth === 'deep' ? 'deep' : 'auto'
    let entries = []
    try {
      entries = (await readConfig(settings)).filter((entry) => entry.enabled)
    } catch (error) {
      log(`[search] settings unavailable: ${error?.message ?? error}`)
    }
    let attempted = 0
    const started = Date.now()
    for (const entry of entries) {
      // Many failing keys must not hold the tool open for minutes before the
      // built-in search gets its turn.
      if (Date.now() - started > TOTAL_BUDGET) {
        log('[search] time budget spent; using the built-in search')
        break
      }
      attempted++
      try {
        await withKey(entry)
        const results = await run(entry, query, max, depth)
        log(`[search] ${describe(entry, attempted - 1)} answered${depth === 'deep' ? ' in deep mode' : ''}`)
        return await searchEvidence(query, { name: SEARCH_PROVIDERS[entry.provider].name, results }, readPageFn)
      } catch (error) {
        log(`[search] ${describe(entry, attempted - 1)} failed: ${redact(error, entry)}`)
      }
    }
    if (attempted) log('[search] every configured API failed; using the built-in search')
    const builtIn = await fallback({ query, max, depth })
    if (typeof builtIn === 'string') return builtIn
    return await searchEvidence(query, builtIn, readPageFn)
  }

  return { list, save, test, search, moveKeys, forgetAll }
}
