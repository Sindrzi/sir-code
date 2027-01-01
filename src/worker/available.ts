// Which tools exist where the app runs. The computer has them all; the cloud
// names its own (env.CLOUD), and the model hears nothing of the others.

import type { Env } from './env'
import { isMcpTool } from '../shared/mcp'
import { ALL_TOOLS, NEEDS_COMPUTER, type ToolDef } from './tools'

export type Has = (name: string) => boolean

/** Undefined where everything is there. */
export const hasTool = ({ CLOUD }: Pick<Env, 'CLOUD'>): Has | undefined => CLOUD && ((name) => CLOUD.tools.has(name))

const sentences = (text: string) => text.split(/(?<=[.!?])\s+(?=[A-Z]|[a-z]+_[a-z])/)
const kept = new WeakMap<ReadonlySet<string>, { names: RegExp; tools: ToolDef[] }>()

function hereIn(tools: ReadonlySet<string>) {
  let found = kept.get(tools)
  if (!found) {
    const missing = ALL_TOOLS.map((tool) => tool.function.name).filter((name) => !tools.has(name))
    const names = new RegExp(`(?<![\\w-])(?:${missing.join('|')}|(?:terminal|web|browser|preview|artifact|image|computer_use)_[a-z*]\\w*|browser_\\*)(?![\\w-])`)
    const list = ALL_TOOLS.filter((tool) => tools.has(tool.function.name)).map((tool) => {
      const [first, ...rest] = sentences(tool.function.description)
      return { ...tool, function: { ...tool.function, description: [first, ...rest.filter((sentence) => !names.test(sentence))].join(' ') } }
    })
    kept.set(tools, (found = { names, tools: list }))
  }
  return found
}

/** The tools that exist here at all. */
export const availableTools = ({ CLOUD }: Pick<Env, 'CLOUD'>): ToolDef[] => (CLOUD ? hereIn(CLOUD.tools).tools : ALL_TOOLS)

/** What a call of a tool that is not here is answered; null when it is here or nobody knows it. */
export const notHere = ({ CLOUD }: Pick<Env, 'CLOUD'>, name: string): string | null =>
  CLOUD && !CLOUD.tools.has(name) && (isMcpTool(name) || name.startsWith('own__') || ALL_TOOLS.some((tool) => tool.function.name === name)) ? NEEDS_COMPUTER : null

/**
 * Advice without the tools that are not here: a sentence that names one goes,
 * and the whole point when it begins with one.
 */
export function adviceHere(text: string, { CLOUD }: Pick<Env, 'CLOUD'>): string {
  if (!CLOUD) return text
  const { names } = hereIn(CLOUD.tools)
  return text
    .split('\n')
    .flatMap((line) => {
      const [first, ...rest] = sentences(line)
      return names.test(first!) ? [] : [[first, ...rest.filter((sentence) => !names.test(sentence))].join(' ')]
    })
    .join('\n')
}
