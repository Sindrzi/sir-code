// Whether a tool call runs, asks the person or is refused, with the person's
// lasting rules taken into account (Settings → Security).
//
// Deny wins, then ask, then allow. An allow rule only answers the question
// ask mode would have put to the person: it opens nothing in plan mode, does
// not reach outside the chat's folder, and does not cover messages to agents
// that work without asking. When a call is not clearly covered, it asks.

import { commandProblem, commandsOf } from '../shared/commandList'
import { needsApproval, outputFileOf, savesElsewhere, type ApprovalMode } from '../shared/config'
import { isMcpTool } from '../shared/mcp'
import { isOwnTool, isOwnVersion } from '../shared/ownTools'
import { inputRecord } from '../shared/plan'
import { FILES, ruleWords, SITE_RULES, type PermissionRule, type RuleEffect, type RuleOffer, type RuleOption, type RuleScope } from '../shared/rules'
import { commandAllowed, commandCaught, commandOffers, commandRuleProblem, commandStart, commandUnclear } from './commandRules'
import { gitToolReads } from './planMode'
import { callService, type ServiceEnv } from './service'
import { TOOL_PATHS, writtenBy } from './toolPaths'
import { ALL_TOOLS } from './tools'
import { waitedCall } from './waitCall'

type Place = { path: string; real: string; home: string }
export type StoredRule = { id: string; effect: RuleEffect; tool: string; match: string; scope: RuleScope; place: string; created_at: number }

/** Tools that differ from project to project under the same name. */
const isConnected = (name: string) => isMcpTool(name) || isOwnTool(name)

/** Where paths lead, links followed. Null when the desktop service does not answer. */
export async function resolvePaths(env: ServiceEnv, root: string | null, paths: string[]): Promise<(Place | null)[] | null> {
  try {
    const response = await callService(env, '/resolve', {
      json: { root, paths },
      signal: AbortSignal.timeout(5_000),
    })
    const answer = response.ok ? ((await response.json()) as { paths?: (Place | null)[] }) : null
    return answer?.paths?.length === paths.length ? answer.paths : null
  } catch {
    return null
  }
}

/** The folder and project a chat works in, as its rules see them. */
export async function chatPlace(db: D1Database, owner: string, conversationId: string): Promise<{ folder: string | null; projectId: string | null }> {
  const row = await db
    .prepare(`SELECT c.workdir, c.project_id, c.kind, p.path FROM conversations c LEFT JOIN projects p ON p.id = c.project_id AND p.owner_sub = c.owner_sub WHERE c.owner_sub = ? AND c.id = ?`)
    .bind(owner, conversationId)
    .first<{ workdir: string | null; project_id: string | null; kind: string; path: string | null }>()
  return { folder: row?.kind === 'chat' ? null : row?.workdir?.trim() || row?.path?.trim() || null, projectId: row?.project_id ?? null }
}
/** What a project rule is kept under: the folder, so it goes where the work is. */
export const projectPlace = ({ folder, projectId }: { folder: string | null; projectId: string | null }) => folder ?? (projectId ? `project:${projectId}` : null)

// --- Files ----------------------------------------------------------------

const EDITS = new Set(['write_file', 'edit_file', 'edit_lines', 'edit_many', 'create_dir', 'move_file'])
const DELETES = new Set(['delete_file'])
const text = (value: unknown) => (typeof value === 'string' && value.trim() ? value.trim() : null)

/** Every path a call writes to, or null when that is unclear. */
function writtenPaths(name: string, input: Record<string, unknown>): string[] | null {
  const paths = [...writtenBy(name, input), ...(savesElsewhere(input) ? [text(outputFileOf(input)) ?? undefined] : [])]
  return paths.every((path) => path !== undefined) ? paths : null
}

const tidy = (path: string) => {
  const plain = path.replace(/\\/g, '/').replace(/\/+$/, '')
  return /^[A-Za-z]:/.test(plain) ? plain.toLowerCase() : plain
}
/** `target` seen from `folder`: '' for the folder itself, null for outside. */
function below(folder: string, target: string, loose = false): string | null {
  let [from, to] = [tidy(folder), tidy(target)]
  if (loose) [from, to] = [from.toLowerCase(), to.toLowerCase()]
  return to === from ? '' : to.startsWith(`${from}/`) ? to.slice(from.length + 1) : null
}
/** Folders that decide what the agent or git may do. No rule opens them. */
const GUARDED = /(^|\/)\.(git|sircode|claude|codex|ssh|gnupg|aws|husky)(\/|$)/i
/** A hidden name, or a spelling Windows reads as another name. */
const ODD = /(^|\/)\.|[. ](\/|$)|:|~\d/

