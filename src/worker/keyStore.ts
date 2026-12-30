// The keys of AI providers and the tokens of sign-ins. In the desktop app they
// are in the system's own key manager, and the database has only `key_ref`, the
// name of the entry. Without one they stay in their columns, as in the browser
// version and in the cloud.
//
// One rule tells which counts: a value in the columns is the newer one. So a
// token that the key manager did not take is safe in the database, and is moved
// the next time.

import { isGone, keyRef, leftText, storeReason, type KeysPlace, type KeyStoreCode, type KeyStoreStatus } from '../shared/keyStore'
import { takeLock } from './dbLock'
import { now } from './db'
import type { Env } from './env'
import { pause, replies } from './replyRegistry'
import { scoped, scopedValue } from './scope'
import { callService, type ServiceEnv } from './service'

/** Its message is for the person; it never has a value in it. */
export class KeyStoreError extends Error {
  constructor(
    readonly code: KeyStoreCode,
    message: string = storeReason(code),
  ) {
    super(message)
  }
}

const KEPT_FOR = 10 * 60_000
/** Long enough for somebody to unlock the key manager. */
const WAIT = 60_000

const memory = scoped(() => new Map<string, { value: string; until: number }>())
/** Drops what was in memory for ten minutes. Every request to the app calls it, and the scheduler sends one each minute. */
export function forgetOldKeys(at = now()): void {
  for (const [ref, { until }] of memory) if (until <= at) memory.delete(ref)
}

async function ask<T>(env: ServiceEnv, action: string, body: object, wait = WAIT): Promise<T> {
  // The cloud keeps its keys in a way of its own.
  if (env.SERVICE) throw new KeyStoreError('missing')
  let answer: T & { error?: string; code?: KeyStoreCode }
  try {
    const response = await callService(env, `/keys/${action}`, { json: body, signal: AbortSignal.timeout(wait) })
    answer = (await response.json()) as typeof answer
    if (!response.ok) throw new Error('refused')
  } catch (error) {
    // The error could quote the request, so it goes nowhere.
    throw new KeyStoreError((error as Error | null)?.name === 'TimeoutError' ? 'waiting' : 'offline')
  }
  if (answer.error !== undefined) throw new KeyStoreError(answer.code ?? 'failed', answer.error)
  return answer
}

export const keyStore = (env: ServiceEnv) => ({
  /** `fresh` asks the key manager also when the value is in memory. */
  async get(ref: string, { fresh = false } = {}): Promise<string | null> {
    forgetOldKeys()
    const known = memory.get(ref)
    if (known && !fresh) return known.value
    const { value } = await ask<{ value: string | null }>(env, 'get', { ref })
    if (value !== null) memory.set(ref, { value, until: now() + KEPT_FOR })
    return value
  },
  async set(ref: string, value: string): Promise<void> {
    memory.delete(ref)
    await ask(env, 'set', { ref, value })
    memory.set(ref, { value, until: now() + KEPT_FOR })
  },
  async remove(ref: string): Promise<void> {
    memory.delete(ref)
    await ask(env, 'remove', { ref })
  },
  status: (): Promise<KeyStoreStatus & { code?: KeyStoreCode }> =>
    ask<KeyStoreStatus & { code?: KeyStoreCode }>(env, 'status', {}, 5_000).catch((error: KeyStoreError) => ({ kind: 'none', reason: error.message, code: error.code })),
})

type KeyEnv = ServiceEnv & Pick<Env, 'DB'>

// What the rows cannot say of an entry: that it was not there when it was asked
// for, or that it has still to be deleted.
const note = (db: D1Database, ref: string, what: 'gone' | 'drop') =>
  db.prepare(`INSERT INTO key_notes (ref, note) VALUES (?, ?) ON CONFLICT(ref) DO UPDATE SET note = excluded.note`).bind(ref, what).run()
