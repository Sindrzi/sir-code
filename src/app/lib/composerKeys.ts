// The composer's typed shortcuts, kept apart from the component: "!" runs a
// command, "#" saves a fact, and the arrows walk through earlier prompts.

export type ComposerMode = 'message' | 'shell' | 'memory'

/** "# text" on one line is a memory; "## title", "#1" or several lines are a message. */
export function composerMode(value: string): ComposerMode {
  if (value.startsWith('!')) return 'shell'
  if (/^#(?:$|[ \t][^\n]*$)/.test(value)) return 'memory'
  return 'message'
}

/** The round buttons at the end of the message box. A judge that reads the chat for its goal can be stopped like a reply. */
export function boxButtons(now: { busy: boolean; judging: boolean; canSend: boolean; isEmpty: boolean; queuePaused: boolean; hasVoice: boolean }): { stop: boolean; main: 'send' | 'resume' | 'voice' | null } {
  const stop = now.busy || now.judging
  if (!now.busy && now.queuePaused && now.isEmpty) return { stop, main: 'resume' }
  if (stop) return { stop, main: now.canSend ? 'send' : null }
  return { stop, main: now.hasVoice && now.isEmpty ? 'voice' : 'send' }
}

/** `# coffee: black` → topic and value. Without a colon the first words name it. */
export function factFromPrompt(value: string): { topic: string; value: string } | null {
  const text = value.replace(/^#\s*/, '').trim()
  if (!text) return null
  const named = /^([^:]{1,60}):\s+(.+)$/.exec(text)
  if (named) return { topic: named[1].trim(), value: named[2].trim() }
  const words = text.split(/\s+/)
  const head = words.slice(0, 5).join(' ')
  const topic = words.length > 5 || head.length > 60 ? `${head.slice(0, 59)}…` : head
  return { topic, value: text }
}

/**
 * One step through `list` (oldest first) from `index`, or from the empty box
 * when it is null. Null means there is nowhere to go.
 */
export function historyStep(list: string[], index: number | null, step: -1 | 1): { index: number | null; value: string } | null {
  if (!list.length) return null
  if (index === null) return step === 1 ? null : { index: list.length - 1, value: list[list.length - 1] }
  const next = Math.max(0, index + step)
  return next >= list.length ? { index: null, value: '' } : { index: next, value: list[next] }
}

/** What the person typed, without the attachment blocks sent along with it. */
export const typedText = (content: string): string =>
  content.split(/(?:^|\n\n)(?:Attached file: |Attached image: |Added to the workspace: )/)[0].trim()

/** A "!" command and what it printed, as the message the agent reads. */
export function shellMessage(command: string, output: string, max: number): string {
  // A fence longer than any run of backticks inside cannot be closed early.
  const longest = (text: string) => Math.max(0, ...(text.match(/`+/g) ?? []).map((run) => run.length))
  const fence = '`'.repeat(Math.max(3, longest(output) + 1))
  const tick = '`'.repeat(longest(command) + 1)
  const head = `I ran ${tick}${command}${tick}:\n\n${fence}\n`
  const tail = `\n${fence}`
  const room = max - head.length - tail.length
  let body = output.trim() || '(no output)'
  if (body.length > room) {
    const cut = '\n… (output shortened) …\n'
    const half = Math.max(0, Math.floor((room - cut.length) / 2))
    body = body.slice(0, half) + cut + body.slice(body.length - half)
  }
  return head + body + tail
}
