// One tool call, shown as the thing it did rather than as its JSON: a file's
// contents coloured by its language, a diff for an edit, a shell line for a
// command. The arguments are still there, folded away.

import hljs from 'highlight.js/lib/common'
import {
  ArrowLeft,
  ArrowRight,
  ArrowRightLeft,
  Bell,
  Bot,
  Braces,
  Check,
  ChevronDown,
  Clipboard,
  Clock,
  Code2,
  Copy,
  Cpu,
  Download,
  ExternalLink,
  Eye,
  FileText,
  FolderOpen,
  FolderPlus,
  GitBranch,
  Globe,
  Hand,
  History,
  Image,
  Keyboard,
  Layers,
  Link,
  List,
  ListChecks,
  Loader2,
  MessageSquare,
  Mic,
  MousePointerClick,
  Pencil,
  Play,
  Plug,
  Plus,
  RefreshCw,
  Search,
  ScrollText,
  Volume2,
  Send,
  Sparkles,
  Terminal,
  Trash2,
  Users,
  KeyRound,
  Wrench,
  X,
  XCircle,
  type LucideIcon,
} from 'lucide-react'
import { useMemo, useState } from 'react'

import { readCommands, readCommandEnds } from '../../shared/commandList'
import { mcpNames } from '../../shared/mcp'
import { ownNames } from '../../shared/ownTools'
import { isProse, shownLine, shownText } from '../../shared/shownText'
import { asMedia, toolMedia } from '../../shared/toolMedia'
import type { ToolCall } from '../../shared/types'
import { cx } from '../lib/cx'
import { webSources } from '../lib/sources'
import { ToolMedia, useToolMedia } from './FileEmbed'
import { PathText } from './FileLink'
import { Markdown } from './Markdown'
import { MoveToBackgroundButton } from './MoveToBackground'
import { PlanCall } from './PlanAttachment'
import { SiteIcon } from './SiteIcon'

/** Beyond this a preview stops: the whole file is one click away in the editor. */
const MAX_LINES = 400
/** Line-level diffing is quadratic; past this many lines it is shown plainly. */
const MAX_DIFF_CELLS = 400_000
/** How many unchanged lines stay around a change. */
const CONTEXT = 3

/** File extension to the language highlight.js knows. */
const LANGUAGES: Record<string, string> = {
  ts: 'typescript',
  tsx: 'typescript',
  mts: 'typescript',
  cts: 'typescript',
  js: 'javascript',
  jsx: 'javascript',
  mjs: 'javascript',
  cjs: 'javascript',
  json: 'json',
  jsonc: 'json',
  md: 'markdown',
  mdx: 'markdown',
  css: 'css',
  scss: 'scss',
  less: 'less',
  html: 'xml',
  htm: 'xml',
  xml: 'xml',
  svg: 'xml',
  vue: 'xml',
  svelte: 'xml',
  py: 'python',
  rb: 'ruby',
  php: 'php',
  rs: 'rust',
  go: 'go',
  java: 'java',
  kt: 'kotlin',
  swift: 'swift',
  c: 'c',
  h: 'c',
  cpp: 'cpp',
  cxx: 'cpp',
  hpp: 'cpp',
  cs: 'csharp',
  sh: 'bash',
  bash: 'bash',
  zsh: 'bash',
  ps1: 'powershell',
  yml: 'yaml',
  yaml: 'yaml',
  toml: 'ini',
  ini: 'ini',
  sql: 'sql',
  diff: 'diff',
}

type ToolTone = 'neutral' | 'accent' | 'info' | 'danger' | 'warning'
type ToolMeta = { label: string; icon: LucideIcon; tone?: ToolTone; hint?: string }