const unnote = (db: D1Database, ref: string) => db.prepare(`DELETE FROM key_notes WHERE ref = ?`).bind(ref).run()
/** New entries whose row is not saved yet: they have a note, but are not to be deleted while this app runs. */
const entering = scoped(() => new Set<string>())
const toDrop = async (db: D1Database) => (await db.prepare(`SELECT ref FROM key_notes WHERE note = 'drop'`).all<{ ref: string }>()).results.map(({ ref }) => ref).filter((ref) => !entering.has(ref))
/** The entries that were not in the key manager when they were last asked for. */
export const goneRefs = async (db: D1Database): Promise<Set<string>> => new Set((await db.prepare(`SELECT ref FROM key_notes WHERE note = 'gone'`).all<{ ref: string }>()).results.map(({ ref }) => ref))

const REMOVED = "This key is no longer in the system's key manager. Remove the connection in Settings → AI providers and add it again."
const SIGNED_OUT = "This sign-in is no longer in the system's key manager. Sign in once more in Settings → AI providers to use it again."

/** The value of an entry that has to be there. */
async function valueOf(env: KeyEnv, ref: string, lost: string, options?: { fresh?: boolean }): Promise<string> {
  const value = await keyStore(env).get(ref, options)
  if (value !== null) {
    // Only that it was gone. One that has to be deleted still has to be.
    if (env.DB) await env.DB.prepare(`DELETE FROM key_notes WHERE ref = ? AND note = 'gone'`).bind(ref).run()
    return value
  }
  if (env.DB) await note(env.DB, ref, 'gone')
  throw new KeyStoreError('damaged', lost)
}

/** A key as a row has it: in its column, or in the key manager under `ref`. */
export const readKey = async (env: KeyEnv, stored: string, ref: string): Promise<string> => (stored || !ref ? stored : valueOf(env, ref, REMOVED))

/** Puts a key where keys go now, and says what the row has to hold. */
export async function keepKey(env: ServiceEnv, ref: string, value: string): Promise<{ stored: string; ref: string }> {
  if (!value) return { stored: '', ref: '' }
  const { kind } = env.SERVICE ? { kind: 'none' } : await keyStore(env).status()
  if (kind === 'none') return { stored: value, ref: '' }
  try {
    await keyStore(env).set(ref, value)
    return { stored: '', ref }
  } catch {
    // Named all the same: the system may still take it, late, and then it has to go with the connection.
    return { stored: value, ref }
  }
}

/** Deletes an entry. Throws while the key manager refuses; without one to ask, it goes when there is one again. */
export async function dropKey(env: ServiceEnv, db: D1Database, ref: string): Promise<void> {
  if (!ref || env.SERVICE) return
  try {
    await keyStore(env).remove(ref)
  } catch (error) {
    if (!isGone((error as KeyStoreError).code)) throw error
    return void (await note(db, ref, 'drop'))
  }
  await unnote(db, ref)
}
/** The same where nobody waits for it: what is refused now is deleted later. */
export const dropLater = (env: ServiceEnv, db: D1Database, ref: string): Promise<unknown> => dropKey(env, db, ref).catch(() => note(db, ref, 'drop'))

/** Deletes a key and the row that names it. A move or a renewal that runs meanwhile may have written the entry anew, so it is deleted once more. */
export async function dropWithRow(env: ServiceEnv, db: D1Database, ref: string, deleteRow: () => Promise<unknown>): Promise<void> {
  await dropKey(env, db, ref)
  await deleteRow()
  await dropLater(env, db, ref)
}

// --- Sign-ins --------------------------------------------------------------

type SignInTable = 'chatgpt_accounts' | 'opencode_accounts'

/**
 * Keeps the tokens of a new sign-in and saves the row that names them. A stop
 * at any point, or another sign-in at the same time, leaves no entry that
 * nobody knows: each one has its note until its row is there, and the one that
 * the row had before gets its note in the same step.
 */
export async function enterTokens(env: ServiceEnv, db: D1Database, owner: string, table: SignInTable, tokens: Tokens, save: (kept: Awaited<ReturnType<typeof keepTokens>>) => D1PreparedStatement[]): Promise<void> {
  const ref = await signInRef(db, table === 'chatgpt_accounts' ? 'ChatGPT' : 'OpenCode')
  entering.add(ref)
  try {
    await note(db, ref, 'drop')
    const kept = await keepTokens(env, ref, tokens)
    const [before] = await db.batch<{ ref: string }>([
      db
        .prepare(`INSERT INTO key_notes (ref, note) SELECT key_ref, 'drop' FROM ${table} WHERE owner_sub = ? AND key_ref <> '' ON CONFLICT(ref) DO UPDATE SET note = excluded.note RETURNING ref`)
        .bind(owner),
      ...save(kept),
      db.prepare(`DELETE FROM key_notes WHERE ref = ?`).bind(ref),
    ])
    for (const old of before.results) await dropLater(env, db, old.ref)
  } finally {
    entering.delete(ref)
  }
}

