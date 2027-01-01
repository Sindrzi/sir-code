// One round: makes the chats here and in one place the same.
//
// `chats` is this computer (routes/sync.ts), `store` the place (stores.mjs),
// `seal` the encryption (seal.mjs). What both had when they were last the same
// tells on which side something changed. A file that is missing in the place is
// no deletion, only one that says so is, and what was written after a deletion
// stays. When both sides went on, both are kept.

import { createHash } from 'node:crypto'

/** Two computers wrote at the same moment: the next round sees what is there now. */
export class Changed extends Error {}
/** A chat this place does not take. */
export class TooLarge extends Error {}

const digestOf = (text) => createHash('sha256').update(text).digest('hex')
const GONE = '{"gone":'

/** A chat as it travels, in its parts: a line about it, then its file. */
function partsOf(bytes) {
  const text = Buffer.from(bytes).toString('utf8')
  const end = text.indexOf('\n')
  return { more: JSON.parse(text.slice(0, end)), file: JSON.parse(text.slice(end + 1)) }
}
const wordsOf = (message) => `${message.role}\n${String(message.content).replace(/\]\(attachment:[^)]*\)/g, ']')}\n${message.activity?.length ?? 0}`

/** Which of two versions holds all that the other has: 'here', 'there', 'same' or null. */
export function fuller(here, there) {
  const [a, b] = [partsOf(here).file, partsOf(there).file]
  const has = (all) => new Map(all.messages.map((message) => [message.id, wordsOf(message)]))
  const [ours, theirs] = [has(a), has(b)]
  const holds = (big, small) => [...small].every(([id, words]) => big.get(id) === words)
  const [weHold, theyHold] = [holds(ours, theirs), holds(theirs, ours)]
  if (weHold && theyHold) return a.chat.updatedAt >= b.chat.updatedAt ? 'here' : 'there'
  return weHold ? 'here' : theyHold ? 'there' : null
}

/** `{ sent, taken, removed, copied, waiting, problems }`, in chats. Throws only when the place itself does not answer. */
export async function syncRound({ chats, store, seal, place, device = 'another device', signal }) {
  const done = { sent: 0, taken: 0, removed: 0, copied: 0, waiting: 0, problems: [] }
  const there = new Map((await store.list()).map((entry) => [entry.name, entry]))
  const here = new Map((await chats.list()).map((chat) => [seal.nameOf(chat.id), chat]))
  const saved = new Map((await chats.state(place)).map((row) => [row.name, row]))

  const remember = (name, chat, etag, digest, stamp) => chats.remember(place, { set: [{ name, chat, etag, digest, stamp }] })
  const read = async (name) => {
    const found = await store.get(name)
    if (!found) throw new Changed()
    return { etag: found.etag, text: await seal.open(name, found.bytes) }
  }
  const send = async (name, { id, stamp }, bytes, over) => {
    const etag = await store.put(name, await seal.seal(name, bytes), over)
    await remember(name, id, etag, digestOf(bytes), stamp)
    done.sent++
  }
  const take = async (name, { etag, text }) => {
    const { file } = partsOf(text)
    const id = String(file.chat.id)
    // The name belongs to one chat only; another id in it would write over that chat.
    if (seal.nameOf(id) !== name) throw new Error('A file in this place does not belong to its name.')
    const stamp = await chats.put(id, text)
    // What stands here now, not what came: a model or a picture may be missing here.
    await remember(name, id, etag, digestOf(await chats.get(id)), stamp)
    done.taken++
  }

  async function one(name) {
    const chat = here.get(name)
    const entry = there.get(name)
    const base = saved.get(name)
    if (chat?.busy) return void done.waiting++
    const cameChange = Boolean(entry) && entry.etag !== base?.etag

    if (!chat) {
      // Deleted there and never here, or gone in both.
      if (!entry) return base ? chats.remember(place, { drop: [name] }) : undefined
      if (!cameChange && !base.chat) return undefined
      if (!cameChange) {
        const etag = await store.put(name, await seal.seal(name, Buffer.from(`${GONE}${JSON.stringify(base.chat)}}`)), entry.etag)
        await remember(name, '', etag, '', '')
        return void done.removed++
      }
      const found = await read(name)
      if (isGone(found.text)) return remember(name, '', found.etag, '', '')
      return take(name, found)
    }

    let bytes = null
    let changedHere = !base?.chat || chat.stamp !== base.stamp
    if (changedHere) {
      bytes = await chats.get(chat.id)
      // Deleted a moment ago: the next round knows.
      if (!bytes) return undefined
      if (base?.chat && digestOf(bytes) === base.digest) {
        changedHere = false
        if (!cameChange) return entry ? remember(name, chat.id, base.etag, base.digest, chat.stamp) : send(name, chat, bytes, null)
      }
    }
    if (!entry) return send(name, chat, bytes ?? (await chats.get(chat.id)), null)
    if (!cameChange) return changedHere ? send(name, chat, bytes, entry.etag) : undefined

    const found = await read(name)
    if (isGone(found.text)) {
      if (changedHere) return send(name, chat, bytes, found.etag)
      await chats.remove(chat.id)
      await remember(name, '', found.etag, '', '')
      return void done.removed++
    }
    if (!changedHere) return take(name, found)
    if (digestOf(found.text) === digestOf(bytes)) return remember(name, chat.id, found.etag, digestOf(bytes), chat.stamp)
    const wins = fuller(bytes, found.text)
    if (wins === 'here') return send(name, chat, bytes, found.etag)
    if (wins === null) {
      const { title } = partsOf(bytes).file.chat
      await chats.copy(chat.id, `${title.slice(0, 50)} (from ${device})`.slice(0, 80))
      done.copied++
    }
    return take(name, found)
  }

  for (const name of new Set([...here.keys(), ...there.keys(), ...saved.keys()])) {
    signal?.throwIfAborted()
    try {
      await one(name)
    } catch (error) {
      if (signal?.aborted) throw error
      if (error instanceof Changed || error?.code === 'busy') done.waiting++
      else if (error?.offline) throw error
      else done.problems.push({ chat: here.get(name)?.id ?? saved.get(name)?.chat ?? '', message: error instanceof Error ? error.message : 'This chat could not be synchronised.' })
    }
  }
  return done
}

const isGone = (bytes) => Buffer.from(bytes).subarray(0, GONE.length).toString() === GONE
