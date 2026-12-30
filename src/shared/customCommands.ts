// The person's own slash commands and a project's: text with places for what
// is typed after the name. Using one fills the message box; the person reads
// it and sends it.

import { commandMatches, composerPrefix, SLASH_COMMANDS } from './commands'
import { tokensByLabel } from './mentions'

export type CustomCommand = {
  name: string
  scope: 'project' | 'user'
  path: string
  description: string
  argumentHint: string
  model: string
  body: string
  /** The whole file, for the editor. */
  content: string
}
export type SkippedCommand = { path: string; reason: 'outside' | 'secret' | 'unreadable' | 'name' | 'long' }
export type CommandList = {
  commands: CustomCommand[]
  skipped: SkippedCommand[]
  root: string | null
  home?: string
  offline?: boolean
  notOpen?: boolean
}

/** What hides a command: the app's own command, or one that comes before it. */
export function hiddenBy(command: CustomCommand, all: CustomCommand[]): 'built-in' | 'project' | 'user' | null {
  if (SLASH_COMMANDS.some((known) => commandMatches(known, command.name))) return 'built-in'
  const first = all.find((other) => other.name === command.name)
  return first && first.path !== command.path ? first.scope : null
}

/** The commands a name reaches: the app's own win, then the project's, then the person's. */
export const usableCommands = (all: CustomCommand[]) => all.filter((command) => !hiddenBy(command, all))

/** `/review src/a.ts` → the command and what follows its name. */
export function findCustomCommand(value: string, all: CustomCommand[]): { command: CustomCommand; args: string } | null {
  const match = /^\/([a-z0-9][a-z0-9:-]*)(?:\s+([\s\S]*))?$/i.exec(value.trim())
  const command = match && usableCommands(all).find((entry) => entry.name === match[1].toLowerCase())
  return command ? { command, args: (match[2] ?? '').trim() } : null
}

/** Words, with "several words" in quotes as one. */
export const splitArguments = (args: string): string[] => [...args.matchAll(/"([^"]*)"|'([^']*)'|(\S+)/g)].map((match) => match[1] ?? match[2] ?? match[3])

const PLACE = /\$(?:(ARGUMENTS)(?!\w)|([1-9])(?!\d))/g
export const takesArguments = (command: Pick<CustomCommand, 'body' | 'argumentHint'>) => Boolean(command.argumentHint) || command.body.search(PLACE) >= 0

/** The message a command stands for, and the places nothing was typed for. */
export function fillCommand(command: Pick<CustomCommand, 'name' | 'body'>, args: string): { text: string; missing: string[] } {
  const words = splitArguments(args)
  const missing = new Set<string>()
  let placed = false
  // In one pass, so what the person typed is never read as a place.
  let text = command.body.replace(PLACE, (place, all: string | undefined, digit: string | undefined) => {
    placed = true
    const value = all ? args : (words[Number(digit) - 1] ?? '')
    if (!value) missing.add(place)
    return value
  })
  // The message box hides a mention's address. Only one the person typed may
  // stay, so this looks at the text after the places are filled.
  const typed = new Set(tokensByLabel(args).values())
  text = text.replace(/(@\[(?:\\.|[^\\\]\n])+)?\](\((?:chat|file|attachment|artifact):[^()\s]*\)?)/g, (token, label: string | undefined, address: string) => (typed.has(token) ? token : `${label ?? ''}] ${address}`))
  if (!placed && args) text += `\n\n${args}`
  text = text.trim()
  // A file must not run a shell command, save a memory or switch the mode.
  if (composerPrefix(text)) text = `From /${command.name}:\n\n${text}`
  return { text, missing: [...missing] }
}
