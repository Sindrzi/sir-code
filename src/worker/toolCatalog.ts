// The tool catalog: which tools every reply has (the core) and how the rest
// are grouped, so a chat starts small and opens a category when it needs one.
// A category lists its tools by name; a parent category holds subcategories
// instead of tools of its own.

export type ToolCategory = {
  id: string
  name: string
  description: string
  /** The same for a chat without the tools of a computer (chatTools.ts). */
  short?: string
  parent?: string
  tools: string[]
  /** The category's part of the tool guide, sent when it is opened. Filled in by catalogPrompt. */
  guide?: string
  /** Where it sits in the list before there is any usage to rank by. */
  defaultRank: number
  /** Too many tools to load at once: they are enabled one by one. */
  large?: boolean
}

/** The tools in every request, in this order. present_plan is sent in plan mode only (planMode.ts). open_tools and search_tools are defined in catalogPrompt. */
export const CORE_TOOLS: readonly string[] = [
  'ask_questions',
  'request_secret',
  'list_secrets',
  'present_plan',
  'todo_write',
  'read_skill',
  'list_files',
  'find_files',
  'read_file',
  'read_many',
  'write_file',
  'edit_file',
  'edit_many',
  'grep',
  'run_command',
  'web_search',
  'fetch_url',
  'send_message',
  'list_agents',
  'open_tools',
  'search_tools',
]

export const CATEGORIES: ToolCategory[] = [
  {
    id: 'browser',
    name: 'Browser panel',
    description: 'Open, read and drive web pages in the app’s own browser panel',
    tools: [],
    defaultRank: 1,
  },
  {
    id: 'browser/navigate',
    parent: 'browser',
    name: 'Browser: open and move',
    description: 'Open a page, go back or forward, reload, close the preview',
    tools: ['web_open', 'web_navigate', 'web_back', 'web_forward', 'web_reload', 'preview_close', 'preview_reload'],
    defaultRank: 1,
  },
  {
    id: 'browser/read',
    parent: 'browser',
    name: 'Browser: read',
    description: 'Read a page: text, structure, HTML, one element, a screenshot, the console',
    tools: ['web_info', 'web_snapshot', 'web_find', 'web_text', 'web_html', 'web_get', 'web_screenshot', 'web_console'],
    defaultRank: 2,
  },
  {
    id: 'browser/act',
    parent: 'browser',
    name: 'Browser: act',
    description: 'Click, type, press keys, hover, scroll, pick options, wait, run script on the page',
    tools: ['web_click', 'web_type', 'web_press', 'web_hover', 'web_scroll', 'web_select', 'web_wait', 'web_eval'],
    defaultRank: 3,
  },
  {
    id: 'memory',
    name: 'Memory and history',
    description: 'Remember facts and notes about the person; search and read past chats and their usage',
    tools: ['save_fact', 'delete_fact', 'list_notes', 'read_note', 'save_note', 'append_note', 'delete_note', 'read_history', 'search_chats', 'read_chat', 'chat_usage'],
    defaultRank: 2,
  },
  {
    id: 'system',
    name: 'System and network',
    description: 'HTTP requests, downloads, ports, git, clipboard, processes, notifications, opening paths',
    short: 'HTTP requests, downloads',
    tools: ['http_request', 'download_file', 'port_check', 'wait_for_http', 'git', 'system_info', 'clipboard_read', 'clipboard_write', 'process_list', 'notify', 'open_path'],
    defaultRank: 3,
  },
  {
    id: 'files',
    name: 'More file tools',
    description: 'Outlines, diffs, JSON queries, file info, line edits, folders, moving and deleting, .env files, skill list',
    short: 'Outlines, diffs, JSON queries, file info, line edits, folders, moving and deleting, skill list',
    tools: ['code_outline', 'diff_files', 'json_query', 'file_info', 'edit_lines', 'create_dir', 'move_file', 'delete_file', 'write_env_file', 'list_skills'],
    defaultRank: 4,
  },
  {
    id: 'terminal',
    name: 'Terminals',
    description: 'Long-running shells in the terminal panel: start, write, read, switch shell, close',
    tools: ['terminal_start', 'terminal_shell', 'terminal_write', 'terminal_read', 'terminal_list', 'terminal_close'],
    defaultRank: 5,
  },
  {
    id: 'media',
    name: 'Images and audio',
    description: 'Inspect, crop and read images, find things in them, generate images, transcribe, speak, change how you sound in voice mode',
    short: 'Make and read pictures, transcribe speech, read text aloud into a file',
    tools: ['image_info', 'image_crop', 'image_ocr', 'image_bbox', 'generate_image', 'transcribe_audio', 'speak', 'voice_settings'],
    defaultRank: 6,
  },
  {
    id: 'decide',
    name: 'Quick decisions',
    description: 'Classify, filter, score or check texts, files and images with a fast, cheap decision model: yes/no, choice, multiple choice, score, place in a picture; one or thousands at once',
    tools: ['decide'],
    defaultRank: 6.5,
  },
  {
    id: 'artifacts',
    name: 'Artifacts',
    description: 'Create, update, read, list and delete artifacts: pages, decks and documents',
    tools: ['artifact_create', 'artifact_update', 'artifact_read', 'artifact_list', 'artifact_delete'],
    defaultRank: 7,
  },
  {
    id: 'subagents',
    name: 'Helpers',
    description: 'Start helpers for parallel work, message, wait for, stop, resume or delete them',
    tools: ['spawn_subagent', 'spawn_history_researcher', 'list_subagents', 'send_subagent_message', 'wait_subagent', 'stop_subagent', 'resume_subagent', 'delete_subagent'],
    defaultRank: 8,
  },
  {
    id: 'tasks',
    name: 'Background tasks',
    description: 'Wait for any event and be woken by it (a line in a log, a file, a program, a state of a connected app); read, list and stop work running in the background',
    short: 'Read, list and stop work running in the background',
    tools: ['wait_for', 'task_output', 'task_stop', 'list_tasks'],
    defaultRank: 8.5,
  },
  {
    id: 'schedules',
    name: 'Scheduled tasks',
    description: 'Prompts that start a chat by themselves, once at a time or again and again: create, list, change, delete',
    tools: ['schedule_task', 'list_schedules', 'update_schedule', 'delete_schedule'],
    defaultRank: 8.7,
  },
  {
    id: 'own-tools',
    name: 'Make own tools',
    description: 'Make, change, test, list and delete tools of the person’s own: an app’s web API, or a small program',
    tools: ['create_own_tool', 'update_own_tool', 'test_own_tool', 'list_own_tools', 'delete_own_tool'],
    defaultRank: 8.8,
  },
  {
    id: 'chats',
    name: 'Chats and queue',
    description: 'Create, open, start, change and delete chats; manage this chat’s prompt queue',
    tools: [],
    defaultRank: 9,
  },
  {
    id: 'chats/manage',
    parent: 'chats',
    name: 'Chats',
    description: 'Create, list, open, start, update, copy and delete chats; list projects and models',
    tools: ['create_chats', 'list_chats', 'list_projects', 'list_models', 'open_chat', 'start_chat', 'update_chat', 'duplicate_chat', 'delete_chat'],
    defaultRank: 1,
  },
  {
    id: 'chats/queue',
    parent: 'chats',
    name: 'Prompt queue',
    description: 'List, add, change and remove prompts queued in this chat',
    tools: ['list_prompt_queue', 'add_prompt_to_queue', 'update_queued_prompt', 'remove_queued_prompt'],
    defaultRank: 2,
  },
  {
    id: 'computer',
    name: 'Computer use',
    description: 'See and control the desktop: windows, screenshots, OCR, mouse, keyboard, scripts',
    tools: [],
    defaultRank: 10,
  },
  {
    id: 'computer/see',
    parent: 'computer',
    name: 'Computer: see',
    description: 'Windows, screenshots, OCR, UI tree, exploring and verifying the screen',
    tools: ['computer_use_windows', 'computer_use_screenshot', 'computer_use_ocr', 'computer_use_ui', 'computer_use_explore', 'computer_use_verify'],
    defaultRank: 1,
  },
  {
    id: 'computer/act',
    parent: 'computer',
    name: 'Computer: act',
    description: 'Mouse, keyboard, typing, scripts, macros, asking the person to click, control mode',
    tools: ['computer_use_mouse', 'computer_use_keyboard', 'computer_use_write', 'computer_use_script', 'computer_use_macros', 'computer_use_user_click', 'computer_use_mode'],
    defaultRank: 2,
  },
  {
    id: 'chrome',
    name: 'The person’s Chrome',
    description: 'Drive the person’s own Chrome through the browser extension, with their sign-ins',
    tools: ['browser_status', 'browser_tabs', 'browser_navigate', 'browser_snapshot', 'browser_text', 'browser_click', 'browser_type', 'browser_press', 'browser_scroll', 'browser_wait', 'browser_eval', 'browser_screenshot'],
    defaultRank: 11,
  },
]

