// The person's own tools, for Plugins: asking the desktop app for them, and what
// the form holds while one is written.

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'

import { DEFAULT_TIMEOUT, OwnToolError, placeholders, readScript, readTool, toolNameProblem, type OwnLanguage, type OwnMethod, type OwnParameter, type OwnPlace, type OwnTool, type OwnToolInfo, type OwnToolList, type OwnType } from '../../shared/ownTools'
import { api } from './api'

const at = (projectId: string) => (projectId ? `?projectId=${encodeURIComponent(projectId)}` : '')

export const useOwnTools = (projectId: string) =>
  useQuery({ queryKey: ['own-tools', projectId], queryFn: () => api<OwnToolList>(`/own-tools${at(projectId)}`), retry: false, refetchInterval: 15_000 })

/** What became of the tool a dialog was opened with, seen from the live list: null while it is the same version. */
export type Newer = 'changed' | 'broken' | 'gone' | null
export const newerThan = (opened: Pick<OwnToolInfo, 'digest'>, live: OwnToolInfo | undefined): Newer =>
  !live ? 'gone' : live.digest === opened.digest ? null : live.tool ? 'changed' : 'broken'

type Changes = {
  save: { name: string; source: OwnToolInfo['source']; tool: OwnTool; script: string; previous?: { id: string; digest?: string } }
  allow: { id: string; digest: string }
  enable: { id: string; on: boolean }
  trust: { id: string; on: boolean }
  remove: { id: string; digest?: string }
  copy: { id: string }
  show: { id: string }
}
/** One change of a tool; the list is asked for again after it. */
export function useChangeTool<Action extends keyof Changes>(action: Action) {
  const client = useQueryClient()
  return useMutation({
    mutationFn: ({ projectId, ...json }: Changes[Action] & { projectId: string }) => api<{ id?: string }>(`/own-tools/${action}${at(projectId)}`, { method: 'POST', json }),
    onSettled: () => client.invalidateQueries({ queryKey: ['own-tools'] }),
  })
}

export type TestAnswer = { output?: string; error?: string }
export const testTool = (projectId: string, json: { id: string; digest?: string; action: string; input: Record<string, unknown> }, signal: AbortSignal) =>
  api<TestAnswer>(`/own-tools/test${at(projectId)}`, { method: 'POST', json, signal })

// --- The form -----------------------------------------------------------------

export type ParameterDraft = Omit<OwnParameter, 'in'> & { key: number; in: OwnPlace | '' }
export type ActionDraft = { key: number; name: string; description: string; method: OwnMethod; path: string; reads: boolean; parameters: ParameterDraft[] }
export type ToolDraft = {
  kind: OwnTool['kind']
  name: string
  description: string
  address: string
  secret: string
  actions: ActionDraft[]
  language: OwnLanguage
  secrets: string[]
  timeout: string
  parameters: ParameterDraft[]
  script: string
}

let keys = 0
export const newParameter = (more: Partial<ParameterDraft> = {}): ParameterDraft => ({ key: ++keys, name: '', type: 'string', description: '', required: false, in: '', ...more })
export const newAction = (more: Partial<ActionDraft> = {}): ActionDraft => ({ key: ++keys, name: '', description: '', method: 'GET', path: '/', reads: true, parameters: [], ...more })
const draftParameters = (list: OwnParameter[]) => list.map((entry) => newParameter(entry))

export const SCRIPTS: Record<OwnLanguage, string> = {
  javascript: `let text = ''
for await (const part of process.stdin) text += part
const { words } = JSON.parse(text)

console.log(\`\${words.trim().split(/\\s+/).length} words\`)
`,
  python: `import json, sys

words = json.load(sys.stdin)["words"]

print(f"{len(words.split())} words")
`,
}

const blank = (kind: OwnTool['kind']): ToolDraft => ({ kind, name: '', description: '', address: '', secret: '', actions: [newAction()], language: 'javascript', secrets: [], timeout: `${DEFAULT_TIMEOUT}`, parameters: [], script: '' })