const folderCovers = (rule: Place, target: Place) =>
  [[rule.path, target.path], [rule.real, target.real]].every(([folder, path]) => {
    const rest = below(folder, path)
    return rest !== null && rest !== '' && !ODD.test(rest) && !GUARDED.test(tidy(path))
  })

/** Changes that take more than one file with them. */
const sweeping = (name: string, input: Record<string, unknown>) =>
  (name === 'delete_file' && Boolean(input.recursive)) || ((name === 'move_file' || name === 'download_file') && Boolean(input.overwrite))

// --- Sites and single tools -----------------------------------------------

const siteOf = (value: unknown): string | null => {
  try {
    const url = new URL(String(value))
    return /^https?:$/.test(url.protocol) ? url.host.toLowerCase() : null
  } catch {
    return null
  }
}

/** Tools that can do anything at all, or cannot be undone. Asked each time. */
const EVERY_TIME = new Set([
  'terminal_start', 'terminal_write', 'write_env_file', 'create_own_tool', 'update_own_tool', 'delete_own_tool', 'delete_chat', 'browser_eval', 'artifact_delete', 'send_message', 'send_subagent_message', 'resume_subagent',
  'computer_use_windows', 'computer_use_ocr', 'computer_use_keyboard', 'computer_use_mouse', 'computer_use_script', 'computer_use_explore', 'computer_use_macros',
  'computer_use_write', 'computer_use_user_click', 'computer_use_ui', 'computer_use_mode',
])

// --- The answer -----------------------------------------------------------

/** Every command a call runs, whichever tool carries them; null when it runs none. */
function commandsIn(name: string, input: Record<string, unknown>): string[] | null {
  if (name === 'run_command') return commandsOf(input)
  if (name === 'terminal_write') return [text(input.input) ?? '']
  if (name === 'git') return [['git', input.subcommand, ...(Array.isArray(input.args) ? input.args : [])].join(' ')]
  return null
}

export type Judged = { answer: 'run' } | { answer: 'ask'; always?: RuleOffer } | { answer: 'block'; reason: string }
export type JudgedCall = {
  env: ServiceEnv
  db: D1Database
  owner: string
  conversationId: string
  folder: string | null
  projectId: string | null
  mode: ApprovalMode
  name: string
  input: unknown
  /** It writes to an agent that acts without asking; no rule answers that. */
  toAgent: boolean
  /** For an own tool: which one it is exactly. */
  version?: string
}

export async function rulesFor(db: D1Database, owner: string, conversationId: string, place: string | null): Promise<StoredRule[]> {
  const rows = await db
    .prepare(`SELECT id, effect, tool, match, scope, place, created_at FROM permission_rules WHERE owner_sub = ? AND (scope = 'all' OR (scope = 'chat' AND place = ?) OR (scope = 'project' AND place = ?))`)
    .bind(owner, conversationId, place ?? '\0')
    .all<StoredRule>()
  return rows.results ?? []
}

