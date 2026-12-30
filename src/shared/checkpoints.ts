// What undoing a reply's file changes looks like to the app and the Worker.
// The desktop service (electron/checkpoints.mjs) makes these.

/** Why a file cannot go back by itself, or at all. */
export type CheckpointReason =
  /** Asked about: somebody changed it after the agent, or in between; or the app stopped while writing. */
  | 'changed'
  | 'mixed'
  | 'interrupted'
  /** A command ran beside another, or for long: anybody may have changed it. */
  | 'shared'
  /** It may be from before the command, moved or copied here from where no look reaches. */
  | 'unsure'
  /** Something that cannot be brought back went after a command made this, and this may hold it. */
  | 'lost'
  /** An archive a command made: what was packed may be nowhere else. */
  | 'archive'
  /** Asked about too: not in the folder the chat works in now. */
  | 'outside'
  /** Not possible. */
  | 'too_big'
  | 'folder_not_kept'
  | 'secret'
  | 'not_kept'
  | 'expired'
  | 'cannot_keep'
  | 'not_empty'
  | 'unreadable'
  /** One end of a move of something large, chosen without the other. */
  | 'together'
  /** Moved with a file that holds a secret, and that one cannot go back. */
  | 'with_secret'
  /** The folder the reply worked in is gone, or a folder on the way is a link now. */
  | 'root_gone'
  | 'redirected'
  /** Something else stands where a folder on the way was, and stays. */
  | 'in_the_way'

/** Why what a reply's commands changed is not known: the folder is over the limits, looking through it took too long, or its state could not be read or saved. */
export type Unkept = 'large' | 'slow' | 'failed'

export type CheckpointDiff =
  | { hidden: 'folder' | 'link' | 'secret' | 'large' | 'binary' | 'different' }
  | { added: number; removed: number; rows: { type: 'eq' | 'add' | 'del' | 'gap'; line: string }[]; cut?: number }

export type CheckpointFile = {
  path: string
  /** The path as shown: inside the chat's folder, or whole when it is outside. */
  name: string
  outside?: boolean
  folder?: boolean
  /** Changed by a later reply, not by this one. */
  later?: boolean
  /** What the undo does to it. */
  action: 'delete' | 'create' | 'write'
  /** conflict: only when the person chooses it. unavailable: never. */
  status: 'ok' | 'conflict' | 'unavailable'
  reason?: CheckpointReason
  /** What it held when it was looked at, or holds after the undo; sent back, so a newer change is not lost. */
  now: string
  diff?: CheckpointDiff
  /** Why an undo that was tried left it as it is. */
  error?: string
}

export type CheckpointEntry = {
  /** The reply, or the undo, that changed files. */
  messageId: string
  kind: 'reply' | 'undo'
  at: number
  /** 0 when only `unkept` is known. */
  files: number
  /** The files are as they were before it. */
  undone: boolean
  /** The undo to put back, when there was one. */
  undoId?: string
  unkept?: Unkept
}

export type CheckpointList = { messages: CheckpointEntry[]; offline?: boolean }
/** `former`: the folder the reply worked in, when it is gone or no longer the chat's. `unkept`: of this reply or a later one, which would go along. */
export type CheckpointPlan = { messageId: string; items: CheckpointFile[]; former?: { path: string; gone: boolean }; unkept?: Unkept }
export type CheckpointResult = { messageId: string; undoId: string | null; done: CheckpointFile[]; left: CheckpointFile[] }

const some = (names: string[]) => (names.length > 3 ? `${names.slice(0, 2).join(', ')} and ${names.length - 2} more` : names.join(', '))

/** The line an undo leaves in the chat. */
export const undoMark = (kind: 'reply' | 'undo', done: Pick<CheckpointFile, 'name'>[]) =>
  `${kind === 'undo' ? 'Put back the changes to' : 'Undid the changes to'} ${some(done.map((file) => file.name))}`