/** One small working example of each kind. */
export const template = (kind: OwnTool['kind']): ToolDraft =>
  kind === 'api'
    ? {
        ...blank('api'), name: 'weather', description: 'Weather forecasts for a place', address: 'https://api.open-meteo.com/v1',
        actions: [newAction({ name: 'get_forecast', description: 'The highest and lowest temperature of the next days', path: '/forecast?daily=temperature_2m_max,temperature_2m_min&timezone=auto', parameters: [newParameter({ name: 'latitude', type: 'number', description: 'Such as 52.23', required: true }), newParameter({ name: 'longitude', type: 'number', description: 'Such as 21.01', required: true }), newParameter({ name: 'forecast_days', type: 'integer', description: '1 to 16' })] })],
      }
    : { ...blank('program'), name: 'count-words', description: 'Counts the words of a text', parameters: [newParameter({ name: 'words', description: 'The text', required: true })], script: SCRIPTS.javascript }
export const emptyTool = blank

export function draftOfTool({ name, tool, script }: Pick<OwnToolInfo, 'name' | 'tool' | 'script'>): ToolDraft {
  if (!tool) return blank('api')
  const start = { ...blank(tool.kind), name, description: tool.description, script: script ?? '' }
  return tool.kind === 'api'
    ? { ...start, address: tool.address, secret: tool.secret, actions: tool.actions.map((action) => newAction({ ...action, parameters: draftParameters(action.parameters) })) }
    : { ...start, language: tool.language, secrets: tool.secrets, timeout: `${tool.timeout}`, parameters: draftParameters(tool.parameters) }
}

/** The parameters a path asks for join the list; one that was only there for the path goes with it. */
export function followPath(action: ActionDraft, path: string): ActionDraft {
  const [before, now] = [placeholders(action.path), placeholders(path)]
  const kept = action.parameters.filter((entry) => now.includes(entry.name) || !before.includes(entry.name) || entry.description)
  const added = now.filter((name) => /^[A-Za-z0-9_.-]+$/.test(name) && !kept.some((entry) => entry.name === name)).map((name) => newParameter({ name, required: true }))
  return { ...action, path, parameters: [...added, ...kept].map((entry) => (now.includes(entry.name) ? { ...entry, in: '', required: true } : entry)) }
}

const parametersOf = (list: ParameterDraft[], api: boolean) => list.map(({ name, type, description, required, in: place }) => ({ name, type, description, required, ...(api && place ? { in: place } : {}) }))

export type ToolProblem = { field: string; text: string }
/** The tool as it is saved, or what to correct first. */
export function readDraft(draft: ToolDraft): { tool: OwnTool; script: string } | ToolProblem {
  const wrong = toolNameProblem(draft.name)
  if (wrong) return { field: 'name', text: wrong }
  const { kind, description } = draft
  try {
    const tool = readTool(
      kind === 'api'
        ? { kind, description, address: draft.address, secret: draft.secret, actions: draft.actions.map(({ key: _, parameters, ...action }) => ({ ...action, parameters: parametersOf(parameters, true) })) }
        : { kind, description, language: draft.language, secrets: draft.secrets, timeout: Number(draft.timeout), parameters: parametersOf(draft.parameters, false) },
    )
    return { tool, script: readScript(tool, draft.script) }
  } catch (error) {
    if (error instanceof OwnToolError) return { field: error.field, text: error.message }
    throw error
  }
}

// --- Trying it ----------------------------------------------------------------

/** The typed example values as input; an empty field is left out. */
export function inputOf(parameters: OwnParameter[], typed: Record<string, string>): { input: Record<string, unknown> } | ToolProblem {
  const input: [string, unknown][] = []
  for (const { name, type, required } of parameters) {
    const text = typed[name] ?? ''
    if (!text.trim()) {
      if (required) return { field: name, text: 'This is needed.' }
      continue
    }
    if (type === 'string') {
      input.push([name, text])
      continue
    }
    let value: unknown
    try {
      value = JSON.parse(text)
    } catch {
      value = undefined
    }
    const fits: Record<Exclude<OwnType, 'string'>, boolean> = { number: typeof value === 'number', integer: Number.isInteger(value), boolean: typeof value === 'boolean', array: Array.isArray(value), object: Boolean(value) && typeof value === 'object' && !Array.isArray(value) }
    if (!fits[type]) return { field: name, text: { number: 'Write a number.', integer: 'Write a whole number.', boolean: 'Choose yes or no.', array: 'Write a JSON list, such as ["a", "b"].', object: 'Write a JSON object, such as {"a": 1}.' }[type] }
    input.push([name, value])
  }
  return { input: Object.fromEntries(input) }
}

/** What "Let the agent make it" puts into a new chat's message box. */
export const ASK_AGENT = 'Make me a tool of my own. It should connect to '