/** Every tool gets a human name and a mark, so the timeline reads like work. */
const TOOL_META: Record<string, ToolMeta> = {
  ask_questions: { label: 'Ask the person', icon: MessageSquare, hint: 'A question popup' },
  create_own_tool: { label: 'Make a tool', icon: Wrench },
  update_own_tool: { label: 'Change a tool', icon: Wrench },
  test_own_tool: { label: 'Test a tool', icon: Wrench },
  list_own_tools: { label: 'Your own tools', icon: Wrench },
  delete_own_tool: { label: 'Delete a tool', icon: Trash2, tone: 'danger' },
  request_secret: { label: 'Ask for a secret', icon: KeyRound, hint: 'A form only you can fill in' },
  list_secrets: { label: 'List secrets', icon: KeyRound, hint: 'Names, never values' },
  write_env_file: { label: 'Write .env file', icon: KeyRound, hint: 'Keys in plain text' },
  read_skill: { label: 'Open skill', icon: Layers, hint: 'A procedure' },
  open_tools: { label: 'Open tools', icon: Layers, hint: 'More tools or skills for this chat' },
  search_tools: { label: 'Find tools', icon: Search, hint: 'Tools and skills that fit a task' },
  list_skills: { label: 'List skills', icon: Layers },
  present_plan: { label: 'Present plan', icon: ListChecks, hint: 'Waits for your approval' },
  todo_write: { label: 'Update plan', icon: ListChecks, hint: 'Shown above the composer' },
  code_outline: { label: 'Outline', icon: Braces, hint: 'Declarations and lines' },
  diff_files: { label: 'Compare files', icon: ArrowRightLeft, hint: 'Unified diff' },
  json_query: { label: 'Read JSON', icon: FileText, hint: 'One value' },
  list_files: { label: 'List files', icon: FolderOpen, hint: 'Workspace' },
  find_files: { label: 'Find files', icon: Search, hint: 'By name' },
  read_file: { label: 'Read file', icon: FileText },
  read_many: { label: 'Read files', icon: FileText },
  file_info: { label: 'File info', icon: FileText },
  write_file: { label: 'Write file', icon: FileText, tone: 'accent' },
  edit_file: { label: 'Edit file', icon: Pencil, tone: 'accent' },
  edit_lines: { label: 'Edit lines', icon: List, tone: 'accent' },
  edit_many: { label: 'Edit files', icon: Pencil, tone: 'accent' },
  grep: { label: 'Search code', icon: Search },
  create_dir: { label: 'Create folder', icon: FolderPlus, tone: 'accent' },
  move_file: { label: 'Move file', icon: ArrowRightLeft, tone: 'accent' },
  delete_file: { label: 'Delete file', icon: Trash2, tone: 'danger' },
  run_command: { label: 'Run command', icon: Terminal },
  run_python: { label: 'Run Python', icon: Code2, tone: 'accent' },
  web_search: { label: 'Web search', icon: Search, tone: 'info' },
  fetch_url: { label: 'Read page', icon: Globe, tone: 'info' },
  http_request: { label: 'Fetch', icon: Globe, tone: 'info' },
  port_check: { label: 'Check port', icon: Link, tone: 'info' },
  wait_for_http: { label: 'Wait for server', icon: Clock, tone: 'info' },
  download_file: { label: 'Download file', icon: Download, tone: 'info' },
  git: { label: 'Git', icon: GitBranch },
  system_info: { label: 'System info', icon: Cpu, hint: 'This computer' },
  clipboard_read: { label: 'Read clipboard', icon: Clipboard, hint: 'System clipboard' },
  clipboard_write: { label: 'Copy to clipboard', icon: Copy },
  web_open: { label: 'Open page', icon: Globe, tone: 'info' },
  web_navigate: { label: 'Go to page', icon: Globe, tone: 'info' },
  web_info: { label: 'Page info', icon: Eye, tone: 'info', hint: 'Current page' },
  web_snapshot: { label: 'Page structure', icon: List, tone: 'info', hint: 'Current page' },
  web_find: { label: 'Find on page', icon: Search, tone: 'info' },
  web_text: { label: 'Read page text', icon: FileText, tone: 'info', hint: 'Whole page' },
  web_html: { label: 'Read page HTML', icon: Code2, tone: 'info', hint: 'Whole document' },
  web_get: { label: 'Inspect element', icon: MousePointerClick, tone: 'info' },
  web_wait: { label: 'Wait for page', icon: Clock, tone: 'info' },
  web_press: { label: 'Press key', icon: Keyboard, tone: 'info' },
  web_hover: { label: 'Hover element', icon: MousePointerClick, tone: 'info' },
  web_scroll: { label: 'Scroll page', icon: MousePointerClick, tone: 'info' },
  web_select: { label: 'Select option', icon: ListChecks, tone: 'info' },
  web_eval: { label: 'Run in page', icon: Code2, tone: 'info' },
  web_console: { label: 'Page console', icon: ScrollText, tone: 'info', hint: 'Messages and errors' },
  web_screenshot: { label: 'Screenshot page', icon: Image, tone: 'info' },
  web_forward: { label: 'Forward page', icon: ArrowRight, tone: 'info' },
  web_reload: { label: 'Reload page', icon: RefreshCw, tone: 'info' },
  web_click: { label: 'Click element', icon: MousePointerClick, tone: 'info' },
  web_type: { label: 'Type on page', icon: Keyboard, tone: 'info' },
  browser_status: { label: 'Browser extension', icon: Globe, tone: 'info', hint: 'Connection' },
  browser_tabs: { label: 'Browser tabs', icon: List, tone: 'info', hint: 'Real browser' },
  browser_navigate: { label: 'Open in browser', icon: Globe, tone: 'info' },
  browser_snapshot: { label: 'Browser page', icon: Eye, tone: 'info', hint: 'Structure and text' },
  browser_text: { label: 'Read browser page', icon: FileText, tone: 'info' },
  browser_click: { label: 'Click in browser', icon: MousePointerClick, tone: 'info' },
  browser_type: { label: 'Type in browser', icon: Keyboard, tone: 'info' },
  browser_press: { label: 'Press key in browser', icon: Keyboard, tone: 'info' },
  browser_scroll: { label: 'Scroll browser', icon: MousePointerClick, tone: 'info' },
  browser_wait: { label: 'Wait for browser', icon: Clock, tone: 'info' },
  browser_eval: { label: 'Run in browser', icon: Code2, tone: 'info' },
  browser_screenshot: { label: 'Screenshot browser', icon: Image, tone: 'info' },
  web_back: { label: 'Back a page', icon: ArrowLeft, tone: 'info' },
  preview_close: { label: 'Close preview', icon: X },
  preview_reload: { label: 'Reload preview', icon: RefreshCw },
  artifact_create: { label: 'Create artifact', icon: Layers, tone: 'accent' },
  artifact_update: { label: 'Update artifact', icon: Layers, tone: 'accent' },
  artifact_read: { label: 'Read artifact', icon: FileText },
  artifact_list: { label: 'List artifacts', icon: List, hint: 'Saved artifacts' },
  artifact_delete: { label: 'Delete artifact', icon: Trash2, tone: 'danger' },
  terminal_start: { label: 'Start terminal', icon: Terminal, tone: 'accent' },
  terminal_shell: { label: 'Switch shell', icon: Terminal, tone: 'accent' },
  terminal_write: { label: 'Write to terminal', icon: Keyboard, tone: 'accent' },
  terminal_read: { label: 'Read terminal', icon: ScrollText, tone: 'accent' },
  terminal_list: { label: 'List terminals', icon: List, tone: 'accent', hint: 'Open terminals' },
  terminal_close: { label: 'Close terminal', icon: X, tone: 'danger' },
  process_list: { label: 'List processes', icon: Cpu, hint: 'This computer' },
  notify: { label: 'Notification', icon: Bell, tone: 'warning' },
  open_path: { label: 'Open in sidebar', icon: FolderOpen },
  attach_file: { label: 'Attach file', icon: Image, tone: 'accent' },
  image_info: { label: 'Image info', icon: Image, tone: 'info' },
  image_crop: { label: 'Crop image', icon: Image, tone: 'info' },
  image_ocr: { label: 'Read image text', icon: FileText, tone: 'info' },
  generate_image: { label: 'Generate image', icon: Image, tone: 'accent' },
  transcribe_audio: { label: 'Transcribe audio', icon: Mic, tone: 'info' },
  speak: { label: 'Speak text', icon: Volume2, tone: 'accent' },
  decide: { label: 'Quick decision', icon: ListChecks, tone: 'info' },
  voice_settings: { label: 'Voice settings', icon: Volume2, tone: 'accent' },
  image_bbox: { label: 'Find in image', icon: Eye, tone: 'info' },
  read_history: { label: 'Read history', icon: History },
  search_chats: { label: 'Search chats', icon: Search },
  read_chat: { label: 'Read chat', icon: MessageSquare },
  chat_usage: { label: 'Chat usage', icon: List, hint: 'All chats' },
  save_fact: { label: 'Remember fact', icon: Sparkles, tone: 'accent' },
  delete_fact: { label: 'Forget fact', icon: Sparkles, tone: 'danger' },
  list_notes: { label: 'List notes', icon: List, hint: 'Saved notes' },
  read_note: { label: 'Read note', icon: FileText },
  save_note: { label: 'Save note', icon: Pencil, tone: 'accent' },
  append_note: { label: 'Append to note', icon: Pencil, tone: 'accent' },
  delete_note: { label: 'Delete note', icon: Trash2, tone: 'danger' },
  // Claude Code's own, in a chat with Claude Agent.
  ToolSearch: { label: 'Look for tools', icon: Search },
  Skill: { label: 'Use a skill', icon: Sparkles },
  TaskOutput: { label: 'Task output', icon: ScrollText },
  TaskStop: { label: 'Stop task', icon: X, tone: 'danger' },
  spawn_subagent: { label: 'Start helper', icon: Bot, tone: 'accent' },
  spawn_history_researcher: { label: 'Start history helper', icon: Search, tone: 'accent' },
  list_subagents: { label: 'List helpers', icon: Users, hint: 'This chat' },
  send_subagent_message: { label: 'Message helper', icon: Send, tone: 'accent' },
  stop_subagent: { label: 'Stop helper', icon: X, tone: 'danger' },
  resume_subagent: { label: 'Resume helper', icon: Play, tone: 'accent' },
  delete_subagent: { label: 'Delete helper', icon: Trash2, tone: 'danger' },
  wait_subagent: { label: 'Wait for helper', icon: Clock },
  send_message: { label: 'Send message', icon: Send, tone: 'accent' },
  list_agents: { label: 'List agents', icon: Users, hint: 'Chats and helpers' },
  wait_for: { label: 'Wait for', icon: Clock, tone: 'info' },
  task_output: { label: 'Task output', icon: ScrollText },
  task_stop: { label: 'Stop task', icon: X, tone: 'danger' },
  list_tasks: { label: 'List tasks', icon: ListChecks, hint: 'Background work' },
  schedule_task: { label: 'Schedule task', icon: Clock, tone: 'accent' },
  list_schedules: { label: 'List scheduled tasks', icon: Clock, hint: 'This account' },
  update_schedule: { label: 'Change scheduled task', icon: Clock, tone: 'accent' },
  delete_schedule: { label: 'Delete scheduled task', icon: Trash2, tone: 'danger' },
  create_chats: { label: 'Create chats', icon: MessageSquare, tone: 'accent' },
  list_chats: { label: 'List chats', icon: List, hint: 'This account' },
  list_projects: { label: 'List projects', icon: FolderOpen, hint: 'This account' },
  list_models: { label: 'List models', icon: Cpu, hint: 'Available models' },
  open_chat: { label: 'Open chat', icon: MessageSquare },
  start_chat: { label: 'Start chat', icon: Play, tone: 'accent' },
  update_chat: { label: 'Update chat', icon: Pencil, tone: 'accent' },
  duplicate_chat: { label: 'Duplicate chat', icon: Copy },
  delete_chat: { label: 'Delete chat', icon: Trash2, tone: 'danger' },
  list_prompt_queue: { label: 'Prompt queue', icon: List, hint: 'This chat' },
  add_prompt_to_queue: { label: 'Queue prompt', icon: Plus, tone: 'accent' },
  update_queued_prompt: { label: 'Update queued prompt', icon: Pencil, tone: 'accent' },
  remove_queued_prompt: { label: 'Remove queued prompt', icon: Trash2, tone: 'danger' },
}

const TOOL_TONE: Record<ToolTone, string> = {
  neutral: 'bg-surface-2 text-muted',
  accent: 'bg-accent-soft text-accent',
  info: 'bg-info-soft text-info',
  danger: 'bg-danger-soft text-danger',
  warning: 'bg-warning-soft text-warning',
}

/** The friendly name and icon of a tool. */
export function metaFor(name: string): ToolMeta {
  const mcp = mcpNames(name)
  if (mcp) return { label: `${mcp.server}: ${mcp.tool.replace(/_/g, ' ')}`, icon: Plug, tone: 'info' }
  const own = ownNames(name)
  if (own) return { label: `${own.tool}: ${own.action.replace(/_/g, ' ')}`, icon: Wrench, tone: 'info' }
  return TOOL_META[name] ?? { label: name.replace(/_/g, ' '), icon: Wrench }
}

export function languageFor(path: unknown): string | null {
  if (typeof path !== 'string' || !path) return null
  const name = path.split(/[\\/]/).pop() ?? path
  const extension = name.includes('.') ? name.slice(name.lastIndexOf('.') + 1).toLowerCase() : ''
  const language = LANGUAGES[extension]
  return language && hljs.getLanguage(language) ? language : null
}

const escapeHtml = (text: string) => text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')

/** One line of code, coloured. Highlighting per line keeps line numbers aligned. */
function highlightLine(line: string, language: string | null): string {
  if (!language) return escapeHtml(line)
  try {
    return hljs.highlight(line, { language, ignoreIllegals: true }).value
  } catch {
    return escapeHtml(line)
  }
}

type DiffLine = { kind: 'same' | 'add' | 'del' | 'gap'; text: string; oldLine?: number; newLine?: number }

/** A line diff of two versions, with the unchanged stretches trimmed. */
function lineDiff(before: string[], after: string[]): DiffLine[] {
  const out: DiffLine[] = []
  const lines = before.length * after.length > MAX_DIFF_CELLS ? null : diffLines(before, after)
  if (!lines) {
    before.forEach((text, index) => out.push({ kind: 'del', text, oldLine: index + 1 }))
    after.forEach((text, index) => out.push({ kind: 'add', text, newLine: index + 1 }))
    return out
  }
  // Keep the diff readable: unchanged runs become a single gap row.
  let run: DiffLine[] = []
  const flush = () => {
    if (run.length > CONTEXT * 2 + 1) {
      out.push(...run.slice(0, CONTEXT), { kind: 'gap', text: '' }, ...run.slice(-CONTEXT))
    } else out.push(...run)
    run = []
  }
  for (const line of lines) {
    if (line.kind === 'same') run.push(line)
    else {
      flush()
      out.push(line)
    }
  }
  flush()
  return out
}

