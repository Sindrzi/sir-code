// Undoing what a reply did to files: the requests, and how the app words them.

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'

import type { CheckpointEntry, CheckpointFile, CheckpointList, CheckpointPlan, CheckpointReason, CheckpointResult, Unkept } from '../../shared/checkpoints'
import type { ConversationMark } from '../../shared/types'
import { api, type ConversationPage } from './api'

const restore = <T,>(chatId: string, json: { messageId: string; files?: (string | { path: string; now: string })[]; dryRun?: boolean }) =>
  api<T>(`/checkpoints/${chatId}/restore`, { method: 'POST', json })

/** Two rows can have one path: a file, and the one in a folder that was moved over it. */
export const fileId = (file: Pick<CheckpointFile, 'path' | 'now'>) => `${file.path}\n${file.now}`

/** Which replies of a chat changed files. `version` changes when a reply may have changed more. */
export const useCheckpoints = (chatId: string | undefined, version: string) =>
  useQuery({
    queryKey: ['checkpoints', chatId, version],
    queryFn: () => api<CheckpointList>(`/checkpoints/${chatId}`),
    enabled: Boolean(chatId),
    placeholderData: (old, query) => (query?.queryKey[1] === chatId ? old : undefined),
    staleTime: 5_000,
    retry: false,
  })

/** What an undo would do now; the disk is looked at each time it is asked. */
export const useUndoPlan = (chatId: string, messageId: string) =>
  useQuery({
    queryKey: ['undo-plan', chatId, messageId],
    queryFn: () => restore<CheckpointPlan>(chatId, { messageId, dryRun: true }),
    staleTime: 0,
    gcTime: 0,
    retry: false,
  })

export const useUndoDiff = (chatId: string, messageId: string, file: CheckpointFile) =>
  useQuery({
    queryKey: ['undo-plan', chatId, messageId, file.path, file.now],
    queryFn: async () => (await restore<CheckpointPlan>(chatId, { messageId, files: [file.path], dryRun: true })).items.find((item) => fileId(item) === fileId(file))?.diff ?? null,
    staleTime: 0,
    gcTime: 0,
    retry: false,
  })

/** The chat travels with the call: a toast may put back after another chat was opened. */
export function useUndo() {
  const client = useQueryClient()
  return useMutation({
    mutationFn: ({ chatId, messageId, files }: { chatId: string; messageId: string; files?: CheckpointFile[] }) =>
      restore<CheckpointResult & { mark?: ConversationMark }>(chatId, { messageId, ...(files ? { files: files.map(({ path, now }) => ({ path, now })) } : {}) }),
    onSuccess: ({ mark }, { chatId }) => {
      if (mark) client.setQueryData<ConversationPage>(['conversation', chatId], (old) => old && { ...old, marks: [...(old.marks ?? []), mark] })
    },
    onSettled: (_result, _error, { chatId }) => {
      void client.invalidateQueries({ queryKey: ['checkpoints', chatId] })
      void client.invalidateQueries({ queryKey: ['undo-plan', chatId] })
    },
  })
}

/** What /undo opens: the last reply whose file changes still stand. */
export const lastUndoable = (entries: CheckpointEntry[]): CheckpointEntry | null => entries.findLast((entry) => entry.kind === 'reply' && !entry.undone && entry.files > 0) ?? null

/** Said where a reply's changes are shown, when what its commands did is not among them. */
export const UNKEPT: Record<Unkept, string> = {
  large: 'Changes made by commands were not kept: the folder is too large.',
  slow: 'Changes made by commands were not kept: looking through the folder took too long.',
  failed: 'Changes made by commands were not kept: the folder could not be read or saved.',
}

const WHY: Record<CheckpointReason, string> = {
  changed: 'Changed after the agent, by you, a command or another chat. Undoing it drops that change too.',
  mixed: 'Changed in between by you, a command, another chat or a later reply. Undoing it drops that change too.',
  interrupted: 'Sir Code could not finish or check this change. Look at it before you undo it.',
  shared: 'A command was running, but another one or you may have changed this. Look at it before you undo it.',
  unsure: 'It may be older than the command, moved or copied here from a place that is not covered. Undoing it may take away the only one.',
  lost: 'After this was made, something that cannot be brought back went, or may have gone, and this may hold what was in it. Undoing it may take away the only copy.',
  archive: 'A packed file, and what is in it may be nowhere else. Look at it before you undo it.',
  outside: 'Outside the folder this chat works in. Tick it to include it.',
  too_big: 'Over 5 MB, so its earlier content was not kept.',
  secret: 'It holds or held a secret, so no copy of it is kept.',
  folder_not_kept: 'A large or generated folder, so its content was not kept.',
  not_kept: 'Its earlier content could not be read, so it was not kept.',
  expired: 'Its earlier content is no longer kept.',
  cannot_keep: 'Too large or generated, so undoing could not be taken back. Change or delete it yourself.',
  not_empty: 'Other files are in this folder now, so it stays.',
  together: 'Part of moving something large. Choose both ends of the move, or neither.',
  with_secret: 'Moved together with a file that holds a secret and cannot go back, so all of it stays.',
  root_gone: 'The folder this was in is gone or was moved, so it is left alone.',
  redirected: 'A folder on the way is a link to another place now, so it is left alone.',
  in_the_way: 'Something else is where its folder was, and it stays, so this cannot go back.',
  unreadable: 'It cannot be read or copied now, so it is left alone.',
}
export const whyNot = (file: Pick<CheckpointFile, 'reason'>): string => (file.reason ? WHY[file.reason] : '')

/** What happens to one file, in one word. */
export const actionLabel = (file: Pick<CheckpointFile, 'action' | 'folder'>): string => ({ delete: 'Delete', create: file.folder ? 'Create' : 'Bring back', write: 'Change back' })[file.action]

export const filesLabel = (count: number): string => `${count} ${count === 1 ? 'file' : 'files'}`

/** What the person reads after an undo, with what was left and why. */
export function undoOutcome(result: CheckpointResult, back: boolean): { text: string; tone: 'neutral' | 'danger' } {
  const { done, left } = result
  const start = done.length ? `${back ? 'Put back the changes to' : 'Undid the changes to'} ${filesLabel(done.length)}.` : left.length ? 'Nothing was changed.' : back ? 'The changes are already back.' : 'Nothing left to undo.'
  if (!left.length) return { text: start, tone: 'neutral' }
  const reason = left[0].error ?? whyNot(left[0])
  const rest = left.length === 1 ? `${left[0].name} was left alone: ${reason}` : `${filesLabel(left.length)} were left alone, such as ${left[0].name}: ${reason}`
  return { text: `${start} ${rest}`, tone: done.length ? 'neutral' : 'danger' }
}