export async function judgeCall(call: JudgedCall): Promise<Judged> {
  const waited = waitedCall(call.name, call.input)
  if (waited) {
    const judged = await judgeCall({ ...call, ...waited })
    // The card is about a call that is repeated, so it offers no rule.
    return judged.answer === 'ask' ? { answer: 'ask' } : judged
  }
  const { env, db, owner, conversationId, mode, name } = call
  // In Chat mode it is the chat's own folder, which the service knows.
  const folder = env.OWN_FILES !== undefined ? '.' : call.folder
  // A command no check can read is not one to ask about either.
  const problem = name === 'run_command' ? commandProblem(inputRecord(call.input)) : null
  if (problem) return { answer: 'block', reason: problem }
  const rules = await rulesFor(db, owner, conversationId, projectPlace(call))
  const input = inputRecord(call.input)
  // The git tool is for looking, but `stash drop` and `tag x` go through it too.
  const changesGit = name === 'git' && !gitToolReads(inputRecord(call.input) ?? {})
  const asks = mode === 'ask' && (call.toAgent || changesGit || needsApproval(name, call.input))
  const strict = rules.filter((rule) => rule.effect !== 'allow')
  if (!strict.length && !asks) return { answer: 'run' }
  if (!input) return { answer: asks || strict.some((rule) => rule.tool === name) ? 'ask' : 'run' }

  const commands = commandsIn(name, input)
  const paths = writtenPaths(name, input)
  const folderRules = rules.filter((rule) => rule.tool === FILES || rule.tool === 'delete_file')
  // Looked up only when a rule or an offer depends on it.
  const wanted = paths?.length && (folderRules.length || asks) ? [...paths, ...folderRules.map((rule) => rule.match), ...(folder ? [folder] : [])] : []
  // The other paths are whole ones, so they stay the same from anywhere.
  const from = Object.hasOwn(TOOL_PATHS, name) && TOOL_PATHS[name].inWorkspace ? null : folder
  const places = wanted.length ? await resolvePaths(env, from, wanted) : []
  const targets = places && paths ? places.slice(0, paths.length) : null
  const placeOf = new Map(folderRules.map((rule, index) => [rule.id, places?.[(paths?.length ?? 0) + index] ?? null]))

  /** Whether a deny or ask rule is about this call; null when it cannot be told. */
  const caught = (rule: StoredRule): boolean | null => {
    if (rule.tool === 'run_command') {
      if (!commands) return false
      return commands.some((command) => commandCaught(command, rule.match)) || (commands.some(commandUnclear) ? null : false)
    }
    if (rule.tool === FILES || rule.tool === 'delete_file') {
      if (paths && !paths.length) return false
      if (rule.tool === 'delete_file' && name !== 'delete_file') return false
      const base = placeOf.get(rule.id)
      if (!targets || targets.some((target) => !target)) return null
      return targets.some((target) => [rule.match, base?.path, base?.real].some((from) => from && [target!.path, target!.real].some((to) => below(from, to, true) !== null || (name !== 'write_file' && below(to, from, true) !== null))))
    }
    if (rule.tool !== name) return false
    if (!rule.match) return true
    const site = siteOf(input.url)
    return site === null ? null : site === rule.match || site.endsWith(`.${rule.match}`)
  }
  const verdicts = strict.map((rule) => ({ rule, hit: caught(rule) }))
  const denied = verdicts.find(({ rule, hit }) => hit && rule.effect === 'deny')
  if (denied) {
    const words = ruleWords(denied.rule.tool, denied.rule.match, 'deny')
    return {
      answer: 'block',
      reason: `A rule the person set blocks this: ${words.text}${words.code ? ` ${words.code}` : ''}. It did not run. Do not look for another way to do the same; tell them if the task needs it (Settings → Security).`,
    }
  }
  // Plan mode decides by its own list what may run.
  if (mode === 'plan') return { answer: 'run' }
  // A rule the person made to be asked is not to be answered away in the card.
  if (verdicts.some(({ hit }) => hit !== false)) return { answer: 'ask' }
  // What a chat without a computer writes lands only among its own files.
  if (!asks || (env.TOOLS && EDITS.has(name) && !call.toAgent)) return { answer: 'run' }
  if (call.toAgent) return { answer: 'ask' }

  const allowing = rules.filter((rule) => rule.effect === 'allow')
  const { output_file: _, ...plain } = input
  const saves = savesElsewhere(input)
  const own = changesGit || needsApproval(name, plain)
  const sure = targets?.every((target) => target !== null) ? (targets as Place[]) : null
  const inFolders = (list: Place[], tool: string) => list.length > 0 && list.every((target) => allowing.some((rule) => rule.tool === tool && placeOf.get(rule.id) && folderCovers(placeOf.get(rule.id)!, target)))
  const home = folder && places ? places[places.length - 1] : null
  const inChat = (target: Place) => home !== null && folderCovers(home, target)

  const inside = name === 'run_command' && cwdFine(input.cwd) && (await startInside(env, folder, commands!.map((command) => commandStart(command, text(input.cwd) ?? ''))))

  /** Whether the tool itself is covered; its output_file is looked at apart. */
  const covered = (): boolean => {
    if (EVERY_TIME.has(name) || changesGit) return false
    if (name === 'run_command') {
      const patterns = allowing.filter((rule) => rule.tool === name).map((rule) => rule.match)
      return inside && commands!.every((command) => commandAllowed(command, patterns, inside))
    }
    if (EDITS.has(name) || DELETES.has(name)) {
      if (sweeping(name, input) || !sure) return false
      const list = saves ? sure.slice(0, -1) : sure
      return DELETES.has(name) ? list.every(inChat) && inFolders(list, name) : inFolders(list, FILES)
    }
    if (name === 'download_file' && (sweeping(name, input) || !sure?.every((target) => !ODD.test(below(home?.path ?? target.home, target.path) ?? '.') && !GUARDED.test(tidy(target.path)) && !GUARDED.test(tidy(target.real)) && (!home || inChat(target))))) return false
    if (isOwnTool(name)) return allowing.some((rule) => rule.tool === name && Boolean(call.version) && rule.match === call.version)
    return allowing.some((rule) => rule.tool === name && (!rule.match || rule.match === siteOf(input.url)))
  }
  if ((!own || covered()) && (!saves || (sure !== null && inFolders(sure.slice(-1), FILES)))) return { answer: 'run' }

  const options = saves && own ? [] : offers()
  if (!options.length) return { answer: 'ask' }
  const place = projectPlace(call)
  return {
    answer: 'ask',
    always: {
      conversationId,
      options,
      scopes: [
        { id: 'chat', label: 'This chat' },
        ...(place ? [{ id: 'project' as const, label: call.projectId ? 'This project' : 'This folder' }] : []),
        // Another project may call a different server by the same name.
        ...(isConnected(name) ? [] : [{ id: 'all' as const, label: 'Everywhere' }]),
      ],
    },
  }

  function offers(): RuleOption[] {
    if (EVERY_TIME.has(name) || changesGit || sweeping(name, input!)) return []
    if (name === 'run_command') return inside ? commandOffers(commands!, inside).map((offer) => ({ ...offer, tool: name })) : []
    if (saves || EDITS.has(name) || DELETES.has(name)) {
      if (!sure) return []
      const tool = DELETES.has(name) ? name : FILES
      if (DELETES.has(name) && !sure.every(inChat)) return []
      // A link that leads out of the chat's folder: its name would mislead.
      if (home && sure.some((target) => below(home.path, target.path) !== null && below(home.real, target.real) === null)) return []
      const folders = [parentOf(sure.map((target) => target.path)), ...(home ? [home.path] : [])].filter((from): from is string => from !== null)
      return [...new Set(folders)]
        .filter((from) => !folderProblem(from) && sure.every((target) => folderCovers({ path: from, real: home && from === home.path ? home.real : realParent(target, from), home: '' }, target)))
        .map((from) => ({ label: `${ruleWords(tool, from).text} ${from === home?.path ? 'the whole folder ' : ''}${from}`, tool, matches: [from] }))
    }
    if (SITE_RULES.includes(name)) {
      const site = siteOf(input!.url)
      return site ? [{ label: `${ruleWords(name, site).text} ${site}`, tool: name, matches: [site] }] : []
    }
    if (isOwnTool(name)) return call.version ? [{ label: `Every use of ${name}, until the tool changes`, tool: name, matches: [call.version] }] : []
    return [{ label: `Every use of ${name}`, tool: name, matches: [''] }]
  }
}

