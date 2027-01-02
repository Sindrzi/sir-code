// Which tools exist where the app runs. The computer has them all; the cloud
// and a chat in Chat mode have fewer (env.TOOLS), and the model hears nothing of the others.

import type { Env } from './env'
import { isMcpTool } from '../shared/mcp'
import { cloudDefs } from './cloudDefs'
import { PYTHON } from './phoneJobs'
import { ALL_TOOLS, NEEDS_COMPUTER, type ToolDef } from './tools'

type Where = Pick<Env, 'TOOLS' | 'CLOUD'>
export type Has = (name: string) => boolean

/** Undefined where everything is there. */
export const hasTool = ({ TOOLS }: Where): Has | undefined => TOOLS && ((name) => TOOLS.has(name))

const sentences = (text: string) => text.split(/(?<=[.!?])\s+(?=[A-Z]|[a-z]+_[a-z])/)
const kept = new WeakMap<ReadonlySet<string>, { names: RegExp; tools: ToolDef[] }>()

function hereIn(tools: ReadonlySet<string>) {
  let found = kept.get(tools)
  if (!found) {
    const missing = ALL_TOOLS.map((tool) => tool.function.name).filter((name) => !tools.has(name))
    const names = new RegExp(`(?<![\\w-])(?:${missing.join('|')}|(?:terminal|web|browser|preview|artifact|image|computer_use)_[a-z*]\\w*|browser_\\*)(?![\\w-])`)
    // Only the cloud has that one, and some others in its own way.
    const own = new Map((tools.has(PYTHON) ? cloudDefs() : []).map((tool) => [tool.function.name, tool]))
    const list = [...ALL_TOOLS.filter((tool) => tools.has(tool.function.name) && !own.has(tool.function.name)), ...own.values()].map((tool) => {
      if (own.has(tool.function.name)) return tool
      const [first, ...rest] = sentences(tool.function.description)
      return { ...tool, function: { ...tool.function, description: [first, ...rest.filter((sentence) => !names.test(sentence))].join(' ') } }
    })
    kept.set(tools, (found = { names, tools: list }))
  }
  return found
}

/** The tools that exist here at all. */
export const availableTools = ({ TOOLS }: Where): ToolDef[] => (TOOLS ? hereIn(TOOLS).tools : ALL_TOOLS)

const CODE_ONLY = 'This chat is in Chat mode: no commands, programs or control of the computer. Tell the person that a new chat in Code mode can do it.'
export const absent = ({ CLOUD }: Where): string => (CLOUD ? NEEDS_COMPUTER : CODE_ONLY)

/** What a call of a tool that is not here is answered; null when it is here or nobody knows it. Connectors and own tools are on the computer, in both modes. */
export const notHere = (env: Where, name: string): string | null =>
  env.TOOLS && !env.TOOLS.has(name) && ((env.CLOUD && (isMcpTool(name) || name.startsWith('own__'))) || ALL_TOOLS.some((tool) => tool.function.name === name)) ? absent(env) : null

/**
 * Advice without the tools that are not here: a sentence that names one goes,
 * and the whole point when it begins with one.
 */
export function adviceHere(text: string, { TOOLS }: Where): string {
  if (!TOOLS) return text
  const { names } = hereIn(TOOLS)
  return text
    .split('\n')
    .flatMap((line) => {
      const [first, ...rest] = sentences(line)
      return names.test(first!) ? [] : [[first, ...rest.filter((sentence) => !names.test(sentence))].join(' ')]
    })
    .join('\n')
}