/** Classic LCS diff: shared lines stay, the rest is removed then added. */
function diffLines(before: string[], after: string[]): DiffLine[] {
  let start = 0
  while (start < before.length && start < after.length && before[start] === after[start]) start++
  let endBefore = before.length
  let endAfter = after.length
  while (endBefore > start && endAfter > start && before[endBefore - 1] === after[endAfter - 1]) {
    endBefore--
    endAfter--
  }
  const a = before.slice(start, endBefore)
  const b = after.slice(start, endAfter)
  const rows = a.length + 1
  const columns = b.length + 1
  const table = Array.from({ length: rows }, () => new Uint32Array(columns))
  for (let i = a.length - 1; i >= 0; i--) {
    for (let j = b.length - 1; j >= 0; j--) {
      table[i][j] = a[i] === b[j] ? table[i + 1][j + 1] + 1 : Math.max(table[i + 1][j], table[i][j + 1])
    }
  }
  const out: DiffLine[] = []
  for (let index = 0; index < start; index++) out.push({ kind: 'same', text: before[index], oldLine: index + 1, newLine: index + 1 })
  let i = 0
  let j = 0
  while (i < a.length || j < b.length) {
    if (i < a.length && j < b.length && a[i] === b[j]) {
      out.push({ kind: 'same', text: a[i], oldLine: start + i + 1, newLine: start + j + 1 })
      i++
      j++
    } else if (j < b.length && (i === a.length || table[i][j + 1] > table[i + 1][j])) {
      // On a tie a removed line comes first, like a unified diff.
      out.push({ kind: 'add', text: b[j], newLine: start + j + 1 })
      j++
    } else {
      out.push({ kind: 'del', text: a[i], oldLine: start + i + 1 })
      i++
    }
  }
  const shift = after.length - before.length
  for (let index = endBefore; index < before.length; index++) {
    out.push({ kind: 'same', text: before[index], oldLine: index + 1, newLine: index + 1 + shift })
  }
  return out
}

function CodeLines({
  lines,
  language,
  diff,
  numbered = true,
}: {
  lines: string[]
  language: string | null
  /** A diff colours each line and its +/- gutter instead of a single line number. */
  diff?: boolean
  numbered?: boolean
}) {
  const shown = lines.slice(0, MAX_LINES)
  return (
    <div className="code-view scrollbar-thin">
      {shown.map((line, index) => {
        const gutter = diff ? (line.startsWith('+') ? '+' : line.startsWith('-') ? '-' : ' ') : null
        const content = diff ? line.slice(1) : line
        const gap = Boolean(diff && !content.trim() && content.length === 0)
        return (
          <div
            key={index}
            className={cx('flex min-w-max', gutter === '+' && 'bg-[#14311f]', gutter === '-' && 'bg-[#3a1e1a]', gap && 'bg-white/[0.04]')}
          >
            {numbered && (
              <span className="w-10 shrink-0 select-none pr-2 text-right text-[11px] leading-[1.6] text-white/30">{index + 1}</span>
            )}
            {diff && (
              <span
                className={cx(
                  'w-3 shrink-0 select-none text-[11px] leading-[1.6]',
                  gutter === '+' ? 'text-[#a8d08d]' : gutter === '-' ? 'text-[#e88f80]' : 'text-white/20',
                )}
              >
                {gutter}
              </span>
            )}
                        <code
              className={cx('whitespace-pre pr-3 leading-[1.6]', gutter === '+' && 'text-[#d7efc8]', gutter === '-' && 'text-[#f0c5bd]')}
              dangerouslySetInnerHTML={{ __html: highlightLine(content, language) || ' ' }}
            />
          </div>
        )
      })}
      {lines.length > MAX_LINES && (
        <div className="px-3 py-1 text-[11px] text-white/40">… {lines.length - MAX_LINES} more lines</div>
      )}
    </div>
  )
}

/** A small +N −N marker, for the header and for edits. */
function Counts({ added, removed }: { added: number; removed?: number }) {
  return (
    <span className="flex shrink-0 items-center gap-1.5 font-mono text-[11.5px]">
      <span className="text-success">+{added}</span>
      {removed !== undefined && removed > 0 && <span className="text-danger">−{removed}</span>}
    </span>
  )
}

/** Far more than one line shows. */
const LONGEST_LINE = 4_000
/** Text of a call on one line, with nothing in it unseen: a longer one ends in a mark that says so. */
const tidy = (text: string, prose = false) => {
  const words = text.length > LONGEST_LINE ? text.trimStart() : text
  const line = shownText(words.slice(0, LONGEST_LINE), prose).replace(/\s+/g, ' ').trim()
  return words.length > LONGEST_LINE ? `${line} …` : line
}