/** Whether commands that start in these places all start in the chat's folder, links followed. */
async function startInside(env: ServiceEnv, folder: string | null, starts: (string | null)[]): Promise<boolean> {
  const elsewhere = [...new Set(starts)].filter((start) => start !== '')
  if (!elsewhere.length) return true
  if (!folder || !elsewhere.every((start) => start !== null)) return false
  const [home, ...places] = (await resolvePaths(env, folder, [folder, ...elsewhere])) ?? []
  if (!home) return false
  return places.every((at) => at !== null && [below(home.path, at.path), below(home.real, at.real)].every((rest) => rest !== null && !ODD.test(rest)))
}

/** A command that starts in another folder is asked about. */
const cwdFine = (cwd: unknown) => cwd === undefined || cwd === null || cwd === '' || (typeof cwd === 'string' && !ODD.test(cwd.replace(/^\.\/?/, '')) && !/^[\\/~]/.test(cwd))

/** The folder all of these are in. */
function parentOf(paths: string[]): string | null {
  const split = paths.map((path) => path.split(/[\\/]/).slice(0, -1))
  const [first] = split
  let shared = 0
  while (shared < first.length && split.every((parts) => parts[shared] === first[shared])) shared++
  const folder = first.slice(0, shared).join(paths[0].includes('\\') ? '\\' : '/')
  return folder || null
}
/** The real folder behind `from`, taken from a file in it. Differs when a link lies between. */
function realParent(target: Place, from: string): string {
  const rest = below(from, target.path)
  return rest !== null && target.real.replace(/\\/g, '/').toLowerCase().endsWith(`/${rest.toLowerCase()}`) ? target.real.slice(0, target.real.length - rest.length - 1) : '\0'
}