/** Deletes the row of a sign-in as it was read, also after a renewal or a move, but not that of a newer sign-in. Without a key manager both have no `key_ref`. */
export const deleteSignIn = (db: D1Database, table: SignInTable, owner: string, row: { key_ref: string; updated_at: number } | null): D1PreparedStatement =>
  db.prepare(`DELETE FROM ${table} WHERE owner_sub = ? AND ((key_ref <> '' AND key_ref = ?) OR updated_at = ?)`).bind(owner, row?.key_ref ?? null, row?.updated_at ?? null)

export type Tokens = { access: string; refresh: string; id?: string }
/** The tokens of a sign-in are one entry, so none of them is ever newer than the others. */
type SignInRow = { access_token: string; refresh_token: string; id_token?: string; key_ref: string }

export async function readTokens(env: KeyEnv, row: SignInRow, options?: { fresh?: boolean }): Promise<Tokens> {
  if (row.access_token || !row.key_ref) return { access: row.access_token, refresh: row.refresh_token, id: row.id_token ?? '' }
  try {
    return JSON.parse(await valueOf(env, row.key_ref, SIGNED_OUT, options)) as Tokens
  } catch (error) {
    throw error instanceof KeyStoreError ? error : new KeyStoreError('damaged')
  }
}

/** The same for new tokens, as the columns of the row. */
export async function keepTokens(env: ServiceEnv, ref: string, tokens: Tokens): Promise<{ access: string; refresh: string; id: string; ref: string }> {
  const kept = await keepKey(env, ref, JSON.stringify(tokens))
  return kept.stored ? { access: tokens.access, refresh: tokens.refresh, id: tokens.id ?? '', ref: kept.ref } : { access: '', refresh: '', id: '', ref: kept.ref }
}

/**
 * The columns after a renewal. Tokens that were still in the database stay in
 * it until the move takes them: were they put in the key manager here, a stop
 * before the columns are emptied would leave the spent ones as the newer ones.
 */
export const renewedTokens = async (env: ServiceEnv, row: SignInRow, tokens: Tokens): Promise<{ access: string; refresh: string; id: string }> =>
  row.access_token || !row.key_ref ? { access: tokens.access, refresh: tokens.refresh, id: tokens.id ?? '' } : keepTokens(env, row.key_ref, tokens)

/** A renewal at its slowest: the provider's answer, and a window of the system that waits for the person. */
export const WAIT_FOR_RENEWAL = WAIT + 40_000

/**
 * Saves what `renewedTokens` gave with a statement that only touches the row as
 * it was read. When the person signed out or in again meanwhile, the entry
 * belongs to nothing any more and goes too.
 */
export async function storeRenewed(env: ServiceEnv, db: D1Database, owner: string, row: { key_ref: string; updated_at: number }, next: { access: string }, save: (at: number) => D1PreparedStatement): Promise<void> {
  const { meta } = await save(Math.max(now(), row.updated_at + 1)).run()
  if (!meta.changes && !next.access && !(await isNamed(db, owner, row.key_ref))) await dropLater(env, db, row.key_ref)
}

/** The id of this database, made at the first use. The names of its entries have it, because another copy of the app has the same key manager. */
async function placeOf(db: D1Database): Promise<string> {
  await db.prepare(`INSERT OR IGNORE INTO key_place (one, id) VALUES (1, ?)`).bind(crypto.randomUUID().slice(0, 8)).run()
  return (await db.prepare(`SELECT id FROM key_place`).first<{ id: string }>())!.id
}
export const connectionRef = async (db: D1Database, name: string, id: string) => keyRef(name, `${await placeOf(db)}-${id}`)
/** A new name for every sign-in, so what still runs for an earlier one never writes over it. */
const signInRef = (db: D1Database, name: 'ChatGPT' | 'OpenCode') => connectionRef(db, name, crypto.randomUUID().slice(0, 8))

