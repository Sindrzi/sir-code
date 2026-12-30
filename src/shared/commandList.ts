// What a run_command call runs: one command, or a list of them. Everything
// that judges, shows or starts such a call reads it here, so that no check
// sees fewer commands than the desktop service would run.

export const MAX_COMMANDS = 20
export const COMMAND_MODES = ['stop_on_error', 'continue', 'parallel'] as const
export type CommandMode = (typeof COMMAND_MODES)[number]

const given = (value: unknown) => value !== undefined && value !== null
const filled = (value: unknown): value is string => typeof value === 'string' && value.trim() !== ''

/** The commands of a run_command call and how they run, or why it cannot run. */
export function readCommands(input: unknown): { commands: string[]; mode: CommandMode } | { error: string } {
  const { command, commands, mode } = (input && typeof input === 'object' ? input : {}) as Record<string, unknown>
  if (given(command) && given(commands)) return { error: 'Give command or commands, not both.' }
  if (!given(commands)) return filled(command) ? { commands: [command.trim()], mode: 'stop_on_error' } : { error: 'A command is required.' }
  if (!Array.isArray(commands) || !commands.length || commands.length > MAX_COMMANDS) return { error: `commands takes a list of 1 to ${MAX_COMMANDS} command lines.` }
  if (!commands.every((entry) => filled(entry) && !entry.includes('\0'))) return { error: 'Every entry of commands must be a command line, as text.' }
  if (given(mode) && !COMMAND_MODES.includes(mode as CommandMode)) return { error: `mode is one of ${COMMAND_MODES.join(', ')}.` }
  return { commands: commands.map((entry: string) => entry.trim()), mode: (mode as CommandMode | null | undefined) ?? 'stop_on_error' }
}

/** Why a run_command call cannot run, or null. */
export function commandProblem(input: unknown): string | null {
  const read = readCommands(input)
  return 'error' in read ? read.error : null
}

/** Every command of a run_command call. Throws when it cannot run, so a check never passes on nothing. */
export function commandsOf(input: unknown): string[] {
  const read = readCommands(input)
  if ('error' in read) throw new Error(read.error)
  return read.commands
}

/** The commands as one text: a single one as it is, several with their numbers. */
export const commandText = (commands: string[]): string => (commands.length === 1 ? commands[0] : commands.map((command, index) => `${index + 1}. ${command}`).join('\n'))

// How each command of a list ended is the first line of its result, where no
// output can come before it and no shortening takes it away.
const ENDS = 'Commands: '

export const commandEnds = (ends: string[]): string => ENDS + ends.map((end, index) => `${index + 1} ${end}`).join(' · ')

/** How each of `count` commands ended, from their result; null when it does not say. */
export function readCommandEnds(output: string, count: number): string[] | null {
  const lines = output.split('\n')
  // A result saved to a file leaves only that line, after the one with the path.
  const line = lines[0].startsWith('Result saved, not shown.') ? lines[lines.length - 1] : lines[0]
  if (!line.startsWith(ENDS)) return null
  const ends = line.slice(ENDS.length).split(' · ')
  return ends.length === count && ends.every((end, index) => end.startsWith(`${index + 1} `)) ? ends.map((end) => end.slice(end.indexOf(' ') + 1)) : null
}