const byTool = new Map<string, string>()
for (const category of CATEGORIES) for (const tool of category.tools) byTool.set(tool, category.id)

// `extra` holds the categories of a chat's MCP servers (mcp.ts) and own tools (ownTools.ts), which differ
// from chat to chat.

/** The leaf category a tool belongs to; null for core and unknown tools. */
export const categoryOf = (tool: string, extra: ToolCategory[] = []): string | null => byTool.get(tool) ?? extra.find((category) => category.tools.includes(tool))?.id ?? null

/** Whether a tool is in the catalog, outside the core. */
export const isCatalogTool = (name: string, extra: ToolCategory[] = []): boolean => categoryOf(name, extra) !== null

export const findCategory = (id: string, extra: ToolCategory[] = []): ToolCategory | undefined => CATEGORIES.find((category) => category.id === id) ?? extra.find((category) => category.id === id)

/** A category's tools, its subcategories' included, in catalog order. */
export function toolsIn(id: string, extra: ToolCategory[] = []): string[] {
  const category = findCategory(id, extra)
  if (!category) return []
  return [...category.tools, ...CATEGORIES.filter((child) => child.parent === id).flatMap((child) => toolsIn(child.id))]
}

/** The top-level categories, in default order. */
export const topCategories = (): ToolCategory[] => CATEGORIES.filter((category) => !category.parent).sort((a, b) => a.defaultRank - b.defaultRank)