/** The part of a tool call's input worth putting on one line. */
export function summarize(tool: ToolCall): string {
  const input = (typeof tool.input === 'object' && tool.input ? tool.input : {}) as Record<string, unknown>
  const value = (key: string) => (typeof input[key] === 'string' ? tidy(input[key] as string, isProse(tool.name, key)) : '')

  if (tool.name === 'move_file') return [value('from'), value('to')].filter(Boolean).join('  →  ')
  if (tool.name === 'create_chats' && Array.isArray(input.chats)) {
    const count = input.chats.length
    return `${count} ${count === 1 ? 'chat' : 'chats'}`
  }
  if (tool.name === 'read_many' && Array.isArray(input.files)) return `${input.files.length} ${input.files.length === 1 ? 'file' : 'files'}`
  if (tool.name === 'ask_questions' && Array.isArray(input.questions)) {
    const count = input.questions.length
    return `${count} ${count === 1 ? 'question' : 'questions'}`
  }
  if (tool.name === 'todo_write' && Array.isArray(input.todos)) {
    const done = input.todos.filter((todo) => todo && typeof todo === 'object' && (todo as Record<string, unknown>).status === 'done').length
    return `${done}/${input.todos.length} done`
  }
  if (tool.name === 'present_plan') return value('title')
  if (tool.name === 'read_skill') return [value('name'), value('section')].filter(Boolean).join(' · ')
  if (tool.name === 'open_tools' && Array.isArray(input.categories)) {
    return input.categories
      .filter((id): id is string => typeof id === 'string')
      .map((id) => {
        const [top, sub] = id.trim().split('/')
        if (top === 'skills' && sub) return `${sub} skills`
        const name = top.charAt(0).toUpperCase() + top.slice(1)
        return sub ? `${name}: ${sub}` : name
      })
      .join(', ')
  }
  if (tool.name === 'search_tools') {
    const listed = (key: string) => (Array.isArray(input[key]) ? (input[key] as unknown[]).filter((item): item is string => typeof item === 'string') : [])
    const query = `"${value('query') || [...listed('keywords'), ...listed('names')].join(', ')}"`
    if (tool.status !== 'completed' || !tool.output) return query
    const found = [...tool.output.matchAll(/^(?:Now available|Skills that fit) \((\d+)\)/gm)].reduce((sum, match) => sum + Number(match[1]), 0)
    return `${query} · ${found ? `${found} found` : 'none found'}`
  }
  if (tool.name === 'send_message') {
    const message = value('message')
    return [value('to'), message.length > 60 ? `${message.slice(0, 60)}…` : message].filter(Boolean).join(' · ')
  }
  if (tool.name === 'task_output' || tool.name === 'task_stop') return value('task_id')
  if (tool.name === 'schedule_task' || tool.name === 'update_schedule') return [value('name') || value('id'), value('cron') || value('run_at')].filter(Boolean).join(' · ')
  if (tool.name === 'diff_files') return [value('a'), value('b')].filter(Boolean).join('  →  ')
  if (tool.name === 'run_command') {
    const read = readCommands(input)
    if ('error' in read) return Object.keys(input).length ? JSON.stringify(input) : ''
    const [first, ...more] = read.commands
    return `${tidy(first)}${more.length ? ` +${more.length}` : ''}`
  }
  if (tool.name === 'run_python') {
    const lines = value('code').split('\n').map((line) => line.trim()).filter(Boolean)
    return tidy(lines.find((line) => !/^(?:#|import |from |"""|''')/.test(line)) ?? lines[0] ?? '')
  }
  if (tool.name === 'json_query') return [value('path'), value('query')].filter(Boolean).join('  ·  ')
  if (tool.name === 'generate_image') return value('prompt')
  if (tool.name === 'decide') {
    const { items, questions, items_file } = (tool.input ?? {}) as { items?: unknown; questions?: { question?: unknown }[]; items_file?: unknown }
    const asked = Array.isArray(questions) ? questions : []
    const first = typeof asked[0]?.question === 'string' ? asked[0].question : ''
    const about = Array.isArray(items) && items.length > 1 ? `${items.length} items` : typeof items_file === 'string' ? items_file : ''
    return [first && asked.length > 1 ? `${first} +${asked.length - 1}` : first, about].filter(Boolean).join('  ·  ')
  }
  if (tool.name === 'transcribe_audio') return value('path') || value('url')
  if (tool.name === 'speak') return value('text')
  if (tool.name === 'web_type') {
    const text = value('text')
    const selector = value('selector')
    return [text, selector && `in ${selector}`].filter(Boolean).join(' ')
  }
  if (tool.name === 'web_click') return value('selector') || value('text') || value('url')
  if (tool.name === 'browser_click')
    return value('ref') || value('selector') || value('text') || (typeof input.x === 'number' ? `${input.x},${typeof input.y === 'number' ? input.y : ''}` : '')
  if (tool.name === 'browser_type') return [value('text'), value('ref') && `in ${value('ref')}`, value('selector') && `in ${value('selector')}`].filter(Boolean).join(' ')
  if (tool.name === 'browser_tabs') return [value('action'), value('url') || value('query')].filter(Boolean).join(' ') || 'list'
  if (tool.name === 'list_files' && !value('path')) return 'Workspace'
  if (tool.name === 'find_files') return [value('pattern'), value('path') && `in ${value('path')}`].filter(Boolean).join(' ')
  if (tool.name === 'edit_many' && Array.isArray(input.edits)) {
    const count = input.edits.length
    return `${count} ${count === 1 ? 'edit' : 'edits'}`
  }
  if (tool.name === 'port_check') return `${value('host') || '127.0.0.1'}:${input.port ?? ''}`
  if (tool.name === 'wait_for_http') return value('url')
  if (tool.name === 'wait_for') return value('what') || value('path') || value('tool')

  for (const key of ['command', 'query', 'url', 'path', 'cwd', 'from', 'filePath', 'session', 'selector', 'key', 'title', 'topic', 'task', 'message', 'question', 'content', 'description', 'prompt', 'text', 'id']) {
    const found = value(key)
    if (found) return found
  }
  return tool.title ?? ''
}

/** A card's title and the detail beside it. A sent message is titled by its receiver. */
export function headline(tool: ToolCall): { label: string; detail: string } {
  const detail = shownLine(summarize(tool))
  const to = tool.name === 'send_message' ? (tool.input as { to?: unknown } | undefined)?.to : undefined
  if (typeof to !== 'string' || !to.trim()) return { label: shownLine(metaFor(tool.name).label), detail }
  const name = tidy(to)
  return { label: `Message to ${name}`, detail: detail.slice(name.length).replace(/^ · /, '') }
}

const text = (value: unknown) => (typeof value === 'string' ? value : '')
const linesOf = (value: unknown) => text(value).split('\n')

/** The path a tool worked on: a link where the file is there. */
function ToolPath({ path, fallback = '' }: { path: string; fallback?: string }) {
  const name = path || fallback
  return <span className="font-mono">{path ? <PathText text={path} whole /> : name}</span>
}

type Edit = { old_string: string; new_string: string }

/** The edits an `edit_file` call carries, in either of its two shapes. */
function editsOf(input: Record<string, unknown>): Edit[] {
  const list = Array.isArray(input.edits) ? input.edits : [{ old_string: input.old_string, new_string: input.new_string }]
  return list
    .map((edit) => (typeof edit === 'object' && edit ? (edit as Record<string, unknown>) : {}))
    .filter((edit) => typeof edit.old_string === 'string' && typeof edit.new_string === 'string')
    .map((edit) => ({ old_string: edit.old_string as string, new_string: edit.new_string as string }))
}

/** `read_file` answers with a header line, then the text; show only the text. */
function fileText(output: string): string {
  const header = /^File: .*?\n\n/
  return header.test(output) ? output.replace(header, '') : output
}

function FilePreview({ path, content, color = true }: { path: unknown; content: string; color?: boolean }) {
  const language = color ? languageFor(path) : null
  return <CodeLines lines={content.replace(/\n$/, '').split('\n')} language={language} />
}

function Inline({ children }: { children: React.ReactNode }) {
  return <div className="px-1 py-1.5 font-mono text-[11.5px] leading-relaxed text-muted">{children}</div>
}

/** Label/value rows for the arguments of a tool, with empty values left out. */
export function Fields({ rows }: { rows: Array<[string, React.ReactNode]> }) {
  const shown = rows.filter(([, value]) => value !== undefined && value !== null && value !== '' && value !== false)
  if (!shown.length) return null
  return (
    <div className="rounded-tile bg-surface-2/70 px-2.5 py-2">
      <dl className="space-y-1.5">
        {shown.map(([label, value], index) => (
          <div key={`${label}-${index}`} className="flex gap-3 text-[12px] leading-[1.55]">
            <dt className="w-[4.6rem] shrink-0 text-faint">{label}</dt>
            <dd className="min-w-0 flex-1 break-words text-muted">{value}</dd>
          </div>
        ))}
      </dl>
    </div>
  )
}

/** A tool's text output, kept scrollable instead of pushing the timeline down. */
export function OutputBlock({ text, label = 'Output', max = 'max-h-64', tone }: { text?: string; label?: string; max?: string; tone?: 'danger' }) {
  if (!text) return null
  return (
    <div>
      <p className="mb-1 px-0.5 text-[10px] font-semibold uppercase tracking-[0.07em] text-faint">{label}</p>
      <pre
        className={cx(
          'scrollbar-thin overflow-auto whitespace-pre-wrap break-words rounded-tile px-2.5 py-2 font-mono text-[11.5px] leading-relaxed',
          max,
          tone === 'danger' ? 'bg-danger-soft/45 text-danger' : 'bg-surface-2 text-muted',
        )}
      >
        {text}
      </pre>
    </div>
  )
}

function ScriptBlock({ code, language = 'bash', label }: { code: string; language?: string; label?: string }) {
  if (!code) return null
  return (
    <div>
      {label && <p className="mb-1 px-0.5 text-[10px] font-semibold uppercase tracking-[0.07em] text-faint">{label}</p>}
      <CodeLines lines={linesOf(code)} language={language} numbered={false} />
    </div>
  )
}

/** The pages behind a web tool call, with their numbering kept. */
function SourceCards({ tool, limit = 6 }: { tool: ToolCall; limit?: number }) {
  const sources = webSources([tool]).slice(0, limit)
  if (!sources.length) return null
  return (
    <div>
      <p className="mb-1 px-0.5 text-[10px] font-semibold uppercase tracking-[0.07em] text-faint">Sources</p>
      <div className="space-y-1">
        {sources.map((source, index) => (
          <a
            key={source.url}
            href={source.url}
            target="_blank"
            rel="noreferrer"
            className="group flex min-w-0 items-center gap-2 rounded-tile border border-line/70 bg-surface-2/60 px-2.5 py-1.5 transition-colors hover:border-line-strong hover:bg-surface-2"
          >
            <SiteIcon host={source.host} />
            <span className="grid size-4 shrink-0 place-items-center rounded-[4px] bg-surface-2 font-mono text-[9px] font-semibold text-muted">{source.number ?? index + 1}</span>
            <span className="min-w-0 flex-1 truncate text-[12px] text-muted">{source.title}</span>
            <span className="hidden max-w-[9rem] shrink-0 truncate text-[10.5px] text-faint sm:block">{source.host}</span>
            <ExternalLink className="size-3 shrink-0 text-faint opacity-0 transition-opacity group-hover:opacity-100" />
          </a>
        ))}
      </div>
    </div>
  )
}

/** The first pages behind a web call, kept on the folded card so its sources show at once. */
function SourceStrip({ tool, limit = 3 }: { tool: ToolCall; limit?: number }) {
  const sources = webSources([tool])
  if (!sources.length) return null
  const shown = sources.slice(0, limit)
  const rest = sources.length - shown.length
  return (
    <div className="flex min-w-0 flex-wrap items-center gap-1.5 border-t border-line/60 px-2.5 py-1.5">
      <span className="shrink-0 text-[10px] font-semibold uppercase tracking-[0.07em] text-faint">Sources</span>
      {shown.map((source, index) => (
        <a
          key={source.url}
          href={source.url}
          target="_blank"
          rel="noreferrer"
          title={source.url}
          className="group flex min-w-0 max-w-[18rem] items-center gap-1.5 rounded-[6px] border border-line/70 bg-surface-2/60 px-1.5 py-0.5 text-[11px] text-muted transition-colors hover:border-line-strong hover:text-fg"
        >
          <SiteIcon host={source.host} />
          <span className="grid size-4 shrink-0 place-items-center rounded-[3px] bg-surface-2 font-mono text-[9px] font-semibold text-muted">{source.number ?? index + 1}</span>
          <span className="min-w-0 truncate">{source.title}</span>
        </a>
      ))}
      {rest > 0 && <span className="shrink-0 text-[11px] text-faint">+{rest} more</span>}
    </div>
  )
}

/** A folder listing with the header and notes the listing tool writes around it. */
/** The most the tool itself lists; a chat file made to be long would stop the window. */
const MOST_ENTRIES = 1_000

export function FileListing({ output }: { output: string }) {
  const blocks = output.split(/\n\n+/)
  const where = blocks[0]?.startsWith('Workspace folder:') ? blocks[0] : ''
  const listing = (where ? blocks[1] : blocks[0]) ?? ''
  const [headline, ...lines] = listing.split('\n')
  const entries = lines.filter((entry) => entry.trim())
  const notes = blocks.slice(where ? 2 : 1).join('\n\n').trim()
  if (!listing && !notes) return <Inline>No result arrived.</Inline>
  return (
    <div className="overflow-hidden rounded-tile bg-surface-2/70">
      {where && <p className="truncate border-b border-line/60 px-2.5 py-1.5 font-mono text-[10.5px] text-faint" title={where}>{where}</p>}
      <div className="px-2.5 pb-1 pt-2 text-[11.5px] text-muted">{headline}</div>
      <div className="scrollbar-thin max-h-60 overflow-y-auto px-1.5 pb-1.5">
        {entries.slice(0, MOST_ENTRIES).map((entry, index) => {
          const empty = entry.trim() === '(empty)'
          const folder = entry.trimEnd().endsWith('/')
          const Icon = folder ? FolderOpen : FileText
          return (
            <div key={index} className="flex items-center gap-2 rounded-[5px] px-1.5 py-1 font-mono text-[11.5px] text-muted hover:bg-surface">
              {!empty && <Icon className={cx('size-3.5 shrink-0', folder ? 'text-accent' : 'text-faint')} />}
              <span className="truncate">{entry.trim()}</span>
            </div>
          )
        })}
        {entries.length > MOST_ENTRIES && <p className="px-1.5 py-1 text-[11px] text-faint">… {(entries.length - MOST_ENTRIES).toLocaleString('en-US')} more</p>}
      </div>
      {notes && <p className="border-t border-line/60 px-2.5 py-1.5 text-[11px] leading-relaxed text-faint">{notes}</p>}
    </div>
  )
}

/** A short piece of prose from a task-style tool, with its line breaks kept. */
function TaskText({ children, label = 'Task' }: { children: string; label?: string }) {
  if (!children) return null
  return (
    <div className="rounded-tile bg-surface-2/70 px-2.5 py-2">
      <p className="mb-1 text-[10px] font-semibold uppercase tracking-[0.07em] text-faint">{label}</p>
      <p className="whitespace-pre-wrap break-words text-[12.5px] leading-[1.6] text-muted">{children}</p>
    </div>
  )
}

/**
 * Plain lines become a bullet list, so a note always reads as loose points.
 * Lines that already carry Markdown (a bullet, a heading) are left alone.
 */
function asList(value: string): string {
  return value
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean)
    .map((line) => (/^([-*+]|\d+\.)\s|^#{1,6}\s|^>\s|^```/.test(line) ? line : `- ${line}`))
    .join('\n')
}

/** `read_note` answers with a heading, a description and the text. */
function parseNote(output: string): { title: string; description: string; body: string } | null {
  const lines = output.split('\n')
  const at = lines.findIndex((line) => line.startsWith('# '))
  if (at === -1) return null
  const title = lines[at].slice(2).trim()
  let index = at + 1
  const description: string[] = []
  while (index < lines.length && lines[index].trim() && !lines[index].startsWith('Last updated:')) {
    description.push(lines[index].trim())
    index++
  }
  while (index < lines.length && !lines[index].startsWith('Last updated:')) index++
  const body = lines
    .slice(index + 1)
    .join('\n')
    .trim()
  return { title, description: description.join(' '), body }
}

/** `list_notes` is already Markdown; bold the titles for a quicker read. */
function tidyNoteList(output: string): string {
  return output
    .split('\n')
    .map((line) => line.replace(/^- (.+?) — (.+?) \(updated .+\)$/, '- **$1** — $2').replace(/^- (.+?) \(updated .+\)$/, '- **$1**'))
    .join('\n')
}

function NotePreview({ title, description, body }: { title: string; description?: string; body?: string }) {
  return (
    <div className="rounded-tile bg-surface-2 px-3 py-2.5">
      <Markdown className="prose-chat prose-note">{`## ${title}${description ? `\n\n*${description}*` : ''}`}</Markdown>
      {body && (
        <div className="mt-1.5">
          <Markdown className="prose-chat prose-note">{asList(body)}</Markdown>
        </div>
      )}
    </div>
  )
}

/** What a run_command call runs, each command of a list with how it ended. */
export function RunCommand({ tool }: { tool: ToolCall }) {
  const read = readCommands(tool.input)
  // A call that was refused is shown as it came.
  if ('error' in read) return <CodeLines lines={linesOf(shownText(JSON.stringify(tool.input ?? {}, null, 2)))} language="json" numbered={false} />
  const { commands, mode } = read
  if (commands.length === 1) return <CodeLines lines={linesOf(shownText(commands[0]))} language="bash" numbered={false} />
  const ends = readCommandEnds(tool.output ?? '', commands.length)
  // Until the list ends, only commands that all run at once are known to be running.
  const until = tool.status === 'declined' ? 'not run' : tool.status === 'running' && mode === 'parallel' ? 'running' : ''
  return (
    <ol className="space-y-1.5">
      {commands.map((command, index) => {
        const end = ends?.[index] ?? until
        return (
          <li key={index}>
            <div className="mb-0.5 flex items-center gap-2 px-0.5 text-[11.5px] text-faint">
              <span>{index + 1}</span>
              {end && <span className={end === 'exit code 0' || end === 'not run' || end === 'running' ? undefined : 'text-danger'}>{end}</span>}
            </div>
            <CodeLines lines={linesOf(shownText(command))} language="bash" numbered={false} />
          </li>
        )
      })}
    </ol>
  )
}

export function ToolCallCard({
  tool,
  replyId,
  startedAt,
}: {
  tool: ToolCall
  /** The live reply this call belongs to; without it the call cannot be moved. */
  replyId?: string | null
  startedAt?: number
}) {
  const [open, setOpen] = useState(false)
  const [raw, setRaw] = useState(false)
  const busy = tool.status === 'running' || tool.status === 'pending'
  const failed = tool.status === 'error'
  const declined = tool.status === 'declined'
  const input = (typeof tool.input === 'object' && tool.input ? tool.input : {}) as Record<string, unknown>
  const output = tool.output ?? ''
  const path = input.path ?? input.from
  // A picture, a film or a sound stands here itself, not its path.
  const media = useMemo(() => toolMedia(tool), [tool.name, tool.status, tool.input, tool.output])
  const [broken, setBroken] = useState<string[]>([])
  const embeds = useToolMedia(media).filter((embed) => !broken.includes(embed.path))
  /** A path whose picture stands above needs no line of its own. */
  const shown = (value: unknown) => embeds.length > 0 && asMedia(value) !== null

  // What this call changed, for the header: a write is all additions, an edit
  // counts both sides of its diff.
  const { added, removed, edits } = useMemo(() => {
    if (tool.name === 'write_file') {
      const content = linesOf(input.content)
      return { added: content.length, removed: 0, edits: [] as Edit[] }
    }
    if (tool.name === 'edit_file') {
      const edits = editsOf(input)
      let added = 0
      let removed = 0
      for (const edit of edits) {
        const diff = lineDiff(linesOf(edit.old_string), linesOf(edit.new_string))
        added += diff.filter((line) => line.kind === 'add').length
        removed += diff.filter((line) => line.kind === 'del').length
      }
      return { added, removed, edits }
    }
    return { added: 0, removed: 0, edits: [] as Edit[] }
  }, [tool.name, input])

  const body = () => {
    if (raw) {
      return (
        <>
          {tool.input !== undefined && (
            <OutputBlock text={JSON.stringify(tool.input, null, 2)} label="Arguments" max="max-h-56" />
          )}
          <OutputBlock text={output} />
        </>
      )
    }

    if (tool.name === 'write_file') {
      return (
        <>
          <div className="mb-1.5 flex items-center gap-2 px-0.5 text-[11.5px] text-faint">
            <span className="truncate"><ToolPath path={text(path)} fallback="file" /></span>
            <Counts added={added} />
          </div>
          <FilePreview path={path} content={text(input.content)} />
          {output && <Inline>{output}</Inline>}
        </>
      )
    }

    if (tool.name === 'edit_file') {
      return (
        <>
          <div className="mb-1.5 flex items-center gap-2 px-0.5 text-[11.5px] text-faint">
            <span className="truncate"><ToolPath path={text(path)} fallback="file" /></span>
            <Counts added={added} removed={removed} />
            {edits.length > 1 && <span className="shrink-0">{edits.length} edits</span>}
          </div>
          {edits.length === 0 && <Inline>No text changes were sent.</Inline>}
          {edits.map((edit, index) => {
            const diff = lineDiff(linesOf(edit.old_string), linesOf(edit.new_string))
            const rows = diff.map((line) =>
              line.kind === 'add' ? `+${line.text}` : line.kind === 'del' ? `-${line.text}` : line.kind === 'gap' ? ' ' : ` ${line.text}`,
            )
            return (
              <div key={index} className={index ? 'mt-2' : undefined}>
                {edits.length > 1 && <div className="mb-1 text-[11px] text-faint">edit {index + 1}</div>}
                <CodeLines lines={rows} language={languageFor(path)} diff numbered={false} />
              </div>
            )
          })}
          {output && <Inline>{output}</Inline>}
        </>
      )
    }

    if (tool.name === 'save_fact' || tool.name === 'delete_fact') {
      const topic = text(input.topic)
      const value = text(input.value)
      return (
        <>
          <div className="rounded-tile bg-surface-2 px-3 py-2.5">
            <p className="font-mono text-[11px] uppercase tracking-wide text-faint">{topic || 'fact'}</p>
            {value && <Markdown className="prose-chat prose-note mt-0.5">{value}</Markdown>}
          </div>
          {output && <p className="px-0.5 text-[11.5px] text-faint">{output}</p>}
        </>
      )
    }

    if (tool.name === 'read_note') {
      const note = parseNote(output)
      return (
        <>
          {note ? <NotePreview title={note.title} description={note.description} body={note.body} /> : <Inline>No note arrived.</Inline>}
        </>
      )
    }

    if (tool.name === 'save_note' || tool.name === 'append_note') {
      const title = text(input.title)
      const description = tool.name === 'save_note' ? text(input.description) : ''
      const body = tool.name === 'save_note' ? text(input.content) : text(input.text)
      return (
        <>
          <NotePreview title={title || 'note'} description={description} body={body} />
          {output && <p className="px-0.5 text-[11.5px] text-faint">{output}</p>}
        </>
      )
    }

    if (tool.name === 'list_notes' && output) {
      return (
        <>
          <div className="rounded-tile bg-surface-2 px-3 py-2.5">
            <Markdown className="prose-chat prose-note">{tidyNoteList(output)}</Markdown>
          </div>
        </>
      )
    }

    if (tool.name === 'delete_note') {
      return (
        <>
          <div className="rounded-tile bg-surface-2 px-3 py-2.5">
            <p className="font-mono text-[12px] text-faint">{text(input.title) || 'note'}</p>
          </div>
          {output && <p className="px-0.5 text-[11.5px] text-faint">{output}</p>}
        </>
      )
    }

    if (tool.name === 'read_history') {
      const query = text(input.query)
      return (
        <>
          <div className="mb-1.5 px-0.5 text-[11.5px] text-faint">
            {query ? `Earlier messages containing “${query}”` : 'Earlier messages in this chat'}
          </div>
          {output ? (
            <pre className="scrollbar-thin max-h-64 overflow-auto whitespace-pre-wrap break-words font-mono text-[11.5px] leading-relaxed text-muted">{output}</pre>
          ) : (
            <Inline>No messages arrived.</Inline>
          )}
        </>
      )
    }

    if (tool.name === 'read_file') {
      const content = fileText(output)
      return (
        <>
          <div className="mb-1.5 px-0.5 text-[11.5px] text-faint"><ToolPath path={text(path)} fallback="file" /></div>
          {content ? <FilePreview path={path} content={content} /> : <Inline>No content arrived.</Inline>}
        </>
      )
    }

    if (tool.name === 'run_command' || tool.name === 'run_python') {
      return (
        <>
          <div className="mb-1.5 px-0.5 text-[11.5px] text-faint">{tool.name === 'run_python' ? 'program' : 'command'}</div>
          {tool.name === 'run_python' ? <CodeLines lines={linesOf(shownText(text(input.code)))} language="python" /> : <RunCommand tool={tool} />}
          {output && (
            <>
              <div className="mb-1 mt-2 px-0.5 text-[11.5px] text-faint">output</div>
              <pre className="scrollbar-thin max-h-64 overflow-auto whitespace-pre-wrap break-words rounded-tile bg-surface-2 px-3 py-2 font-mono text-[11.5px] leading-relaxed text-muted">
                {output}
              </pre>
            </>
          )}
        </>
      )
    }

    if (tool.name === 'grep' || tool.name === 'search_files') {
      return (
        <>
          <Fields
            rows={[
              ['Query', <code className="font-mono">{text(input.query)}</code>],
              ['In', <ToolPath path={text(input.path)} fallback="workspace" />],
              ['Pattern', text(input.pattern) && <code className="font-mono">{text(input.pattern)}</code>],
              ['Mode', text(input.mode) || 'content'],
            ]}
          />
          <OutputBlock text={output || 'No matches.'} label="Matches" />
        </>
      )
    }

    if (tool.name === 'list_files') {
      return (
        <>
          <Fields
            rows={[
              ['Folder', <ToolPath path={text(input.path)} fallback="workspace" />],
              ['Pattern', text(input.pattern) && <code className="font-mono">{text(input.pattern)}</code>],
              ['Depth', input.depth !== undefined && String(input.depth)],
              ['Limit', input.limit !== undefined && String(input.limit)],
            ]}
          />
          <FileListing output={output} />
        </>
      )
    }

    if (tool.name === 'find_files') {
      return (
        <>
          <Fields
            rows={[
              ['Pattern', <code className="font-mono">{text(input.pattern)}</code>],
              ['In', <ToolPath path={text(input.path)} fallback="workspace" />],
              ['Limit', input.limit !== undefined && String(input.limit)],
            ]}
          />
          <OutputBlock text={output || 'No files found.'} label="Files" />
        </>
      )
    }

    if (tool.name === 'todo_write') {
      const steps = (Array.isArray(input.todos) ? input.todos : []).filter(
        (entry): entry is Record<string, unknown> => typeof entry === 'object' && entry !== null,
      )
      return (
        <>
          {steps.length > 0 && (
            <ol className="space-y-1">
              {steps.map((step, index) => (
                <li key={index} className="flex items-start gap-2 text-[12px] leading-snug">
                  <span className="mt-px w-3 shrink-0 font-mono text-[11px] text-faint">
                    {step.status === 'done' ? '✓' : step.status === 'in_progress' ? '→' : '·'}
                  </span>
                  <span className={step.status === 'done' ? 'text-faint line-through' : step.status === 'in_progress' ? 'text-fg' : 'text-muted'}>
                    {text(step.text)}
                  </span>
                </li>
              ))}
            </ol>
          )}
          <OutputBlock text={output} label="Plan" />
        </>
      )
    }

    if (tool.name === 'present_plan') return <PlanCall tool={tool} />

    if (tool.name === 'ask_questions') {
      const asked = (Array.isArray(input.questions) ? input.questions : []).filter(
        (entry): entry is Record<string, unknown> => typeof entry === 'object' && entry !== null,
      )
      return (
        <>
          {asked.map((entry, index) => (
            <div key={index} className={index ? 'mt-2' : undefined}>
              <p className="text-[12.5px] font-medium leading-snug">{text(entry.title)}</p>
              {text(entry.description) && <p className="mt-0.5 text-[11.5px] leading-snug text-faint">{text(entry.description)}</p>}
            </div>
          ))}
          <OutputBlock text={output || 'No answer arrived.'} label="Answers" />
        </>
      )
    }

    if (tool.name === 'file_info') {
      return (
        <>
          <Fields rows={[['Path', !shown(input.path) && <ToolPath path={text(input.path)} fallback="file" />]]} />
          <OutputBlock text={output} label="Details" />
        </>
      )
    }

    if (tool.name === 'read_many') {
      const files = Array.isArray(input.files) ? input.files.map(String) : []
      return (
        <>
          {files.length > 0 && (
            <div className="flex flex-wrap gap-1.5">
              {files.map((file) => (
                <span key={file} className="max-w-full truncate rounded-[6px] bg-surface-2 px-2 py-1 font-mono text-[11px] text-muted">
                  <ToolPath path={file} />
                </span>
              ))}
            </div>
          )}
          <OutputBlock text={output || 'No content arrived.'} label="Read files" />
        </>
      )
    }

    if (tool.name === 'edit_lines') {
      const lineEdits = (Array.isArray(input.edits) ? input.edits : []).filter(
        (edit): edit is Record<string, unknown> => typeof edit === 'object' && edit !== null,
      )
      return (
        <>
          <Fields
            rows={[
              ['File', <ToolPath path={text(input.path)} fallback="file" />],
              ['Changes', lineEdits.length ? `${lineEdits.length} ${lineEdits.length === 1 ? 'change' : 'changes'}` : 'none'],
            ]}
          />
          {lineEdits.map((edit, index) => {
            const op = text(edit.op) || (text(edit.content) ? 'replace' : 'delete')
            const start = edit.start_line ?? edit.after_line
            const end = edit.end_line
            const target = start !== undefined ? `line ${start}${end !== undefined && end !== start ? `–${end}` : ''}` : 'file'
            return (
              <div key={index} className={index ? 'mt-2' : undefined}>
                <div className="mb-1 flex items-center gap-2 px-0.5 text-[11px] text-faint">
                  <span className="font-mono text-muted">{op}</span>
                  <span>{target}</span>
                </div>
                {text(edit.content) && (
                  <CodeLines lines={linesOf(edit.content)} language={languageFor(input.path)} numbered={false} />
                )}
              </div>
            )
          })}
          <OutputBlock text={output} label="Result" />
        </>
      )
    }

    if (tool.name === 'edit_many') {
      const manyEdits = (Array.isArray(input.edits) ? input.edits : []).filter(
        (edit): edit is Record<string, unknown> => typeof edit === 'object' && edit !== null,
      )
      const files = [...new Set(manyEdits.map((edit) => text(edit.path)).filter(Boolean))]
      return (
        <>
          <Fields
            rows={[
              ['Files', files.length ? `${files.length} ${files.length === 1 ? 'file' : 'files'}` : 'none'],
              ['Edits', manyEdits.length ? `${manyEdits.length} ${manyEdits.length === 1 ? 'edit' : 'edits'}` : 'none'],
            ]}
          />
          {files.length > 0 && (
            <div className="mb-2 flex flex-wrap gap-1.5">
              {files.map((file) => (
                <span key={file} className="max-w-full truncate rounded-[6px] bg-surface-2 px-2 py-1 font-mono text-[11px] text-muted">
                  <ToolPath path={file} />
                </span>
              ))}
            </div>
          )}
          <OutputBlock text={output} label="Result" />
        </>
      )
    }

    if (tool.name === 'port_check') {
      return (
        <>
          <Fields
            rows={[
              ['Host', <code className="font-mono">{text(input.host) || '127.0.0.1'}</code>],
              ['Port', <code className="font-mono">{String(input.port ?? '')}</code>],
              ['Wait', input.wait_seconds !== undefined && `${input.wait_seconds}s`],
            ]}
          />
          <OutputBlock text={output} label="Result" />
        </>
      )
    }

    if (tool.name === 'wait_for_http') {
      return (
        <>
          <Fields
            rows={[
              ['URL', <code className="font-mono">{text(input.url)}</code>],
              ['Status', input.expected_status !== undefined && String(input.expected_status)],
              ['Text', text(input.text) && <code className="font-mono">{text(input.text)}</code>],
              ['Timeout', input.timeout_seconds !== undefined && `${input.timeout_seconds}s`],
            ]}
          />
          <OutputBlock text={output} label="Result" />
        </>
      )
    }

    if (tool.name === 'create_dir') {
      return (
        <>
          <Fields rows={[['Folder', <ToolPath path={text(input.path)} fallback="folder" />]]} />
          <OutputBlock text={output} label="Result" />
        </>
      )
    }

    if (tool.name === 'move_file') {
      return (
        <>
          <Fields
            rows={[
              ['From', <ToolPath path={text(input.from)} fallback="file" />],
              ['To', <ToolPath path={text(input.to)} fallback="new path" />],
              ['Overwrite', input.overwrite === true ? 'yes' : undefined],
            ]}
          />
          <OutputBlock text={output} label="Result" />
        </>
      )
    }

    if (tool.name === 'delete_file') {
      return (
        <>
          <Fields
            rows={[
              ['Path', <ToolPath path={text(input.path)} fallback="file" />],
              ['Recursive', input.recursive === true ? 'yes, including contents' : undefined],
            ]}
          />
          <OutputBlock text={output} label="Result" />
        </>
      )
    }

    if (tool.name === 'git') {
      const command = ['git', text(input.subcommand), ...(Array.isArray(input.args) ? input.args.map(String) : [])].filter(Boolean).join(' ')
      return (
        <>
          <Fields rows={[['Folder', <ToolPath path={text(input.cwd)} fallback="workspace" />]]} />
          <ScriptBlock code={command} label="Command" />
          <OutputBlock text={output} label="Repository" />
        </>
      )
    }

    if (tool.name === 'system_info') {
      const facts = output
        .split('\n')
        .map((line) => {
          const at = line.indexOf(':')
          return at > 0 ? ([line.slice(0, at), line.slice(at + 1).trim()] as [string, string]) : null
        })
        .filter((row): row is [string, string] => Boolean(row))
      return facts.length ? <Fields rows={facts} /> : <OutputBlock text={output} label="Computer" />
    }

    if (tool.name === 'clipboard_read') {
      return <OutputBlock text={output || 'The clipboard is empty.'} label="Clipboard" />
    }

    if (tool.name === 'clipboard_write') {
      return (
        <>
          <TaskText label="Copied text">{text(input.text)}</TaskText>
          <OutputBlock text={output} label="Clipboard" />
        </>
      )
    }

    if (tool.name === 'download_file') {
      return (
        <>
          <Fields
            rows={[
              ['From', <code className="break-all font-mono">{text(input.url)}</code>],
              ['Save as', <ToolPath path={text(input.path)} fallback="file" />],
              ['Overwrite', input.overwrite === true ? 'yes' : undefined],
            ]}
          />
          <OutputBlock text={output} label="Result" />
        </>
      )
    }

    if (tool.name === 'http_request') {
      const status = output.match(/^Status: (.+)$/m)?.[1] ?? ''
      const method = text(input.method).toUpperCase() || 'GET'
      return (
        <>
          <Fields
            rows={[
              ['Request', <span className="font-mono"><span className="text-info">{method}</span> {text(input.url)}</span>],
              ['Status', status && <span className="font-mono text-fg">{status}</span>],
              ['Headers', input.headers && typeof input.headers === 'object' ? `${Object.keys(input.headers as Record<string, unknown>).length} sent` : undefined],
            ]}
          />
          {input.json !== undefined && <ScriptBlock code={JSON.stringify(input.json, null, 2)} language="json" label="JSON body" />}
          {text(input.body) && <TaskText label="Body">{text(input.body)}</TaskText>}
          <OutputBlock text={output} label="Response" />
        </>
      )
    }

    if (tool.name === 'web_search' || tool.name === 'fetch_url') {
      return (
        <>
          <Fields
            rows={[
              ['Query', tool.name === 'web_search' ? text(input.query) : undefined],
              ['Page', tool.name === 'fetch_url' ? <span className="break-all font-mono">{text(input.url)}</span> : undefined],
              ['Site', text(input.site)],
              ['Depth', text(input.depth)],
              ['Results', input.max_results !== undefined ? String(input.max_results) : undefined],
            ]}
          />
          <SourceCards tool={tool} />
          <details className="group rounded-tile bg-surface-2/55 px-2.5 py-1.5">
            <summary className="flex cursor-pointer list-none items-center justify-between gap-2 text-[11px] text-faint [&::-webkit-details-marker]:hidden">
              <span>{tool.name === 'web_search' ? 'Evidence' : 'Page text'}</span>
              <ChevronDown className="size-3 transition-transform group-open:rotate-180" />
            </summary>
            <pre className="scrollbar-thin mt-1.5 max-h-64 overflow-auto whitespace-pre-wrap break-words font-mono text-[11px] leading-relaxed text-muted">{output || 'No text arrived.'}</pre>
          </details>
        </>
      )
    }

    if (tool.name.startsWith('web_')) {
      const rows: Array<[string, React.ReactNode]> = []
      const add = (label: string, key: string, mono = false) => {
        const value = text(input[key])
        if (value) rows.push([label, mono ? <code className="font-mono">{value}</code> : value])
      }
      add('URL', 'url', true)
      add('Selector', 'selector', true)
      add('Text', 'text')
      add('Key', 'key', true)
      add('Direction', 'direction')
      add('Query', 'query')
      add('Option', 'value')
      add('Label', 'label')
      add('Path', 'path', true)
      if (Array.isArray(input.modifiers) && input.modifiers.length) rows.push(['Modifiers', input.modifiers.map(String).join(' + ')])
      if (input.amount !== undefined) rows.push(['Amount', String(input.amount)])
      if (input.index !== undefined) rows.push(['Index', String(input.index)])
      if (input.timeout_ms !== undefined) rows.push(['Timeout', `${input.timeout_ms} ms`])
      if (input.max_elements !== undefined) rows.push(['Limit', `${input.max_elements} elements`])
      if (input.max_chars !== undefined) rows.push(['Limit', `${input.max_chars} characters`])
      if (input.limit !== undefined) rows.push(['Limit', String(input.limit)])
      if (input.gone === true) rows.push(['Wait for', 'element to disappear'])
      if (input.clear === true) rows.push(['After reading', 'clear messages'])
      return (
        <>
          {rows.length > 0 && <Fields rows={rows} />}
          {text(input.code) && <ScriptBlock code={text(input.code)} language="javascript" label="JavaScript" />}
          <OutputBlock text={output} label={tool.name === 'web_console' ? 'Console' : 'Page'} />
        </>
      )
    }

    if (tool.name === 'artifact_create' || tool.name === 'artifact_update') {
      const html = text(input.html)
      return (
        <>
          <Fields
            rows={[
              ['Title', text(input.title)],
              ['Path', text(input.path) && <ToolPath path={text(input.path)} />],
              ['Description', text(input.description)],
              ['HTML', html ? `${Math.max(1, Math.round(html.length / 102.4) / 10)} KB${input.full_page === true ? ' · full page' : ''}` : undefined],
            ]}
          />
          <OutputBlock text={output} label="Artifact" />
        </>
      )
    }

    if (tool.name === 'artifact_read') {
      return (
        <>
          <Fields rows={[['Path', <ToolPath path={text(input.path)} fallback="artifact" />]]} />
          {output ? <FilePreview path={input.path} content={output} /> : <Inline>No artifact source arrived.</Inline>}
        </>
      )
    }

    if (tool.name === 'artifact_list' || tool.name === 'artifact_delete') {
      return (
        <>
          {tool.name === 'artifact_delete' && <Fields rows={[['Path', <ToolPath path={text(input.path)} />]]} />}
          <OutputBlock text={output} label="Artifacts" />
        </>
      )
    }

    if (tool.name === 'preview_close' || tool.name === 'preview_reload') {
      return <OutputBlock text={output} label="Preview" />
    }

    if (tool.name.startsWith('terminal_')) {
      return (
        <>
          <Fields
            rows={[
              ['Session', text(input.session) && <code className="font-mono">{text(input.session)}</code>],
              ['Folder', text(input.cwd) && <ToolPath path={text(input.cwd)} />],
              ['Shell', text(input.shell)],
              ['Wait', input.wait_seconds !== undefined ? `${input.wait_seconds}s` : undefined],
              ['Enter', input.submit === false ? 'not pressed' : undefined],
            ]}
          />
          {text(input.input) && <ScriptBlock code={text(input.input)} label="Input" />}
          <OutputBlock text={output} label={tool.name === 'terminal_read' ? 'New output' : 'Terminal'} />
        </>
      )
    }

    if (tool.name === 'process_list') {
      return (
        <>
          {text(input.filter) && <Fields rows={[['Filter', text(input.filter)]]} />}
          <OutputBlock text={output} label="Processes" />
        </>
      )
    }

    if (tool.name === 'notify') {
      return (
        <div className="flex gap-2.5 rounded-tile border border-warning/25 bg-warning-soft/45 px-3 py-2.5">
          <Bell className="mt-0.5 size-4 shrink-0 text-warning" />
          <div className="min-w-0">
            <p className="text-[12.5px] font-medium text-fg">{text(input.title) || 'Notification'}</p>
            {text(input.body) && <p className="mt-0.5 text-[12px] leading-relaxed text-muted">{text(input.body)}</p>}
          </div>
        </div>
      )
    }

    if (tool.name === 'open_path') {
      return (
        <>
          <Fields rows={[['Path', !shown(input.path) && <ToolPath path={text(input.path)} fallback="file" />]]} />
          <OutputBlock text={output} label="Sidebar" />
        </>
      )
    }

    if (tool.name.startsWith('image_')) {
      const labels = Array.isArray(input.labels) ? input.labels.map(String) : []
      const region = ['x', 'y', 'width', 'height'].every((key) => input[key] !== undefined)
        ? `${input.x}, ${input.y} · ${input.width} × ${input.height}${input.normalized === true ? ' (normalized)' : ''}`
        : ''
      return (
        <>
          <Fields
            rows={[
              ['Image', !shown(input.path) && <ToolPath path={text(input.path)} />],
              ['Region', region],
              ['Language', text(input.lang)],
              ['Labels', labels.join(', ')],
              ['Threshold', input.threshold !== undefined ? String(input.threshold) : undefined],
              ['Scale', input.scale !== undefined ? `${input.scale}×` : undefined],
              ['Save as', !shown(input.output) && text(input.output) && <ToolPath path={text(input.output)} />],
            ]}
          />
          <OutputBlock text={output} label="Result" />
        </>
      )
    }

    if (tool.name === 'search_chats' || tool.name === 'read_chat' || tool.name === 'chat_usage') {
      return (
        <>
          <Fields
            rows={[
              ['Query', text(input.query)],
              ['Chat', text(input.id) && <code className="font-mono">{text(input.id)}</code>],
              ['Message', text(input.around) && <code className="font-mono">{text(input.around)}</code>],
              ['Role', text(input.role)],
              ['Mode', text(input.mode)],
              ['Limit', input.limit !== undefined ? String(input.limit) : undefined],
            ]}
          />
          <OutputBlock text={output} label={tool.name === 'chat_usage' ? 'Usage' : 'Results'} />
        </>
      )
    }

    if (
      ['spawn_subagent', 'spawn_history_researcher', 'list_subagents', 'send_subagent_message', 'stop_subagent', 'resume_subagent', 'delete_subagent', 'wait_subagent'].includes(tool.name)
    ) {
      const task = text(input.task) || text(input.question) || text(input.message)
      return (
        <>
          <Fields
            rows={[
              ['Helper', text(input.id) && <code className="font-mono">{text(input.id)}</code>],
              ['Name', text(input.title)],
              ['Model', text(input.model)],
              ['Mode', text(input.mode)],
              ['Wait', input.timeout_seconds !== undefined ? `${input.timeout_seconds}s` : undefined],
            ]}
          />
          {task && <TaskText label={tool.name === 'send_subagent_message' ? 'Message' : 'Task'}>{task}</TaskText>}
          <OutputBlock text={output} label="Helpers" />
        </>
      )
    }

    if (tool.name === 'send_message') {
      return (
        <>
          <Fields rows={[['To', text(input.to)]]} />
          <TaskText label="Message">{text(input.message)}</TaskText>
          <OutputBlock text={output} label="Delivery" />
        </>
      )
    }

    if (tool.name === 'wait_for') {
      const mono = (value: unknown) => text(value) && <code className="break-all font-mono">{text(value)}</code>
      return (
        <>
          <Fields
            rows={[
              ['Watches', mono(input.path)],
              ['Repeats', mono(input.tool)],
              ['With', input.input !== undefined && <code className="break-all font-mono">{typeof input.input === 'string' ? input.input : JSON.stringify(input.input)}</code>],
              ['Until', text(input.until).replace('_', ' ')],
              ['Pattern', mono(input.pattern)],
              ['Every', input.every_seconds !== undefined && `${input.every_seconds} s`],
              ['At most', input.timeout_seconds !== undefined && `${input.timeout_seconds} s`],
            ]}
          />
          <OutputBlock text={output} label="Result" />
        </>
      )
    }

    if (tool.name === 'task_output' || tool.name === 'task_stop' || tool.name === 'list_tasks' || tool.name === 'list_agents') {
      return (
        <>
          <Fields
            rows={[
              ['Task', text(input.task_id) && <code className="break-all font-mono">{text(input.task_id)}</code>],
              ['Wait', input.block === false ? 'no' : input.timeout_seconds !== undefined ? `up to ${input.timeout_seconds}s` : undefined],
            ]}
          />
          <OutputBlock text={output} label={tool.name === 'list_agents' ? 'Agents' : tool.name === 'list_tasks' ? 'Tasks' : 'Result'} />
        </>
      )
    }

    if (tool.name === 'create_chats') {
      const chats = (Array.isArray(input.chats) ? input.chats : []).filter(
        (chat): chat is Record<string, unknown> => typeof chat === 'object' && chat !== null,
      )
      return (
        <>
          {chats.length > 0 && (
            <div className="space-y-1.5">
              {chats.map((chat, index) => (
                <div key={index} className="rounded-tile border border-line/70 bg-surface-2/55 px-2.5 py-2">
                  <div className="flex items-center justify-between gap-2">
                    <p className="truncate text-[12px] font-medium text-fg">{text(chat.title) || `Chat ${index + 1}`}</p>
                    {(text(chat.model) || text(chat.effort)) && (
                      <span className="shrink-0 font-mono text-[10.5px] text-faint">{[text(chat.model), text(chat.effort)].filter(Boolean).join(' · ')}</span>
                    )}
                  </div>
                  {text(chat.task) && <p className="mt-0.5 line-clamp-2 text-[11.5px] leading-relaxed text-muted">{text(chat.task)}</p>}
                </div>
              ))}
            </div>
          )}
          <OutputBlock text={output} label="Chats" />
        </>
      )
    }

    if (
      ['list_chats', 'list_projects', 'list_models', 'open_chat', 'start_chat', 'update_chat', 'duplicate_chat', 'delete_chat', 'list_prompt_queue', 'add_prompt_to_queue', 'update_queued_prompt', 'remove_queued_prompt'].includes(tool.name)
    ) {
      const content = text(input.content)
      return (
        <>
          <Fields
            rows={[
              ['Chat', text(input.id) && <code className="font-mono">{text(input.id)}</code>],
              ['Query', text(input.query)],
              ['Title', text(input.title)],
              ['Model', text(input.model)],
              ['Position', input.position !== undefined ? String(input.position) : undefined],
              ['Pinned', input.pinned !== undefined ? (input.pinned ? 'yes' : 'no') : undefined],
              ['Archived', input.archived !== undefined ? (input.archived ? 'yes' : 'no') : undefined],
              ['Project', text(input.projectId)],
              ['Limit', input.limit !== undefined ? String(input.limit) : undefined],
            ]}
          />
          {content && <TaskText label={tool.name === 'add_prompt_to_queue' || tool.name === 'update_queued_prompt' ? 'Prompt' : 'Message'}>{content}</TaskText>}
          <OutputBlock text={output} label={tool.name === 'list_models' ? 'Models' : tool.name === 'list_projects' ? 'Projects' : tool.name === 'list_chats' ? 'Chats' : tool.name.includes('queue') ? 'Queue' : 'Chat'} />
        </>
      )
    }

    // A future tool still gets a useful card: scalar arguments and its output,
    // with the raw JSON one click away in the toolbar.
    const fallbackRows = Object.entries(input)
      .filter(([, value]) => ['string', 'number', 'boolean'].includes(typeof value) && String(value).length <= 180 && !shown(value))
      .slice(0, 8)
      .map(([key, value]) => [key.replace(/_/g, ' '), String(value)] as [string, string])
    return (
      <>
        {fallbackRows.length ? <Fields rows={fallbackRows} /> : !embeds.length && <Inline>No arguments.</Inline>}
        <OutputBlock text={output} />
      </>
    )
  }

  const meta = metaFor(tool.name)
  const Icon = meta.icon
  const { label, detail } = headline(tool)
  const subtitle = shown(detail) ? '' : detail || meta.hint || ''

  return (
    <div className={cx('overflow-hidden rounded-tile border bg-surface transition-colors', busy ? 'border-accent/35' : failed ? 'border-danger/35' : 'border-line')}>
      <div className="flex items-center transition-colors hover:bg-surface-2/60">
        <button
          type="button"
          onClick={() => setOpen((value) => !value)}
          aria-expanded={open}
          className="flex min-w-0 flex-1 items-center gap-2.5 px-2.5 py-2 text-left"
        >
          <span className={cx('grid size-6 shrink-0 place-items-center rounded-[7px]', failed ? 'bg-danger-soft text-danger' : TOOL_TONE[meta.tone ?? 'neutral'])}>
            <Icon className="size-3.5" />
          </span>
          <span className="min-w-0 flex-1 truncate text-[12.5px]" title={subtitle || undefined}>
            <span className="font-medium text-fg">{label}</span>
            {subtitle && <bdi dir="ltr" className="ml-2 font-mono text-[11px] text-faint">{subtitle}</bdi>}
          </span>
          {input.run_in_background === true && <span className="shrink-0 rounded-[6px] bg-surface-2 px-1.5 py-0.5 text-[10.5px] leading-none text-faint">background</span>}
          {added > 0 && <Counts added={added} removed={tool.name === 'edit_file' ? removed : undefined} />}
          {busy ? (
            <span className="flex shrink-0 items-center gap-1.5 text-[11px] text-accent">
              Running
              <Loader2 className="size-3.5 animate-spin" aria-label="Running" />
            </span>
          ) : failed ? (
            <span className="flex shrink-0 items-center gap-1.5 text-[11px] text-danger">
              Failed
              <XCircle className="size-3.5" aria-label="Failed" />
            </span>
          ) : declined ? (
            <span className="flex shrink-0 items-center gap-1.5 text-[11px] text-faint">
              Declined
              <Hand className="size-3.5" aria-label="Declined" />
            </span>
          ) : (
            <Check className="size-3.5 shrink-0 text-success" aria-label="Done" />
          )}
          <ChevronDown className={cx('size-3.5 shrink-0 text-faint transition-transform', open && 'rotate-180')} />
        </button>
        <MoveToBackgroundButton tool={tool} replyId={replyId} startedAt={startedAt} className="mr-1.5" />
      </div>
      {embeds.length > 0 && (
        <div className="px-2.5 pb-2.5">
          <ToolMedia embeds={embeds} onBroken={(file) => setBroken((known) => [...known, file])} />
        </div>
      )}
      {!open && (tool.name === 'web_search' || tool.name === 'fetch_url') && <SourceStrip tool={tool} />}
      {open && (
        <div className="space-y-2 border-t border-line/70 px-3 py-2.5">
          <div className="flex justify-end">
            <button
              type="button"
              onClick={() => setRaw((value) => !value)}
              aria-pressed={raw}
              className="flex items-center gap-1.5 rounded-[6px] px-1.5 py-0.5 text-[10.5px] text-faint transition-colors hover:bg-surface-2 hover:text-muted"
            >
              <Braces className="size-3" />
              {raw ? 'Rendered' : 'Raw'}
            </button>
          </div>
          {body()}
          {tool.error && <p className="rounded-tile bg-danger-soft/50 px-2.5 py-2 text-[12px] leading-relaxed text-danger">{tool.error}</p>}
        </div>
      )}
    </div>
  )
}