// --- Moving ----------------------------------------------------------------

/** A key that is still in the database. The two statements only touch the row while it has this value. */
type Left = { ref: string; value: string; name: D1PreparedStatement; empty: D1PreparedStatement }

async function keysLeft(db: D1Database, owner: string): Promise<Left[]> {
  const [place, connections, chatgpt, opencode] = await Promise.all([
    placeOf(db),
    db.prepare(`SELECT id, name, api_key, key_ref FROM ai_connections WHERE owner_sub = ? AND api_key <> ''`).bind(owner).all<{ id: string; name: string; api_key: string; key_ref: string }>(),
    db.prepare(`SELECT access_token, refresh_token, id_token, key_ref FROM chatgpt_accounts WHERE owner_sub = ? AND access_token <> ''`).bind(owner).first<SignInRow>(),
    db.prepare(`SELECT access_token, refresh_token, key_ref FROM opencode_accounts WHERE owner_sub = ? AND access_token <> ''`).bind(owner).first<SignInRow>(),
  ])
  const signIn = (table: SignInTable, name: 'ChatGPT' | 'OpenCode', row: SignInRow | null): Left[] => {
    if (!row) return []
    const ref = row.key_ref || keyRef(name, `${place}-${crypto.randomUUID().slice(0, 8)}`)
    const same = `WHERE owner_sub = ? AND access_token = ? AND refresh_token = ?`
    const of = [owner, row.access_token, row.refresh_token]
    return [
      {
        ref,
        value: JSON.stringify({ access: row.access_token, refresh: row.refresh_token, ...(row.id_token === undefined ? {} : { id: row.id_token }) } satisfies Tokens),
        name: db.prepare(`UPDATE ${table} SET key_ref = ? ${same}`).bind(ref, ...of),
        empty: db.prepare(`UPDATE ${table} SET access_token = '', refresh_token = ''${row.id_token === undefined ? '' : `, id_token = ''`} ${same}`).bind(...of),
      },
    ]
  }
  return [
    ...connections.results.map(({ id, name, api_key, key_ref }): Left => {
      const ref = key_ref || keyRef(name, `${place}-${id}`)
      return {
        ref,
        value: api_key,
        name: db.prepare(`UPDATE ai_connections SET key_ref = ? WHERE owner_sub = ? AND id = ? AND api_key = ?`).bind(ref, owner, id, api_key),
        empty: db.prepare(`UPDATE ai_connections SET api_key = '' WHERE owner_sub = ? AND id = ? AND api_key = ?`).bind(owner, id, api_key),
      }
    }),
    ...signIn('chatgpt_accounts', 'ChatGPT', chatgpt),
    ...signIn('opencode_accounts', 'OpenCode', opencode),
  ]
}

/** How often a request looks whether something is left to do, and when it tries again to clean a file that was in use. */
const LOOK_EVERY = 30_000
const CLEAN_AGAIN = 5 * 60_000
/** When to look next. After the key manager refused, not before the next start or until the person asks. */
const nextLook = scopedValue(() => 0)
const nextClean = scopedValue(() => 0)
/** How many moves were refused, and the last refusal: for a click that waited for that move. */
const refusals = scopedValue(() => ({ count: 0, last: null as unknown }))

/** Remembers that a key is taken out of a column, until its text is gone from the disk as well. For the same batch as the statement that does it. */
export function mustClean(db: D1Database, owner: string): D1PreparedStatement {
  nextClean.set(0)
  return db.prepare(`INSERT INTO key_moves (owner_sub, to_clean) VALUES (?, 1) ON CONFLICT(owner_sub) DO UPDATE SET to_clean = to_clean + 1`).bind(owner)
}

/** Takes the old text of moved and deleted keys off the disk. While a reply runs it waits, because the database is closed to others for a moment. */
async function clean(env: Env, db: D1Database, owner: string): Promise<void> {
  nextClean.set(now() + LOOK_EVERY)
  const row = await db.prepare(`SELECT to_clean FROM key_moves WHERE owner_sub = ?`).bind(owner).first<{ to_clean: number }>()
  if (!row?.to_clean || replies.running().length) return
  const { ok } = await ask<{ ok: boolean }>(env, 'clean', {}).catch(() => ({ ok: false }))
  if (!ok) return nextClean.set(now() + CLEAN_AGAIN)
  // One that was taken out meanwhile keeps its sign.
  await db.prepare(`UPDATE key_moves SET to_clean = 0 WHERE owner_sub = ? AND to_clean = ?`).bind(owner, row.to_clean).run()
}

