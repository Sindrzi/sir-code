// Slash commands the composer understands. They are handled in the app, not
// sent to the model: /compact, /cut and /clear change what the next reply can
// see, /retry, /copy, /export and /continue act on the thread, /new, /stop and
// /rename control the chat, /usage explains what was spent, /remember saves a fact, /theme changes appearance,
// while /model, /effort, /fast and /persistent change how the reply is produced and /mode what it
// may do.

import type { ApprovalMode } from './config'

export type SlashCommand = {
  name: string
  usage: string
  description: string
  /** Other names it answers to. */
  aliases?: string[]
}

export const SLASH_COMMANDS: SlashCommand[] = [
  { name: 'context', usage: '/context', description: 'Show what is filling the context window' },
  { name: 'usage', aliases: ['explain-usage'], usage: '/usage', description: 'See your usage, your plan’s limits and what uses the most' },
  { name: 'compact', usage: '/compact [what to keep]', description: 'Sum up the chat now and go on from the summary' },
  { name: 'autocompact', usage: '/autocompact <size>', description: 'Compact at this size instead of a full context, e.g. 100k, 400k, 1m or off' },
  { name: 'cut', usage: '/cut <n>', description: 'Keep only the last n messages in the context' },
  { name: 'clear', usage: '/clear', description: 'Start the context fresh; read_history still sees everything' },
  { name: 'goal', usage: '/goal <condition>', description: 'Work until this is true. /goal shows it, /goal stop ends it' },
  { name: 'continue', usage: '/continue', description: 'Ask for the next part of the last answer' },
  { name: 'rename', usage: '/rename <title>', description: 'Rename this chat' },
  { name: 'remember', usage: '/remember <topic>: <value>', description: 'Save a fact to Memory for every chat' },
  { name: 'memory', usage: '/memory', description: 'See and edit the SIR.md and AGENTS.md files this chat follows' },
  { name: 'init', usage: '/init [focus]', description: 'Study the project and write or improve its SIR.md' },
  { name: 'theme', usage: '/theme [light|dark|system]', description: 'Switch theme, or open appearance settings' },
  { name: 'retry', usage: '/retry', description: 'Regenerate the last answer' },
  { name: 'undo', usage: '/undo', description: 'Undo the file changes of the last reply that made any' },
  { name: 'copy', usage: '/copy', description: 'Copy the last answer to the clipboard' },
  { name: 'export', usage: '/export', description: 'Save this chat as a file: the whole chat, or Markdown to read' },
  { name: 'new', usage: '/new', description: 'Start a new chat' },
  { name: 'stop', usage: '/stop', description: 'Stop the reply that is running' },
  { name: 'btw', usage: '/btw <question>', description: 'Answer once, without keeping it in the context' },
  { name: 'think', usage: '/think <question>', description: 'Draft, verify and test the answer before showing it' },
  { name: 'mode', usage: '/mode <auto|guarded|plan|ask>', description: 'Switch how tools run; add text to send it in that mode' },
  { name: 'plan', usage: '/plan [message]', description: 'Plan mode: read and research, then show a plan. Changes nothing' },
  { name: 'auto', usage: '/auto [message]', description: 'Auto mode: nothing is asked' },
  { name: 'guarded', usage: '/guarded [message]', description: 'Guarded mode: tools run, a few things are still asked' },
  { name: 'ask', usage: '/ask [message]', description: 'Ask mode: writes, deletes and commands wait for your OK' },
  { name: 'model', usage: '/model [id]', description: 'Change the model, or open the picker' },
  { name: 'effort', usage: '/effort [level]', description: 'Set thinking effort, or open the picker' },
  { name: 'fast', usage: '/fast [on|off]', description: 'Answer faster for more money, with models that can' },
  { name: 'persistent', usage: '/persistent [off]', description: 'Work on one task for up to 24 hours, with models that can' },
]

/** Whether a command goes by this name; with `start`, whether one of its names begins with it. */
export const commandMatches = (command: SlashCommand, name: string, start = false): boolean =>
  [command.name, ...(command.aliases ?? [])].some((known) => (start ? known.startsWith(name) : known === name))

/** `/compact`, `/cut 4` → the command and its argument, when it is one we know. */
export function parseSlashCommand(value: string): { command: SlashCommand; arg: string } | null {
  const match = /^\/([a-z]+(?:-[a-z]+)*)(?:\s+([\s\S]*))?$/i.exec(value.trim())
  if (!match) return null
  const command = SLASH_COMMANDS.find((entry) => commandMatches(entry, match[1].toLowerCase()))
  if (!command) return null
  return { command, arg: (match[2] ?? '').trim() }
}

/**
 * What /mode, /plan, /auto and /ask do: the mode to switch to and the text to
 * send in it. Null when the command is not about the mode.
 */
export function modeCommand(name: string, arg: string): { mode: ApprovalMode; text: string } | { error: string } | null {
  const named = (word: string): ApprovalMode | null => (word === 'guarded' ? 'auto' : word === 'auto' ? 'all' : word === 'ask' || word === 'plan' ? word : null)
  if (name !== 'mode') {
    const mode = named(name)
    return mode && { mode, text: arg }
  }
  const [, word, text] = /^(\S*)\s*([\s\S]*)$/.exec(arg)!
  const mode = named(word.toLowerCase())
  return mode ? { mode, text } : { error: 'Usage: /mode <auto|guarded|plan|ask>' }
}

/** Whether the message box would act on a text instead of sending it: "!", "#" and "/". */
export const composerPrefix = (text: string): boolean => /^\s*(?:[!/]|#(?:$|[ \t][^\n]*$))/.test(text)
