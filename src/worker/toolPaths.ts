// Which fields of a tool's input are paths, in one place. The person's rules
// for folders are judged by it, and tests/toolPaths.test.ts fails when a tool
// with a path is not here.

import { inputRecord } from '../shared/plan'

export type ToolPaths = {
  /** Fields it reads from or starts in, and those it writes, moves or deletes. `edits[].path` is one of each entry. */
  reads?: string[]
  writes?: string[]
  /** Paths count from the app's own workspace, not from the chat's folder. */
  inWorkspace?: true
}

/** The artifact tools are not here: their paths stay in the folder's own `.sircode/artifacts`. */
export const TOOL_PATHS: Readonly<Record<string, ToolPaths>> = {
  list_files: { reads: ['path'] },
  find_files: { reads: ['path'] },
  read_file: { reads: ['path'] },
  read_many: { reads: ['files[]'] },
  file_info: { reads: ['path'] },
  code_outline: { reads: ['path'] },
  diff_files: { reads: ['a', 'b'] },
  json_query: { reads: ['path'] },
  grep: { reads: ['path'] },
  run_command: { reads: ['cwd'] },
  git: { reads: ['cwd'] },
  terminal_start: { reads: ['cwd'] },
  open_path: { reads: ['path'] },
  attach_file: { reads: ['path'] },
  image_info: { reads: ['path'] },
  transcribe_audio: { reads: ['path'] },
  decide: { reads: ['files[]', 'images[]', 'items_file'] },
  write_file: { writes: ['path'] },
  edit_file: { writes: ['path'] },
  edit_lines: { writes: ['path'] },
  edit_many: { writes: ['edits[].path'] },
  create_dir: { writes: ['path'] },
  move_file: { writes: ['from', 'to'] },
  delete_file: { writes: ['path'] },
  download_file: { writes: ['path'] },
  write_env_file: { writes: ['path'] },
  image_crop: { reads: ['path'], writes: ['output'] },
  image_ocr: { reads: ['path'], writes: ['output'] },
  image_bbox: { reads: ['path'], writes: ['output'] },
  generate_image: { reads: ['reference_images[]'], writes: ['path'] },
  speak: { writes: ['path'] },
  web_screenshot: { writes: ['path'], inWorkspace: true },
}

/** Tools that choose a place in their own `.sircode` when no path is given. */
const OWN_PLACE = new Set(['image_crop', 'image_ocr', 'image_bbox', 'generate_image', 'speak', 'web_screenshot'])

/** What a call has in one of those fields. */
export function fieldValues(input: Record<string, unknown>, field: string): unknown[] {
  const [name, rest] = field.split('[]')
  if (rest === undefined) return [input[name]]
  const list = input[name]
  if (!Array.isArray(list)) return [undefined]
  return rest ? list.map((entry) => inputRecord(entry)?.[rest.slice(1)]) : list
}

/** Every path a call writes to; undefined where one is missing or no text. */
export function writtenBy(name: string, input: Record<string, unknown>): (string | undefined)[] {
  const values = (Object.hasOwn(TOOL_PATHS, name) ? (TOOL_PATHS[name].writes ?? []) : []).flatMap((field) => fieldValues(input, field))
  const paths = values.map((value) => (typeof value === 'string' && value.trim() ? value.trim() : undefined))
  return OWN_PLACE.has(name) ? paths.filter((path) => path !== undefined) : paths
}
