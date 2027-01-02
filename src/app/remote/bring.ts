// A guest's chats go from this phone into the account: each chat to the agent
// in the cloud, with its pictures, its files and its project. They stay on the
// phone as well. It can be done again at any time: what the account has newer
// stays there, and what it has already does not go twice.

import type { Project } from '../../shared/types'
import type { Transport } from '../../shared/transport'

export type Brought = {
  /** How many chats are in the account now. */
  chats: number
  /** What did not come along, and why. */
  left: { name: string; why: string }[]
}
type File = { path: string; bytes: number; changedAt: number }
type Kind = 'chat' | 'project'

/** The service, or the phone, answers nothing at all any more: going on makes no sense. */
export class Halted extends Error {}

/** What is wrong with one thing alone. */
class Refused extends Error {}

async function asked(request: Promise<Response>): Promise<Response> {
  let response: Response
  try {
    response = await request
  } catch (error) {
    throw new Halted(error instanceof Error ? error.message : 'The connection was lost.')
  }
  if (response.ok) return response
  const said = ((await response.json().catch(() => null)) as { message?: string } | null)?.message ?? `The answer was ${response.status}.`
  // Signed out, used up for today, or not there.
  if ([401, 429].includes(response.status) || response.status >= 500) throw new Halted(said)
  throw new Refused(said)
}
const json = async <T>(request: Promise<Response>) => (await (await asked(request)).json()) as T

const at = (path: string) => path.split('/').map(encodeURIComponent).join('/')

/** How many chats a guest could bring along. */
export const chatsIn = async (from: Transport): Promise<number> => (await json<{ items: unknown[] }>(from.send('/sync/chats'))).items.length

export async function bringChats(from: Transport, to: Transport, { onStep = () => {}, signal }: { onStep?: (done: number, of: number) => void; signal?: AbortSignal } = {}): Promise<Brought> {
  const left: Brought['left'] = []
  const trying = async (name: () => string, work: () => Promise<unknown>): Promise<boolean> => {
    signal?.throwIfAborted()
    try {
      await work()
      return true
    } catch (error) {
      if (!(error instanceof Refused)) throw error
      left.push({ name: name(), why: error.message })
      return false
    }
  }
  /**
   * `same` is what becomes of a file whose name the account has: "replace" it,
   * "leave" it, or put this one "beside" it.
   */
  const bringFiles = async (kind: Kind, mine: string, theirs: string, where: string, same: 'replace' | 'leave' | 'beside') => {
    const [here, there] = await Promise.all([from, to].map(async (one, side) => (await json<{ items: File[] }>(one.file!(`/files/${kind}/${at(side ? theirs : mine)}`))).items))
    const known = new Map(there!.map((file) => [file.path, file]))
    for (const { path, bytes, changedAt } of here!) {
      const twin = known.get(path)
      // As big as this one and written later: it came before.
      if (twin && (same === 'leave' || (twin.bytes === bytes && twin.changedAt >= changedAt))) continue
      await trying(
        () => `${path} (${where})`,
        async () => {
          const body = await (await asked(from.file!(`/files/${kind}/${at(mine)}/${at(path)}`))).blob()
          await asked(to.file!(`/files/${kind}/${at(theirs)}/${at(path)}${twin && same === 'beside' ? '?beside' : ''}`, { method: 'PUT', body, headers: { 'content-type': 'application/octet-stream' } }))
        },
      )
    }
  }

  const [{ items: chats }, { items: mine }, { items: theirs }] = await Promise.all([json<{ items: { id: string; busy?: boolean }[] }>(from.send('/sync/chats')), json<{ items: Project[] }>(from.send('/projects')), json<{ items: Project[] }>(to.send('/projects'))])
  const of = chats.length + mine.length
  let done = 0
  onStep(done, of)

  // Before the chats, which find their project by its name.
  for (const { id, name, instructions } of mine) {
    await trying(
      () => name,
      async () => {
        let there = theirs.find((project) => project.name === name)
        if (!there) {
          there = (await json<{ project: Project }>(to.send('/projects', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name, instructions }) }))).project
          theirs.push(there)
        }
        await bringFiles('project', id, there.id, name, 'beside')
      },
    )
    onStep(++done, of)
  }
  let brought = 0
  for (const { id, busy } of chats) {
    let title = 'A chat'
    const came = await trying(
      () => title,
      async () => {
        title = (await json<{ conversation: { title: string } }>(from.send(`/conversations/${id}`))).conversation.title || title
        if (busy) throw new Refused('It is still working. Bring it when it is done.')
        const chat = await (await asked(from.send(`/sync/chats/${id}`))).blob()
        const { kept } = await json<{ kept?: true }>(to.send(`/sync/chats/${id}/bring`, { method: 'POST', body: chat, headers: { 'content-type': 'application/octet-stream' } }))
        await bringFiles('chat', id, id, title, kept ? 'leave' : 'replace')
      },
    )
    if (came) brought++
    onStep(++done, of)
  }
  return { chats: brought, left }
}