/**
 * Moves the keys that are still in the database into the key manager, and ends
 * what could not be ended earlier: entries to delete, and old text on the disk.
 * Throws the first refusal, after everything that could be done.
 */
export async function moveKeys(env: Env, db: D1Database, owner: string, { force = false } = {}): Promise<void> {
  forgetOldKeys()
  if (env.SERVICE) return
  let refused: unknown
  if (force || now() >= nextLook.get()) {
    nextLook.set(now() + LOOK_EVERY)
    refused = await moveLeft(env, db, owner, force).then(() => null, (error: unknown) => error)
  }
  if (force || now() >= nextClean.get()) await clean(env, db, owner)
  if (refused) throw refused
}

async function moveLeft(env: Env, db: D1Database, owner: string, force: boolean): Promise<void> {
  if (!(await keysLeft(db, owner)).length && !(await toDrop(db)).length) return
  const { kind } = await keyStore(env).status()
  if (kind === 'none') return
  await db.prepare(`INSERT OR IGNORE INTO key_moves (owner_sub) VALUES (?)`).bind(owner).run()
  const { count } = refusals.get()
  const until = now() + WAIT_FOR_RENEWAL
  let release = await takeLock(db, { table: 'key_moves', column: 'running_at', owner })
  // A click waits for the move that runs, which its own request may have
  // started. What that one was refused is the answer: asking again could open
  // the system's window a second time.
  while (!release) {
    if (!force) return
    if (now() > until) throw new KeyStoreError('busy')
    await pause(100)
    release = await takeLock(db, { table: 'key_moves', column: 'running_at', owner })
  }
  if (force && refusals.get().count !== count) {
    await release()
    throw refusals.get().last
  }
  let refused: unknown = null
  try {
    // Read again, now that nobody else moves them.
    const work = [
      ...(await toDrop(db)).map((ref) => async () => ((await isNamed(db, owner, ref)) ? void (await unnote(db, ref)) : dropKey(env, db, ref))),
      ...(await keysLeft(db, owner)).map((key) => () => moveOne(env, db, owner, key)),
    ]
    for (const each of work) {
      try {
        await each()
      } catch (error) {
        refused ??= error
        const { code } = error instanceof KeyStoreError ? error : { code: null }
        // One that is refused says nothing of the next. But a keyring on Linux
        // is locked as a whole, and each try would open its window again.
        if (!code || code === 'offline' || code === 'waiting' || isGone(code) || (code === 'closed' && kind === 'linux')) break
      }
    }
  } finally {
    if (refused) refusals.set({ count: refusals.get().count + 1, last: refused })
    await release()
  }
  if (!refused) return
  // Each new try could open the system's window that asks to unlock.
  if (!(refused instanceof KeyStoreError && refused.code === 'offline')) nextLook.set(Infinity)
  throw refused
}

/** Written, read back and compared before the column is emptied, so a stop at any point loses nothing and the next call goes on. */
async function moveOne(env: Env, db: D1Database, owner: string, { ref, value, name, empty }: Left): Promise<void> {
  const store = keyStore(env)
  if (!(await name.run()).meta.changes) return
  await store.set(ref, value)
  // A renewal may have come in between, and is right.
  if ((await store.get(ref, { fresh: true })) !== value && (await name.run()).meta.changes) throw new KeyStoreError('failed')
  await db.batch([mustClean(db, owner), empty])
  await unnote(db, ref)
  if (!(await isNamed(db, owner, ref))) await dropKey(env, db, ref)
}

/** Whether a row still has this entry; its connection may be gone by the time the key is moved. */
const isNamed = async (db: D1Database, owner: string, ref: string) =>
  Boolean(
    await db
      .prepare(`SELECT 1 FROM ai_connections WHERE owner_sub = ?1 AND key_ref = ?2 UNION SELECT 1 FROM chatgpt_accounts WHERE owner_sub = ?1 AND key_ref = ?2 UNION SELECT 1 FROM opencode_accounts WHERE owner_sub = ?1 AND key_ref = ?2`)
      .bind(owner, ref)
      .first(),
  )

