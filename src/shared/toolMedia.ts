// The pictures, films and sounds a tool call was about, so that its card shows
// them in place of their paths. Told from the call itself: what was given to the
// tool as a file, or what it says it saved. Whether such a file is there, and
// can be drawn, is for the disk and the window to say.

import { fileKind } from './fileKinds'
import type { ToolCall } from './types'

export type MediaFile = { file: string; kind: 'image' | 'video' | 'audio' }

/** These work on the text or the place of a file, also of a picture's, and what they print is somebody else's words. */
const NOT_ABOUT_IT = /^(?:read_file|read_many|write_file|edit_\w+|code_outline|diff_files|json_query|grep|find_files|list_files|create_dir|move_file|delete_file|run_command|terminal_\w+|process_list|git|fetch_url|http_request|web_(?!screenshot)\w+|search_\w+|read_history|read_chat|\w*_notes?|\w*_fact|artifact_\w+|task_\w+|list_\w+|ask_questions|present_plan|todo_write|notify|send_\w+|\w*_subagent|spawn_\w+|\w*_chats?|\w*_schedule|schedule_task|clipboard_\w+)$/

const MOST = 4

/** A text that is a path to such a file and nothing else. */
export function asMedia(value: unknown): MediaFile | null {
  if (typeof value !== 'string') return null
  const file = value.trim()
  if (!file || file.length > 1_000 || /[\n\r\0*?<>|"]/.test(file)) return null
  // An address is no file here, and a share would sign in on another computer.
  if (/^(?!file:\/\/\/)[a-z][a-z\d+.-]+:/i.test(file) || /^[\\/]{2}/.test(file)) return null
  const kind = fileKind(file)
  if (kind !== 'image' && kind !== 'video' && kind !== 'audio') return null
  // "Draw a logo like cat.png" ends like a file, too: words need a folder in front, or to be few.
  if (!/^(?:[a-z]:)?[\\/~.]/i.test(file) && file.split(/\s+/).length > 6) return null
  return { file, kind }
}

/** What a tool says it saved, at the start of a line or a sentence. */
const SAVED = /(?:^|[.!:]\s+)(?:saved(?: it)?(?: as| to)?|annotated copy|downloaded(?: to)?|written to|created)[:\s]+["'`]?([^\n"'`]{1,1000}?\.[a-z\d]{2,5})(?=["'`]|[.,;:)]?(?:\s|$))/gim

/** What a call made, or else what it looked at; nothing unless it worked. */
export function toolMedia(tool: Pick<ToolCall, 'name' | 'status' | 'input' | 'output'>): MediaFile[] {
  if (tool.status !== 'completed' || NOT_ABOUT_IT.test(tool.name)) return []
  const unique = (files: (MediaFile | null)[]) => {
    const seen = new Set<string>()
    return files.filter((each): each is MediaFile => each !== null && !seen.has(each.file) && Boolean(seen.add(each.file))).slice(0, MOST)
  }
  const made = unique([...(tool.output ?? '').slice(0, 20_000).matchAll(SAVED)].map((match) => asMedia(match[1])))
  if (made.length) return made
  const input = typeof tool.input === 'object' && tool.input && !Array.isArray(tool.input) ? Object.values(tool.input) : []
  return unique(input.flatMap((value) => (Array.isArray(value) ? value : [value])).map(asMedia))
}