/** Why an allow rule cannot be about this folder, or null. */
const folderProblem = (folder: string): string | null =>
  !/^([A-Za-z]:[\\/]|\/)/.test(folder) || tidy(folder).split('/').filter(Boolean).length < (/^[A-Za-z]:/.test(folder) ? 2 : 1)
    ? 'Choose a folder, not a whole disk.'
    : GUARDED.test(tidy(folder))
      ? 'That folder decides what the agent may do, so it is asked about each time.'
      : null

const KNOWN = new Set(ALL_TOOLS.map((tool) => tool.function.name))

/** A rule as it is saved, or why it cannot be. */
export async function checkRule(env: ServiceEnv, rule: { effect: RuleEffect; tool: string; match: string; scope: RuleScope }): Promise<{ match: string } | { problem: string }> {
  const allow = rule.effect === 'allow'
  const match = rule.match.trim()
  if (match.length > 2_000) return { problem: 'That is too long for a rule.' }
  if (rule.tool === 'run_command') {
    const command = match.replace(/\s+\*$/, ' *')
    const problem = commandRuleProblem(command, allow)
    return problem ? { problem } : { match: command }
  }
  if (rule.tool === FILES || rule.tool === 'delete_file') {
    if (!/^([A-Za-z]:[\\/]|\/|~([\\/]|$))/.test(match)) return { problem: 'Give the whole path of a folder, for example ~/projects/shop.' }
    const places = await resolvePaths(env, null, [match])
    if (!places) return { problem: 'Open the Sir Code desktop app to make a rule about a folder.' }
    if (!places[0]) return { problem: 'That folder cannot be used.' }
    const problem = allow ? (folderProblem(places[0].path) ?? folderProblem(places[0].real)) : null
    return problem ? { problem } : { match: places[0].path }
  }
  if (!KNOWN.has(rule.tool) && !/^(?:mcp|own)__[\w-]+$/.test(rule.tool)) return { problem: `There is no tool called ${rule.tool.slice(0, 80)}.` }
  if (allow && EVERY_TIME.has(rule.tool)) return { problem: `${rule.tool} can do too much to be always allowed. Sir Code asks each time.` }
  if (allow && isConnected(rule.tool) && rule.scope === 'all') return { problem: isOwnTool(rule.tool) ? 'Allow a tool of your own for one project or chat: another project may have a different tool of that name.' : 'Allow a tool of an MCP server for one project or chat: another project may use the same name for a different server.' }
  if (SITE_RULES.includes(rule.tool)) {
    const site = match ? siteOf(/^https?:\/\//i.test(match) ? match : `https://${match}`) : ''
    if (site === null || (allow && !site)) return { problem: 'Give a site, for example api.github.com.' }
    return { match: site }
  }
  if (isOwnTool(rule.tool)) {
    // To be allowed is for one exact version; to ask or block is for whatever has the name.
    if (!allow) return { match: '' }
    return isOwnVersion(match) ? { match } : { problem: 'Allow a tool of your own from the question in a chat: the rule is for exactly the version you see there.' }
  }
  return match ? { problem: 'A rule about this tool covers every use of it.' } : { match: '' }
}

export const asRule = (row: StoredRule, placeName: string): PermissionRule => ({
  id: row.id,
  effect: row.effect,
  tool: row.tool,
  match: row.match,
  scope: row.scope,
  place: row.place,
  placeName,
  createdAt: Number(row.created_at),
})