type Names = { held: number; key_ref: string }
/** Every row that has or names a key. */
const namesOf = async (db: D1Database, owner: string) =>
  (
    await db
      .prepare(
        `SELECT api_key <> '' AS held, key_ref FROM ai_connections WHERE owner_sub = ?1 AND (api_key <> '' OR key_ref <> '')
         UNION ALL SELECT access_token <> '', key_ref FROM chatgpt_accounts WHERE owner_sub = ?1
         UNION ALL SELECT access_token <> '', key_ref FROM opencode_accounts WHERE owner_sub = ?1`,
      )
      .bind(owner)
      .all<Names>()
  ).results

/** Where the keys are, for Settings. Null in the cloud, which has its own way. */
export async function keysPlace(env: Env, db: D1Database, owner: string): Promise<KeysPlace | null> {
  if (env.SERVICE) return null
  const [{ kind, reason }, names, lost, leaving] = await Promise.all([keyStore(env).status(), namesOf(db, owner), goneRefs(db), toDrop(db)])
  const moved = names.filter(({ held }) => !held)
  const gone = moved.filter(({ key_ref }) => lost.has(key_ref)).length
  return { kind, ...(reason ? { reason } : {}), left: names.length - moved.length, kept: moved.length - gone, ...(gone ? { gone } : {}), ...(leaving.length ? { leaving: leaving.length } : {}) }
}

const IN_FILES = "The Sir Code app's own files search-apis.json and chatgpt-auth.json may still have keys. To delete those too, open the app and choose “Remove all keys” there."

/**
 * Forgets every key: the rows, the desktop app's own files, and the entries of
 * this copy of the app in the key manager. What the key manager does not delete
 * now stays noted and goes later. Throws when there is such a rest, and says so.
 * Gives what else the person should know: the browser version does not reach
 * the files of the desktop app.
 */
export async function removeAllKeys(env: Env, db: D1Database, owner: string): Promise<string | null> {
  const refs = [...new Set([...(await namesOf(db, owner)).map(({ key_ref }) => key_ref), ...(await toDrop(db))])].filter(Boolean)
  // First the notes, so a stop from here on forgets no entry.
  for (const ref of env.SERVICE ? [] : refs) await note(db, ref, 'drop')
  memory.clear()
  await db.batch([
    ...(env.SERVICE ? [] : [mustClean(db, owner)]),
    db.prepare(`DELETE FROM ai_connections WHERE owner_sub = ? AND (api_key <> '' OR key_ref <> '' OR account <> '')`).bind(owner),
    db.prepare(`DELETE FROM chatgpt_accounts WHERE owner_sub = ?`).bind(owner),
    db.prepare(`DELETE FROM opencode_accounts WHERE owner_sub = ?`).bind(owner),
    db.prepare(`DELETE FROM opencode_logins WHERE owner_sub = ?`).bind(owner),
  ])
  if (env.SERVICE) return null
  const { kind } = await keyStore(env).status()
  let unsure = false
  let { left, code } = await ask<{ left: number; code?: KeyStoreCode }>(env, 'clear', { place: await placeOf(db) }).catch((error: KeyStoreError) => {
    // The app's own files may still have theirs.
    unsure = error.code !== 'browser'
    return { left: 0, code: error.code as KeyStoreCode | undefined }
  })
  // By name too, for one the system does not list, unless none can be reached.
  for (const ref of refs) {
    if (code && !(code === 'failed' || (code === 'closed' && kind !== 'linux'))) break
    await dropKey(env, db, ref).catch((error: KeyStoreError) => (code ??= error.code))
  }
  await clean(env, db, owner)
  left += (await toDrop(db)).length
  const files = code === 'browser' ? IN_FILES : null
  if (!left && !unsure) return files
  const what = unsure ? 'Not every key could be removed: those of Search may still be there. Remove all keys once more later.' : 'The keys are removed from Sir Code.'
  throw new KeyStoreError(code ?? 'failed', [what, storeReason(code ?? 'failed', kind), ...(left ? [leftText(left, kind)] : []), ...(files ? [files] : [])].join(' '))
}
