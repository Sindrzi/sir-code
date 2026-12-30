// The person's lasting answers to "may this run?": what a rule is, and how it
// reads in the approval card and in Settings.

/** Deny wins over ask, ask over allow. */
export type RuleEffect = 'allow' | 'ask' | 'deny'
export type RuleScope = 'chat' | 'project' | 'all'

export const isRuleEffect = (value: unknown): value is RuleEffect => value === 'allow' || value === 'ask' || value === 'deny'
export const isRuleScope = (value: unknown): value is RuleScope => value === 'chat' || value === 'project' || value === 'all'

/** The tool name of a rule about changing files, whichever tool does it. */
export const FILES = 'files'
/** Tools whose rule is about a folder, and those whose rule may name a site. */
export const FOLDER_RULES = [FILES, 'delete_file']
export const SITE_RULES = ['http_request', 'download_file']

export type PermissionRule = {
  id: string
  effect: RuleEffect
  /** `run_command`, `files`, or the exact name of a tool. */
  tool: string
  /** A command ("bun test *" takes any arguments), a folder, a site, or ''. */
  match: string
  scope: RuleScope
  /** The chat, folder or project it holds in; '' for everywhere. */
  place: string
  placeName: string
  createdAt: number
}

/** One way to answer "always" in the approval card. */
export type RuleOption = { label: string; tool: string; matches: string[] }
export type RuleOffer = {
  conversationId: string
  options: RuleOption[]
  scopes: { id: RuleScope; label: string }[]
}

/** What a rule covers, in words. `code` is shown as typed. */
export function ruleWords(tool: string, match: string, effect: RuleEffect = 'allow'): { text: string; code: string } {
  if (tool === 'run_command') return match && (match.endsWith(' *') || effect !== 'allow') ? { text: 'Commands that start with', code: match.replace(/ \*$/, '') } : { text: match ? 'The command' : 'Every command', code: match }
  if (tool === FILES) return { text: 'Change files in', code: match }
  if (tool === 'delete_file') return { text: 'Delete files in', code: match }
  if (tool === 'http_request') return { text: match ? 'Send requests to' : 'Send requests to any site', code: match }
  if (tool === 'download_file') return { text: match ? 'Download files from' : 'Download files from any site', code: match }
  return { text: 'Use the tool', code: tool }
}
